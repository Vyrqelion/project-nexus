import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNexusRepositories, runMigrations, type NexusRepositories } from '../src/index';
import { NodeSqliteDriver } from './nodeSqliteDriver';

describe('MemoryRepository & AiAuditRepository (Schema v3)', () => {
  let driver: NodeSqliteDriver;
  let repos: NexusRepositories;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    repos = createNexusRepositories(driver, { deviceId: 'dev_test_v3' });
  });

  afterEach(() => {
    driver.close();
  });

  it('supports explicit and derived memory lifecycle with transactional journal & activity logging', async () => {
    const explicit = await repos.memories.create({
      content: 'Primary development phone is Samsung Galaxy A56 5G.',
      tier: 'explicit',
      pinned: true,
    });
    expect(explicit.tier).toBe('explicit');
    expect(explicit.approval_status).toBe('approved');
    expect(explicit.pinned).toBe(true);

    const derived = await repos.memories.create({
      content: 'Prefers concise bullet summaries for study notes.',
      tier: 'derived',
      sourceItemIds: ['item_1'],
    });
    expect(derived.tier).toBe('derived');
    expect(derived.approval_status).toBe('pending');

    // Only approved memories appear in RAG searchApproved
    const beforeApprove = await repos.memories.searchApproved('concise study notes', 5);
    expect(beforeApprove.map((m) => m.id)).toEqual([explicit.id]);

    // Approve derived memory -> now searchable
    const approved = await repos.memories.approve(derived.id);
    expect(approved.approval_status).toBe('approved');

    const afterApprove = await repos.memories.searchApproved('concise study notes', 5);
    expect(afterApprove.map((m) => m.id)).toContain(derived.id);

    // Update fact text
    const edited = await repos.memories.updateFact(
      explicit.id,
      'Primary test device is Samsung Galaxy A56 5G running Expo SDK 58.',
    );
    expect(edited.content).toContain('Expo SDK 58');

    // Reject & remove
    const rejected = await repos.memories.reject(derived.id);
    expect(rejected.approval_status).toBe('rejected');

    await repos.memories.remove(explicit.id);
    expect(await repos.memories.getById(explicit.id)).toBeNull();

    // Verify change_journal and activity_log recorded all mutations
    const journalCount = await repos.journal.count();
    expect(journalCount).toBeGreaterThanOrEqual(6);
    const activities = await repos.activity.listRecent(10);
    expect(activities.some((a) => a.event_type === 'memory.created')).toBe(true);
    expect(activities.some((a) => a.event_type === 'memory.approved')).toBe(true);
    expect(activities.some((a) => a.event_type === 'memory.deleted')).toBe(true);
  });

  it('records, lists, and clears AI audit log entries', async () => {
    const first = await repos.aiAudit.record({
      provider: 'offline',
      model_id: 'deterministic-v1',
      task_type: 'ask',
      prompt_preview: 'What notes mention SQLCipher?',
      sent_item_ids: ['item_a', 'item_b'],
      sent_char_count: 1420,
      status: 'success',
      latency_ms: 14,
    });

    const second = await repos.aiAudit.record({
      provider: 'gemini',
      model_id: 'gemini-3.8-flash',
      task_type: 'summarize_context',
      prompt_preview: 'Summarize @project-nexus-notes',
      sent_item_ids: ['item_a'],
      sent_char_count: 850,
      status: 'error',
      error_text: 'HTTP 429 rate limited',
      latency_ms: 420,
    });

    const recent = await repos.aiAudit.listRecent(10);
    expect(recent).toHaveLength(2);
    expect(recent[0]?.id).toBe(second.id);
    expect(recent[1]?.id).toBe(first.id);
    expect(JSON.parse(recent[1]!.sent_item_ids_json)).toEqual(['item_a', 'item_b']);
    expect(recent[0]?.error_text).toBe('HTTP 429 rate limited');

    await repos.aiAudit.clearAll();
    expect(await repos.aiAudit.listRecent(10)).toEqual([]);
  });
});
