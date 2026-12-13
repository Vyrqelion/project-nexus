import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  compareHlc,
  createNexusRepositories,
  runMigrations,
  type NexusRepositories,
} from '../src/index';
import { NodeSqliteDriver } from './nodeSqliteDriver';

describe('NEXUS Transactional Repositories', () => {
  let driver: NodeSqliteDriver;
  let repos: NexusRepositories;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    repos = createNexusRepositories(driver, { deviceId: 'test-device-01' });
  });

  afterEach(() => {
    driver.close();
  });

  it('performs Item CRUD, detects duplicate content_hash, and filters by type/status/tag/context', async () => {
    const note = await repos.items.create({
      type: 'note',
      title: 'SQLite Local-First Architecture',
      body_md: 'Use WAL mode and FTS5 for instant search.',
      content_hash: 'sha256:abc123',
      status: 'active',
      pinned: true,
      tags: ['architecture', 'SQLite'],
    });

    expect(note.id).toHaveLength(26);
    expect(note.pinned).toBe(true);
    expect(note.status).toBe('active');

    // Duplicate content_hash lookup
    const dup = await repos.items.findByContentHash('sha256:abc123');
    expect(dup?.id).toBe(note.id);
    expect(await repos.items.findByContentHash('sha256:missing')).toBeNull();

    // Update
    const updated = await repos.items.update(note.id, {
      title: 'SQLite Local-First Architecture v2',
      status: 'archived',
    });
    expect(updated.title).toBe('SQLite Local-First Architecture v2');
    expect(updated.status).toBe('archived');

    // Tag filtering (case-insensitive normalized)
    const byTag = await repos.items.list({ tag: 'sqlite' });
    expect(byTag).toHaveLength(1);
    expect(byTag[0]?.id).toBe(note.id);

    // Add & remove tag
    await repos.items.addTag(note.id, 'offline', 'ai');
    expect((await repos.items.getTagsForItem(note.id)).map((t) => t.name)).toEqual([
      'architecture',
      'offline',
      'sqlite',
    ]);
    expect(await repos.items.removeTag(note.id, 'offline')).toBe(true);
    expect(await repos.items.list({ tag: 'offline' })).toHaveLength(0);

    // Soft delete preserves tombstone but hides from default queries
    const deleted = await repos.items.softDelete(note.id);
    expect(deleted.deleted_at).not.toBeNull();
    expect(await repos.items.getById(note.id)).toBeNull();
    expect(await repos.items.getById(note.id, true)).not.toBeNull();
    expect(await repos.items.findByContentHash('sha256:abc123')).toBeNull();
  });

  it('links items into contexts and resolves 1-hop outgoing and incoming backlinks', async () => {
    const ctx = await repos.contexts.create({
      name: 'Project Nexus',
      slug: 'project-nexus',
      description: 'Core OS workspace',
    });

    const opened = await repos.contexts.markOpened(ctx.id);
    expect(opened.last_opened_at).not.toBeNull();
    expect((await repos.contexts.getBySlug('project-nexus'))?.id).toBe(ctx.id);

    const itemA = await repos.items.create({ type: 'note', title: 'Spec A' });
    const itemB = await repos.items.create({ type: 'snippet', title: 'Code B' });

    await repos.edges.link({
      from_id: itemA.id,
      to_id: ctx.id,
      relation_type: 'in_context',
    });
    await repos.edges.link({
      from_id: itemB.id,
      to_id: ctx.id,
      relation_type: 'in_context',
    });
    await repos.edges.link({
      from_id: itemB.id,
      to_id: itemA.id,
      relation_type: 'references',
    });

    // Context items query & list({ contextId })
    const inCtx = await repos.contexts.getItemsInContext(ctx.id);
    expect(inCtx.map((i) => i.id).sort()).toEqual([itemA.id, itemB.id].sort());

    const listedByCtx = await repos.items.list({ contextId: ctx.id });
    expect(listedByCtx).toHaveLength(2);

    // 1-hop backlinks on itemA: incoming from itemB, outgoing to ctx
    const oneHopA = await repos.edges.getOneHopConnections(itemA.id);
    expect(oneHopA.outgoing).toHaveLength(1);
    expect(oneHopA.outgoing[0]?.to_id).toBe(ctx.id);
    expect(oneHopA.incoming).toHaveLength(1);
    expect(oneHopA.incoming[0]?.from_id).toBe(itemB.id);
    expect(oneHopA.incoming[0]?.relation_type).toBe('references');

    // Unlink removes active edge
    expect(await repos.edges.unlink(itemB.id, itemA.id, 'references')).toBe(true);
    expect(await repos.edges.getIncoming(itemA.id, 'references')).toHaveLength(0);
  });

  it('atomically appends monotonic HLC entries to change_journal and records activity_log on every write', async () => {
    const item = await repos.items.create({ type: 'task', title: 'Ship Phase 1A' });
    const ctx = await repos.contexts.create({ name: 'Release', slug: 'release' });
    await repos.edges.link({
      from_id: item.id,
      to_id: ctx.id,
      relation_type: 'in_context',
    });
    await repos.items.update(item.id, { status: 'active' });
    await repos.items.softDelete(item.id);

    const journalEntries = await repos.journal.getSinceHlc(null);
    expect(journalEntries).toHaveLength(5);

    // Verify monotonic HLC ordering across all journal rows
    for (let i = 1; i < journalEntries.length; i++) {
      expect(compareHlc(journalEntries[i - 1]!.hlc, journalEntries[i]!.hlc)).toBe(-1);
    }

    expect(journalEntries.map((e) => `${e.entity_table}:${e.op}`)).toEqual([
      'items:upsert',
      'contexts:upsert',
      'edges:upsert',
      'items:upsert',
      'items:delete',
    ]);

    // Verify getSinceHlc pagination cursor
    const afterSecond = await repos.journal.getSinceHlc(journalEntries[1]!.hlc);
    expect(afterSecond).toHaveLength(3);

    const latestHlc = await repos.journal.getLatestHlc();
    expect(latestHlc).toBe(journalEntries[4]!.hlc);

    // Verify activity_log captured all 5 events
    const activities = await repos.activity.listRecent(10);
    expect(activities).toHaveLength(5);
    expect(activities.map((a) => a.event_type)).toContain('item.created');
    expect(activities.map((a) => a.event_type)).toContain('context.created');
    expect(activities.map((a) => a.event_type)).toContain('edge.linked');
    expect(activities.map((a) => a.event_type)).toContain('item.updated');
    expect(activities.map((a) => a.event_type)).toContain('item.deleted');
  });

  it('handles nested transactions safely without BEGIN TRANSACTION errors and rolls back on failure', async () => {
    await expect(
      driver.withTransaction(async () => {
        await repos.items.create({ type: 'note', title: 'Should Roll Back' });
        throw new Error('Simulated outer transaction failure');
      }),
    ).rejects.toThrow('Simulated outer transaction failure');

    expect(await repos.items.count(true)).toBe(0);
    expect(await repos.journal.count()).toBe(0);
    expect(await repos.activity.count()).toBe(0);
  });

  it('listSummaries truncates 100,000-char extracted_text to <= 240 chars while getById retains full text', async () => {
    const hugeExtracted = 'X'.repeat(100_000);
    const ctx = await repos.contexts.create({ name: 'Large Docs', slug: 'large-docs' });
    const created = await repos.items.create({
      type: 'file',
      title: 'Huge Synced PDF',
      body_md: '',
      extracted_text: hugeExtracted,
      status: 'active',
    });
    await repos.edges.link({
      from_id: created.id,
      to_id: ctx.id,
      relation_type: 'in_context',
    });

    const summaries = await repos.items.listSummaries({ limit: 20 });
    const found = summaries.find((item) => item.id === created.id);
    expect(found).toBeDefined();
    expect(found!.preview_text.length).toBeLessThanOrEqual(240);
    expect('extracted_text' in (found as unknown as Record<string, unknown>)).toBe(false);

    const ctxSummaries = await repos.contexts.getItemSummariesInContext(ctx.id, 20);
    const foundInCtx = ctxSummaries.find((item) => item.id === created.id);
    expect(foundInCtx).toBeDefined();
    expect(foundInCtx!.preview_text.length).toBeLessThanOrEqual(240);

    const fullItem = await repos.items.getById(created.id);
    expect(fullItem?.extracted_text.length).toBe(100_000);
  });
});
