/**
 * Platform-agnostic SQLite driver contract for PROJECT NEXUS.
 * Implemented by `expo-sqlite` on Android/iOS, `node:sqlite` in Node tests,
 * and Tauri/Rust SQLite in the future Windows companion.
 */

export type SqlValue = string | number | boolean | null | Uint8Array;
export type SqlRow = Record<string, unknown>;

export interface SqlRunResult {
  changes: number;
  lastInsertRowid?: number | bigint;
}

export interface NexusSqlDriver {
  /** Execute one or more DDL/PRAGMA SQL statements without returning rows. */
  exec(sql: string): Promise<void>;

  /** Execute a parameterized write statement (INSERT, UPDATE, DELETE). */
  run(sql: string, params?: readonly SqlValue[]): Promise<SqlRunResult>;

  /** Execute a parameterized query and return the first row, or null if none. */
  getFirst<T extends SqlRow = SqlRow>(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<T | null>;

  /** Execute a parameterized query and return all matching rows. */
  getAll<T extends SqlRow = SqlRow>(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<T[]>;

  /**
   * Execute `fn` inside an atomic database transaction.
   * Implementations MUST support re-entrant / nested calls (e.g. via SAVEPOINT)
   * so composed repository calls never throw nested `BEGIN TRANSACTION` errors.
   */
  withTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T>;
}
