import type { NexusSqlDriver } from '../driver';
import type { ActivityLogEntry } from '../types';
import { ulid } from '../ulid';
import { mapActivityLogRow, type RepositoryContext } from './base';

export interface RecordActivityInput {
  event_type: string;
  summary: string;
  item_id?: string | null;
  context_id?: string | null;
  metadata?: Record<string, unknown>;
}

export class ActivityRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async record(
    input: RecordActivityInput,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<ActivityLogEntry> {
    const id = ulid();
    const now = new Date().toISOString();
    const metadataJson = JSON.stringify(input.metadata ?? {});

    await tx.run(
      `INSERT INTO activity_log (
        id, event_type, item_id, context_id, device_id, summary, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.event_type,
        input.item_id ?? null,
        input.context_id ?? null,
        this.ctx.deviceId,
        input.summary,
        metadataJson,
        now,
      ],
    );

    return {
      id,
      event_type: input.event_type,
      item_id: input.item_id ?? null,
      context_id: input.context_id ?? null,
      device_id: this.ctx.deviceId,
      summary: input.summary,
      metadata_json: metadataJson,
      created_at: now,
    };
  }

  async listRecent(
    limit: number = 50,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<ActivityLogEntry[]> {
    const rows = await tx.getAll(
      'SELECT * FROM activity_log ORDER BY created_at DESC, id DESC LIMIT ?',
      [limit],
    );
    return rows.map(mapActivityLogRow);
  }

  async count(tx: NexusSqlDriver = this.ctx.driver): Promise<number> {
    const row = await tx.getFirst<{ count: number }>(
      'SELECT COUNT(*) AS count FROM activity_log',
    );
    return Number(row?.count ?? 0);
  }
}
