import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_MIGRATIONS,
  getCurrentSchemaVersion,
  migration0001Initial,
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

  it('applies all migrations (v1 + v2), creates all 15 tables + items_fts, and is idempotent', async () => {
    const first = await runMigrations(driver);
    expect(first.currentVersion).toBe(2);
    expect(first.appliedVersions).toEqual([1, 2]);

    // Second run must be a no-op
    const second = await runMigrations(driver);
    expect(second.currentVersion).toBe(2);
    expect(second.appliedVersions).toEqual([]);
    expect(await getCurrentSchemaVersion(driver)).toBe(2);

    // Foreign keys pragma must be ON
    const fkRow = await driver.getFirst<{ foreign_keys: number }>('PRAGMA foreign_keys');
    expect(Number(fkRow?.foreign_keys)).toBe(1);

    // Verify all 15 regular tables exist (14 from v1 + watched_folders from v2)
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
      'tags',
      'watched_folders',
    ];

    expect(tableNames).toEqual(expectedTables);
    expect(tableNames).toHaveLength(15);

    // Verify items_fts virtual table exists
    const ftsRow = await driver.getFirst<{ name: string; sql: string }>(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name = 'items_fts'`,
    );
    expect(ftsRow?.name).toBe('items_fts');
    expect(ftsRow?.sql.toLowerCase()).toContain('using fts5');
    expect(ftsRow?.sql.toLowerCase()).toContain('porter unicode61');
  });

  it('upgrades cleanly and idempotently from v1 (0001_initial) to v2 (0002_watched_folders)', async () => {
    const v1 = await runMigrations(driver, [migration0001Initial]);
    expect(v1.currentVersion).toBe(1);
    expect(v1.appliedVersions).toEqual([1]);

    const upgraded = await runMigrations(driver, ALL_MIGRATIONS);
    expect(upgraded.currentVersion).toBe(2);
    expect(upgraded.appliedVersions).toEqual([2]);

    const rerun = await runMigrations(driver, ALL_MIGRATIONS);
    expect(rerun.appliedVersions).toEqual([]);

    // Confirm item_attachments gained saf_last_modified and watched_folder_id
    const cols = await driver.getAll<{ name: string }>('PRAGMA table_info(item_attachments)');
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain('saf_last_modified');
    expect(colNames).toContain('watched_folder_id');
  });
});
