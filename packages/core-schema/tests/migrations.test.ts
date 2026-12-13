import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_MIGRATIONS,
  getCurrentSchemaVersion,
  migration0001Initial,
  migration0002WatchedFolders,
  runMigrations,
} from '../src/index';
import { NodeSqliteDriver } from './nodeSqliteDriver';

describe('SQLite Migrations & Schema Verification', () => {
  let driver: NodeSqliteDriver;

  beforeEach(() => {
    driver = new NodeSqliteDriver(':memory:');
  });

  afterEach(() => {
    driver.close();
  });

  it('applies all migrations (v1..v5), creates all 17 tables + items_fts, and is idempotent', async () => {
    const first = await runMigrations(driver);
    expect(first.currentVersion).toBe(5);
    expect(first.appliedVersions).toEqual([1, 2, 3, 4, 5]);

    // Second run must be a no-op
    const second = await runMigrations(driver);
    expect(second.currentVersion).toBe(5);
    expect(second.appliedVersions).toEqual([]);
    expect(await getCurrentSchemaVersion(driver)).toBe(5);

    // Foreign keys pragma must be ON
    const fkRow = await driver.getFirst<{ foreign_keys: number }>('PRAGMA foreign_keys');
    expect(Number(fkRow?.foreign_keys)).toBe(1);

    // Verify all 16 regular tables exist (14 from v1 + watched_folders from v2 + ai_audit_log from v3)
    const tableRows = await driver.getAll<{ name: string }>(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE 'items_fts%'
       ORDER BY name ASC`,
    );
    const tableNames = tableRows.map((r) => r.name);

    const expectedTables = [
      '_migrations',
      'activity_log',
      'ai_audit_log',
      'ai_memories',
      'automation_runs',
      'automations',
      'change_journal',
      'contexts',
      'devices',
      'edges',
      'item_attachments',
      'item_embeddings',
      'item_tags',
      'items',
      'sync_runs',
      'tags',
      'watched_folders',
    ];

    expect(tableNames).toEqual(expectedTables);
    expect(tableNames).toHaveLength(17);

    // Verify items_fts virtual table exists
    const ftsRow = await driver.getFirst<{ name: string; sql: string }>(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name = 'items_fts'`,
    );
    expect(ftsRow?.name).toBe('items_fts');
    expect(ftsRow?.sql.toLowerCase()).toContain('using fts5');
    expect(ftsRow?.sql.toLowerCase()).toContain('porter unicode61');
  });

  it('upgrades cleanly and idempotently from v2 to v5', async () => {
    const v2 = await runMigrations(driver, [migration0001Initial, migration0002WatchedFolders]);
    expect(v2.currentVersion).toBe(2);
    expect(v2.appliedVersions).toEqual([1, 2]);

    const upgraded = await runMigrations(driver, ALL_MIGRATIONS);
    expect(upgraded.currentVersion).toBe(5);
    expect(upgraded.appliedVersions).toEqual([3, 4, 5]);

    const rerun = await runMigrations(driver, ALL_MIGRATIONS);
    expect(rerun.appliedVersions).toEqual([]);

    // Confirm ai_memories gained tier and approval_status
    const memCols = await driver.getAll<{ name: string }>('PRAGMA table_info(ai_memories)');
    const memColNames = memCols.map((c) => c.name);
    expect(memColNames).toContain('tier');
    expect(memColNames).toContain('approval_status');

    // Confirm ai_audit_log columns
    const auditCols = await driver.getAll<{ name: string }>('PRAGMA table_info(ai_audit_log)');
    const auditColNames = auditCols.map((c) => c.name);
    expect(auditColNames).toContain('provider');
    expect(auditColNames).toContain('sent_item_ids_json');
    expect(auditColNames).toContain('sent_char_count');
    expect(auditColNames).toContain('latency_ms');
  });
});
