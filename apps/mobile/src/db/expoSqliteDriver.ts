import type { NexusSqlDriver, SqlRow, SqlRunResult, SqlValue } from '@nexus/core-schema';
import * as SQLite from 'expo-sqlite';
import { assertValidHexKey, DatabaseInitError, getOrCreateMasterKey } from './keyManager';

type SQLiteBindValue = SQLite.SQLiteBindValue;

function toBindParams(params: readonly SqlValue[] = []): SQLiteBindValue[] {
  return params.map((value) => {
    if (typeof value === 'boolean') {
      return value ? 1 : 0;
    }
    return value;
  });
}

/**
 * Transaction-scoped NexusSqlDriver wrapping the keyed expo-sqlite connection.
 * Nested `withTransaction` calls use SQLite SAVEPOINTs to avoid nested BEGIN TRANSACTION errors.
 */
class ScopedExpoTransactionDriver implements NexusSqlDriver {
  private savepointCounter = 0;

  constructor(private readonly txn: SQLite.SQLiteDatabase) {}

  async exec(sql: string): Promise<void> {
    await this.txn.execAsync(sql);
  }

  async run(sql: string, params: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const result = await this.txn.runAsync(sql, toBindParams(params));
    return {
      changes: result.changes,
      lastInsertRowid: result.lastInsertRowId,
    };
  }

  async getFirst<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T | null> {
    const row = await this.txn.getFirstAsync<T>(sql, toBindParams(params));
    return row ?? null;
  }

  async getAll<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    return this.txn.getAllAsync<T>(sql, toBindParams(params));
  }

  async withTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> {
    this.savepointCounter += 1;
    const sp = `sp_nexus_${this.savepointCounter}`;
    await this.txn.execAsync(`SAVEPOINT ${sp};`);
    try {
      const result = await fn(this);
      await this.txn.execAsync(`RELEASE SAVEPOINT ${sp};`);
      return result;
    } catch (error) {
      await this.txn.execAsync(`ROLLBACK TO SAVEPOINT ${sp};`);
      await this.txn.execAsync(`RELEASE SAVEPOINT ${sp};`);
      throw error;
    }
  }
}

/**
 * Production NexusSqlDriver backed by `expo-sqlite` async API.
 *
 * Uses a serialized transaction queue on the already-keyed SQLite connection instead of
 * `withExclusiveTransactionAsync`, which opens an unkeyed second connection that fails
 * under SQLCipher encryption.
 */
export class ExpoSqliteDriver implements NexusSqlDriver {
  private txChain: Promise<void> = Promise.resolve();

  constructor(private readonly db: SQLite.SQLiteDatabase) {}

  async exec(sql: string): Promise<void> {
    await this.db.execAsync(sql);
  }

  async run(sql: string, params: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const result = await this.db.runAsync(sql, toBindParams(params));
    return {
      changes: result.changes,
      lastInsertRowid: result.lastInsertRowId,
    };
  }

  async getFirst<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T | null> {
    const row = await this.db.getFirstAsync<T>(sql, toBindParams(params));
    return row ?? null;
  }

  async getAll<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    return this.db.getAllAsync<T>(sql, toBindParams(params));
  }

  async withTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const scoped = new ScopedExpoTransactionDriver(this.db);
      await this.db.execAsync('BEGIN IMMEDIATE;');
      try {
        const result = await fn(scoped);
        await this.db.execAsync('COMMIT;');
        return result;
      } catch (error) {
        try {
          await this.db.execAsync('ROLLBACK;');
        } catch {
          // SQLite may have already rolled back; preserve original error
        }
        throw error;
      }
    };

    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

export interface OpenedExpoDatabase {
  driver: ExpoSqliteDriver;
  sqliteVersion: string;
  sqlCipherActive: boolean;
  sqlCipherVersion: string | null;
  fts5Active: boolean;
}

const DB_FILE_NAME = 'nexus_v1.db';

/**
 * Opens the local NEXUS SQLite database, enforces SQLCipher `PRAGMA key` FIRST when available,
 * enables WAL mode + foreign keys, and verifies FTS5 support.
 */
export async function openExpoNexusDatabase(): Promise<OpenedExpoDatabase> {
  let db: SQLite.SQLiteDatabase;
  try {
    db = await SQLite.openDatabaseAsync(DB_FILE_NAME);
  } catch (error) {
    throw new DatabaseInitError(
      'DB_OPEN_ERROR',
      'Could not open local SQLite database file.',
      error,
    );
  }

  let sqlCipherVersion: string | null = null;
  let sqlCipherActive = false;

  // 1. Check whether SQLCipher is compiled into this binary BEFORE any table query
  try {
    const cipherRow = await db.getFirstAsync<{ cipher_version?: string }>(
      'PRAGMA cipher_version;',
    );
    if (cipherRow?.cipher_version && cipherRow.cipher_version.trim().length > 0) {
      sqlCipherVersion = cipherRow.cipher_version.trim();
      const hexKey = assertValidHexKey(await getOrCreateMasterKey());
      // Strictly validated 64-char hex literal — never logged
      await db.execAsync(`PRAGMA key = "x'${hexKey}'";`);
      sqlCipherActive = true;
    }
  } catch (error) {
    if (error instanceof DatabaseInitError) {
      throw error;
    }
    throw new DatabaseInitError(
      'SQLCIPHER_KEY_ERROR',
      'Failed to unlock encrypted SQLCipher database. Verify Keystore integrity.',
      error,
    );
  }

  // 2. Enable WAL mode and foreign key enforcement
  try {
    await db.execAsync('PRAGMA journal_mode = WAL;');
    await db.execAsync('PRAGMA foreign_keys = ON;');
  } catch (error) {
    throw new DatabaseInitError(
      'DB_OPEN_ERROR',
      'Database opened but failed PRAGMA initialization (WAL / foreign_keys).',
      error,
    );
  }

  // 3. Probe SQLite version and FTS5 compile option
  const versionRow = await db.getFirstAsync<{ version: string }>(
    'SELECT sqlite_version() AS version;',
  );
  const ftsRow = await db.getFirstAsync<{ enabled: number }>(
    "SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled;",
  );

  return {
    driver: new ExpoSqliteDriver(db),
    sqliteVersion: versionRow?.version ?? 'unknown',
    sqlCipherActive,
    sqlCipherVersion,
    fts5Active: Number(ftsRow?.enabled ?? 0) === 1,
  };
}
