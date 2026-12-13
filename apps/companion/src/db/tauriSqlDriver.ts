import type { NexusSqlDriver, SqlRow, SqlRunResult, SqlValue } from '@nexus/core-schema';
import { invoke } from '@tauri-apps/api/core';

export const BLOB_ENVELOPE_KEY = '__nexus_blob_b64';

export type TauriInvokeFn = <T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<T>;

export interface TauriSqlDiagnostics {
  sqliteVersion: string;
  fts5Enabled: boolean;
  dbPath: string;
  dbSizeBytes: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function serializeSqlParam(value: SqlValue): unknown {
  if (value instanceof Uint8Array) {
    return { [BLOB_ENVELOPE_KEY]: bytesToBase64(value) };
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  return value;
}

export function deserializeSqlRow<T extends SqlRow = SqlRow>(raw: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (
      val !== null &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      BLOB_ENVELOPE_KEY in val &&
      typeof (val as Record<string, unknown>)[BLOB_ENVELOPE_KEY] === 'string'
    ) {
      out[key] = base64ToBytes((val as Record<string, string>)[BLOB_ENVELOPE_KEY] as string);
    } else {
      out[key] = val;
    }
  }
  return out as T;
}

/**
 * Serialized ACID SQLite driver over Tauri v2 `rusqlite` commands.
 * - Top-level transactions are queued through a strict FIFO promise mutex so overlapping
 *   async calls never collide with `cannot start a transaction within a transaction`.
 * - Re-entrant nested `withTransaction` calls use SQLite `SAVEPOINT` / `RELEASE` / `ROLLBACK TO`.
 */
export class TauriSqlDriver implements NexusSqlDriver {
  private readonly invokeFn: TauriInvokeFn;
  private txQueue: Promise<void> = Promise.resolve();
  private savepointSeq = 0;

  constructor(invokeFn: TauriInvokeFn = invoke) {
    this.invokeFn = invokeFn;
  }

  async exec(sql: string): Promise<void> {
    await this.invokeFn<void>('nexus_sql_exec', { sql });
  }

  async run(sql: string, params: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const serialized = params.map(serializeSqlParam);
    const res = await this.invokeFn<{ changes: number; lastInsertRowid: number }>(
      'nexus_sql_run',
      { sql, params: serialized },
    );
    return {
      changes: res.changes,
      lastInsertRowid: res.lastInsertRowid,
    };
  }

  async getFirst<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T | null> {
    const rows = await this.getAll<T>(sql, params);
    return rows[0] ?? null;
  }

  async getAll<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    const serialized = params.map(serializeSqlParam);
    const rows = await this.invokeFn<Record<string, unknown>[]>('nexus_sql_query', {
      sql,
      params: serialized,
    });
    return rows.map((row) => deserializeSqlRow<T>(row));
  }

  async withTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> {
    return this.enqueueTopLevelTransaction(fn);
  }

  async getDiagnostics(): Promise<TauriSqlDiagnostics> {
    return this.invokeFn<TauriSqlDiagnostics>('nexus_sql_diagnostics');
  }

  private enqueueTopLevelTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> {
    const previous = this.txQueue;
    let release!: () => void;
    this.txQueue = new Promise<void>((resolve) => {
      release = resolve;
    });

    return previous.then(async () => {
      try {
        await this.invokeFn<void>('nexus_sql_tx_begin');
        const scopedTx = this.createScopedTxDriver();
        try {
          const result = await fn(scopedTx);
          await this.invokeFn<void>('nexus_sql_tx_commit');
          return result;
        } catch (err) {
          try {
            await this.invokeFn<void>('nexus_sql_tx_rollback');
          } catch {
            // Preserve original error even if rollback fails
          }
          throw err;
        }
      } finally {
        release();
      }
    });
  }

  private createScopedTxDriver(): NexusSqlDriver {
    const parent = this;
    return {
      exec: (sql) => parent.exec(sql),
      run: (sql, params) => parent.run(sql, params),
      getFirst: (sql, params) => parent.getFirst(sql, params),
      getAll: (sql, params) => parent.getAll(sql, params),
      withTransaction: async <T>(nestedFn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> => {
        parent.savepointSeq += 1;
        const spName = `nexus_sp_${parent.savepointSeq}`;
        await parent.exec(`SAVEPOINT ${spName}`);
        try {
          const result = await nestedFn(parent.createScopedTxDriver());
          await parent.exec(`RELEASE SAVEPOINT ${spName}`);
          return result;
        } catch (err) {
          try {
            await parent.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
            await parent.exec(`RELEASE SAVEPOINT ${spName}`);
          } catch {
            // Preserve original error
          }
          throw err;
        }
      },
    };
  }
}
