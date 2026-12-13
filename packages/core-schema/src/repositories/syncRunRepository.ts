import type { NexusSqlDriver, SqlRow } from '../driver';
import type {
  FinishSyncRunInput,
  StartSyncRunInput,
  SyncDirection,
  SyncRunEntry,
  SyncRunStatus,
} from '../types';
import { ulid } from '../ulid';
import type { RepositoryContext } from './base';

function mapSyncRunRow(row: SqlRow): SyncRunEntry {
  return {
    id: String(row.id),
    peer_device_id: String(row.peer_device_id),
    direction: String(row.direction) as SyncDirection,
    pushed_count: Number(row.pushed_count ?? 0),
    pulled_count: Number(row.pulled_count ?? 0),
    conflicts_count: Number(row.conflicts_count ?? 0),
    attachments_transferred: Number(row.attachments_transferred ?? 0),
    status: String(row.status) as SyncRunStatus,
    error_text: row.error_text != null ? String(row.error_text) : null,
    started_at: String(row.started_at),
    finished_at: row.finished_at != null ? String(row.finished_at) : null,
  };
}

export class SyncRunRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async recordStart(
    input: StartSyncRunInput,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<SyncRunEntry> {
    const id = input.id ?? ulid();
    const startedAt = new Date().toISOString();
    await tx.run(
      `INSERT INTO sync_runs (
        id, peer_device_id, direction, pushed_count, pulled_count,
        conflicts_count, attachments_transferred, status, error_text,
        started_at, finished_at
      ) VALUES (?, ?, ?, 0, 0, 0, 0, 'running', NULL, ?, NULL)`,
      [id, input.peer_device_id, input.direction ?? 'bidirectional', startedAt],
    );
    const row = await tx.getFirst('SELECT * FROM sync_runs WHERE id = ?', [id]);
    if (!row) {
      throw new Error(`Failed to read back sync_run ${id}`);
    }
    return mapSyncRunRow(row);
  }

  async recordFinish(
    id: string,
    input: FinishSyncRunInput,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<SyncRunEntry | null> {
    const finishedAt = new Date().toISOString();
    await tx.run(
      `UPDATE sync_runs
       SET pushed_count = ?,
           pulled_count = ?,
           conflicts_count = ?,
           attachments_transferred = ?,
           status = ?,
           error_text = ?,
           finished_at = ?
       WHERE id = ?`,
      [
        input.pushed_count ?? 0,
        input.pulled_count ?? 0,
        input.conflicts_count ?? 0,
        input.attachments_transferred ?? 0,
        input.status,
        input.error_text ?? null,
        finishedAt,
        id,
      ],
    );
    const row = await tx.getFirst('SELECT * FROM sync_runs WHERE id = ?', [id]);
    return row ? mapSyncRunRow(row) : null;
  }

  async listRecent(
    limit: number = 25,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<SyncRunEntry[]> {
    const rows = await tx.getAll(
      'SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT ?',
      [limit],
    );
    return rows.map(mapSyncRunRow);
  }
}
