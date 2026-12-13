import type { NexusSqlDriver } from '../driver';
import type { ChangeJournalEntry, JournalOp } from '../types';
import { mapChangeJournalRow, type RepositoryContext } from './base';

export interface AppendJournalInput {
  entity_table: string;
  entity_id: string;
  op: JournalOp;
  payload: unknown;
  hlc?: string;
  device_id?: string;
}

export class ChangeJournalRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async append(
    input: AppendJournalInput,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<ChangeJournalEntry> {
    const hlcStamp = input.hlc ?? this.ctx.clock.tick();
    const deviceId = input.device_id ?? this.ctx.deviceId;
    const now = new Date().toISOString();
    const payloadJson =
      typeof input.payload === 'string' ? input.payload : JSON.stringify(input.payload);

    const result = await tx.run(
      `INSERT INTO change_journal (
        hlc, device_id, entity_table, entity_id, op, payload_json, synced_to_peers_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?)`,
      [
        hlcStamp,
        deviceId,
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

  async hasEntry(
    hlc: string,
    deviceId: string,
    entityId: string,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<boolean> {
    const row = await tx.getFirst<{ count: number }>(
      `SELECT COUNT(*) AS count FROM change_journal
       WHERE hlc = ? AND device_id = ? AND entity_id = ?`,
      [hlc, deviceId, entityId],
    );
    return Number(row?.count ?? 0) > 0;
  }

  async getSinceHlc(
    sinceHlc: string | null,
    limit: number = 500,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<ChangeJournalEntry[]> {
    return this.getChangesSince(sinceHlc, undefined, limit, tx);
  }

  /**
   * Returns journal entries strictly newer than `sinceHlc`, optionally excluding changes
   * originally authored by `excludeDeviceId` so peers never echo each other's changes.
   */
  async getChangesSince(
    sinceHlc: string | null,
    excludeDeviceId?: string,
    limit: number = 500,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<ChangeJournalEntry[]> {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (sinceHlc) {
      conditions.push('hlc > ?');
      params.push(sinceHlc);
    }
    if (excludeDeviceId) {
      conditions.push('device_id != ?');
      params.push(excludeDeviceId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(limit);

    const rows = await tx.getAll(
      `SELECT * FROM change_journal ${whereClause} ORDER BY hlc ASC, seq ASC LIMIT ?`,
      params,
    );
    return rows.map(mapChangeJournalRow);
  }

  async countChangesSince(
    sinceHlc: string | null,
    excludeDeviceId?: string,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<number> {
    const conditions: string[] = [];
    const params: string[] = [];

    if (sinceHlc) {
      conditions.push('hlc > ?');
      params.push(sinceHlc);
    }
    if (excludeDeviceId) {
      conditions.push('device_id != ?');
      params.push(excludeDeviceId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const row = await tx.getFirst<{ count: number }>(
      `SELECT COUNT(*) AS count FROM change_journal ${whereClause}`,
      params,
    );
    return Number(row?.count ?? 0);
  }

  /** Returns the latest device_id that modified an entity (for cross-device provenance pills). */
  async getLatestOriginForEntities(
    entityTable: string,
    entityIds: readonly string[],
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<Record<string, string>> {
    if (entityIds.length === 0) return {};
    const placeholders = entityIds.map(() => '?').join(', ');
    const rows = await tx.getAll<{ entity_id: string; device_id: string }>(
      `SELECT entity_id, device_id
       FROM change_journal
       WHERE entity_table = ? AND entity_id IN (${placeholders})
       ORDER BY hlc ASC, seq ASC`,
      [entityTable, ...entityIds],
    );
    const map: Record<string, string> = {};
    for (const r of rows) {
      map[String(r.entity_id)] = String(r.device_id);
    }
    return map;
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
