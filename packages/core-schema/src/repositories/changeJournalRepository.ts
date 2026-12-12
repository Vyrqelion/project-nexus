import type { NexusSqlDriver } from '../driver';
import type { ChangeJournalEntry, JournalOp } from '../types';
import { mapChangeJournalRow, type RepositoryContext } from './base';

export interface AppendJournalInput {
  entity_table: string;
  entity_id: string;
  op: JournalOp;
  payload: unknown;
  hlc?: string;
}

export class ChangeJournalRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async append(
    input: AppendJournalInput,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<ChangeJournalEntry> {
    const hlcStamp = input.hlc ?? this.ctx.clock.tick();
    const now = new Date().toISOString();
    const payloadJson = JSON.stringify(input.payload);

    const result = await tx.run(
      `INSERT INTO change_journal (
        hlc, device_id, entity_table, entity_id, op, payload_json, synced_to_peers_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?)`,
      [
        hlcStamp,
        this.ctx.deviceId,
        input.entity_table,
        input.entity_id,
        input.op,
        payloadJson,
        now,
      ],
    );

    const row = await tx.getFirst(
      'SELECT * FROM change_journal WHERE seq = ?',
      [Number(result.lastInsertRowid)],
    );

    if (!row) {
      throw new Error('Failed to read back appended change_journal entry');
    }

    return mapChangeJournalRow(row);
  }

  async getSinceHlc(
    sinceHlc: string | null,
    limit: number = 500,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<ChangeJournalEntry[]> {
    const rows = sinceHlc
      ? await tx.getAll(
          'SELECT * FROM change_journal WHERE hlc > ? ORDER BY hlc ASC, seq ASC LIMIT ?',
          [sinceHlc, limit],
        )
      : await tx.getAll(
          'SELECT * FROM change_journal ORDER BY hlc ASC, seq ASC LIMIT ?',
          [limit],
        );

    return rows.map(mapChangeJournalRow);
  }

  async getLatestHlc(tx: NexusSqlDriver = this.ctx.driver): Promise<string | null> {
    const row = await tx.getFirst<{ hlc: string | null }>(
      'SELECT hlc FROM change_journal ORDER BY hlc DESC, seq DESC LIMIT 1',
    );
    return row?.hlc ?? null;
  }

  async count(tx: NexusSqlDriver = this.ctx.driver): Promise<number> {
    const row = await tx.getFirst<{ count: number }>(
      'SELECT COUNT(*) AS count FROM change_journal',
    );
    return Number(row?.count ?? 0);
  }
}
