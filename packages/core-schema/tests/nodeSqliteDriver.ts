import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { NexusSqlDriver, SqlRow, SqlRunResult, SqlValue } from '../src/driver';

function normalizeParams(params: readonly SqlValue[] = []): SQLInputValue[] {
  return params.map((value) => {
    if (typeof value === 'boolean') {
      return value ? 1 : 0;
    }
    return value;
  });
}

/**
 * Real SQLite driver backed by Node.js built-in `node:sqlite` (`DatabaseSync`).
 * Supports nested transactions via SQLite SAVEPOINTs.
 */
export class NodeSqliteDriver implements NexusSqlDriver {
  private readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(filename: string = ':memory:') {
    this.db = new DatabaseSync(filename);
    this.verifyFts5();
  }

  private verifyFts5(): void {
    const row = this.db
      .prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled")
      .get() as { enabled?: number } | undefined;
    if (!row || Number(row.enabled) !== 1) {
      throw new Error('SQLite FTS5 is not enabled in this Node.js runtime');
    }
  }

  getSqliteVersion(): string {
    const row = this.db.prepare('SELECT sqlite_version() AS version').get() as {
      version: string;
    };
    return row.version;
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async run(sql: string, params: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const stmt = this.db.prepare(sql);
    const result = stmt.run(...normalizeParams(params));
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  async getFirst<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeParams(params)) as T | undefined;
    return row ? ({ ...row } as T) : null;
  }

  async getAll<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...normalizeParams(params)) as T[];
    return rows.map((row) => ({ ...row }) as T);
  }

  async withTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> {
    const isNested = this.txDepth > 0;
    const savepointName = `sp_nexus_${this.txDepth + 1}`;
    this.txDepth += 1;

    try {
      if (isNested) {
        this.db.exec(`SAVEPOINT ${savepointName}`);
      } else {
        this.db.exec('BEGIN IMMEDIATE');
      }

      const result = await fn(this);

      if (isNested) {
        this.db.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } else {
        this.db.exec('COMMIT');
      }
      return result;
    } catch (error) {
      if (isNested) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
        this.db.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } else {
        this.db.exec('ROLLBACK');
      }
      throw error;
    } finally {
      this.txDepth -= 1;
    }
  }

  close(): void {
    this.db.close();
  }
}
