import {
  createNexusRepositories,
  runMigrations,
  type NexusSqlDriver,
  type SqlRow,
  type SqlRunResult,
  type SqlValue,
} from '@nexus/core-schema';
import { strToU8, zipSync } from 'fflate';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  buildNexusBackupArchive,
  exportDatabaseSnapshot,
  parseNexusBackupArchive,
  restoreBackupSnapshot,
  serializeItemToMarkdown,
} from '../src/index';

class InMemoryNodeSqliteDriver implements NexusSqlDriver {
  private readonly db = new DatabaseSync(':memory:');
  private depth = 0;

  private norm(params: readonly SqlValue[] = []): SQLInputValue[] {
    return params.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v));
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async run(sql: string, params: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const res = this.db.prepare(sql).run(...this.norm(params));
    return { changes: Number(res.changes), lastInsertRowid: res.lastInsertRowid };
  }

  async getFirst<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T | null> {
    const row = this.db.prepare(sql).get(...this.norm(params)) as T | undefined;
    return row ? ({ ...row } as T) : null;
  }

  async getAll<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    return (this.db.prepare(sql).all(...this.norm(params)) as T[]).map((r) => ({ ...r }));
  }

  async withTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> {
    const nested = this.depth > 0;
    const sp = `sp_bk_${this.depth + 1}`;
    this.depth += 1;
    try {
      this.db.exec(nested ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
      const out = await fn(this);
      this.db.exec(nested ? `RELEASE SAVEPOINT ${sp}` : 'COMMIT');
      return out;
    } catch (err) {
      if (nested) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      } else {
        this.db.exec('ROLLBACK');
      }
      throw err;
    } finally {
      this.depth -= 1;
    }
  }

  close(): void {
    this.db.close();
  }
}

describe('Portable Backup ZIP Engine (Real SQLite Round-Trip)', () => {
  it('exports SQLite -> ZIP -> wipes DB -> restores ZIP preserving items, contexts, backlinks, and FTS5 search', async () => {
    const srcDriver = new InMemoryNodeSqliteDriver();
    const dstDriver = new InMemoryNodeSqliteDriver();

    try {
      await runMigrations(srcDriver);
      const srcRepos = createNexusRepositories(srcDriver, { deviceId: 'dev-src' });

      const ctx = await srcRepos.contexts.create({
        name: 'Physics Prep',
        slug: 'physics-prep',
        description: 'Core notes',
      });

      const noteA = await srcRepos.items.create({
        type: 'note',
        title: 'Maxwell Equations',
        body_md: 'Gauss law and Faraday induction. See [[Wave Optics]].',
        status: 'active',
        tags: ['physics', 'electromagnetism'],
      });

      const noteB = await srcRepos.items.create({
        type: 'note',
        title: 'Wave Optics',
        body_md: 'Interference and diffraction fringes.',
        status: 'active',
        tags: ['physics'],
      });

      await srcRepos.edges.link({
        from_id: noteA.id,
        to_id: ctx.id,
        relation_type: 'in_context',
      });
      await srcRepos.edges.link({
        from_id: noteA.id,
        to_id: noteB.id,
        relation_type: 'backlink',
      });

      // Verify YAML frontmatter Markdown serializer
      const md = serializeItemToMarkdown(noteA, ['physics-prep'], ['physics', 'electromagnetism']);
      expect(md).toContain('title: "Maxwell Equations"');
      expect(md).toContain('contexts: ["physics-prep"]');
      expect(md).toContain('tags: ["physics", "electromagnetism"]');

      // Export full DB snapshot to ZIP
      const snapshot = await exportDatabaseSnapshot(srcDriver, 'dev-src', 2);
      const zipBytes = buildNexusBackupArchive(snapshot, [
        { id: 'att1', fileName: 'diagram.png', bytes: new Uint8Array([1, 2, 3, 4]) },
      ]);

      // Parse & validate ZIP
      const parsed = parseNexusBackupArchive(zipBytes);
      expect(parsed.manifest.formatVersion).toBe(1);
      expect(parsed.manifest.counts.items).toBe(2);
      expect(parsed.manifest.counts.contexts).toBe(1);
      expect(parsed.manifest.counts.markdownFiles).toBe(2);
      expect(Object.keys(parsed.attachmentBinaries)).toEqual(['attachments/att1-diagram.png']);

      // Restore into a completely fresh wiped SQLite DB
      await runMigrations(dstDriver);
      const dstRepos = createNexusRepositories(dstDriver, { deviceId: 'dev-dst' });
      const summary = await restoreBackupSnapshot(dstDriver, dstRepos, parsed, 'replace');

      expect(summary.restoredItems).toBe(2);
      expect(summary.restoredContexts).toBe(1);
      expect(summary.restoredEdges).toBe(2);

      // Verify restored Context, Backlinks, and FTS5 search
      const restoredCtx = await dstRepos.contexts.getBySlug('physics-prep');
      expect(restoredCtx?.id).toBe(ctx.id);

      const oneHop = await dstRepos.edges.getOneHopConnections(noteB.id);
      expect(oneHop.incoming).toHaveLength(1);
      expect(oneHop.incoming[0]?.from_id).toBe(noteA.id);

      const ftsHits = await dstRepos.search.search('faraday electromagnetism');
      expect(ftsHits).toHaveLength(1);
      expect(ftsHits[0]?.item.id).toBe(noteA.id);
    } finally {
      srcDriver.close();
      dstDriver.close();
    }
  });

  it('rejects zip-slip traversal paths and corrupted ZIP archives', () => {
    const evilZip = zipSync({
      '../evil.txt': strToU8('pwned'),
      'manifest.json': strToU8('{}'),
      'nexus-backup.json': strToU8('{}'),
    });
    expect(() => parseNexusBackupArchive(evilZip)).toThrow(/Zip-slip traversal path rejected/);

    const corruptBytes = new Uint8Array([0x50, 0x4b, 0x00, 0xff, 0x12]);
    expect(() => parseNexusBackupArchive(corruptBytes)).toThrow(/Invalid or corrupted ZIP/);
  });
});
