import type { NexusSqlDriver } from './driver';
import { ALL_MIGRATIONS, type Migration } from './migrations/index';

export interface MigrationRunResult {
  currentVersion: number;
  appliedVersions: number[];
  totalMigrations: number;
}

const CREATE_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS _migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;

/**
 * Runs all pending schema migrations inside atomic transactions.
 * Idempotent: safe to call on every app startup.
 */
export async function runMigrations(
  driver: NexusSqlDriver,
  migrations: readonly Migration[] = ALL_MIGRATIONS,
): Promise<MigrationRunResult> {
  await driver.exec('PRAGMA foreign_keys = ON;');
  await driver.exec(CREATE_MIGRATIONS_TABLE_SQL);

  const existingRows = await driver.getAll<{ version: number }>(
    'SELECT version FROM _migrations ORDER BY version ASC',
  );
  const appliedSet = new Set<number>(existingRows.map((row) => Number(row.version)));

  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const newlyApplied: number[] = [];

  for (const migration of sorted) {
    if (appliedSet.has(migration.version)) {
      continue;
    }

    await driver.withTransaction(async (tx) => {
      await tx.exec(migration.sql);
      await tx.run(
        'INSERT INTO _migrations (version, name, applied_at) VALUES (?, ?, ?)',
        [migration.version, migration.name, new Date().toISOString()],
      );
    });

    appliedSet.add(migration.version);
    newlyApplied.push(migration.version);
  }

  const currentVersion = await getCurrentSchemaVersion(driver);

  return {
    currentVersion,
    appliedVersions: newlyApplied,
    totalMigrations: sorted.length,
  };
}

/**
 * Returns the highest applied migration version, or 0 if none have been applied.
 */
export async function getCurrentSchemaVersion(driver: NexusSqlDriver): Promise<number> {
  const row = await driver.getFirst<{ version: number | null }>(
    'SELECT MAX(version) AS version FROM _migrations',
  );
  return row?.version != null ? Number(row.version) : 0;
}
