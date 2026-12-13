import type { NexusSqlDriver, SqlRow } from '../driver';
import type {
  DevicePlatform,
  SyncPeerDevice,
  UpdatePeerSyncCursorsInput,
  UpsertSyncPeerInput,
} from '../types';
import type { RepositoryContext } from './base';

function mapDeviceRow(row: SqlRow): SyncPeerDevice {
  return {
    id: String(row.id),
    name: String(row.name),
    platform: String(row.platform) as DevicePlatform,
    ed25519_pub_b64: row.ed25519_pub_b64 != null ? String(row.ed25519_pub_b64) : null,
    x25519_pub_b64: row.x25519_pub_b64 != null ? String(row.x25519_pub_b64) : null,
    last_seen_ip: row.last_seen_ip != null ? String(row.last_seen_ip) : null,
    last_seen_port: row.last_seen_port != null ? Number(row.last_seen_port) : null,
    last_sent_hlc: row.last_sent_hlc != null ? String(row.last_sent_hlc) : null,
    last_received_hlc: row.last_received_hlc != null ? String(row.last_received_hlc) : null,
    last_sync_at: row.last_sync_at != null ? String(row.last_sync_at) : null,
    is_primary: Number(row.is_primary ?? 0) === 1,
    trusted: Number(row.trusted ?? 0) === 1,
    revoked_at: row.revoked_at != null ? String(row.revoked_at) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export class DeviceRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async upsertPeer(
    input: UpsertSyncPeerInput,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<SyncPeerDevice> {
    const now = new Date().toISOString();
    const existing = await tx.getFirst('SELECT * FROM devices WHERE id = ?', [input.id]);

    if (existing) {
      await tx.run(
        `UPDATE devices
         SET name = ?,
             platform = ?,
             public_key = ?,
             ed25519_pub_b64 = ?,
             x25519_pub_b64 = ?,
             last_seen_ip = COALESCE(?, last_seen_ip),
             last_seen_port = COALESCE(?, last_seen_port),
             is_primary = ?,
             trusted = 1,
             revoked_at = NULL,
             last_seen_at = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          input.name,
          input.platform,
          input.ed25519_pub_b64,
          input.ed25519_pub_b64,
          input.x25519_pub_b64,
          input.last_seen_ip ?? null,
          input.last_seen_port ?? null,
          input.is_primary ? 1 : 0,
          now,
          now,
          input.id,
        ],
      );
    } else {
      await tx.run(
        `INSERT INTO devices (
          id, name, platform, public_key, ed25519_pub_b64, x25519_pub_b64,
          last_seen_ip, last_seen_port, is_primary, trusted, revoked_at,
          last_seen_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?)`,
        [
          input.id,
          input.name,
          input.platform,
          input.ed25519_pub_b64,
          input.ed25519_pub_b64,
          input.x25519_pub_b64,
          input.last_seen_ip ?? null,
          input.last_seen_port ?? null,
          input.is_primary ? 1 : 0,
          now,
          now,
          now,
        ],
      );
    }

    const row = await tx.getFirst('SELECT * FROM devices WHERE id = ?', [input.id]);
    if (!row) {
      throw new Error(`Failed to read back device ${input.id}`);
    }
    return mapDeviceRow(row);
  }

  async listActivePeers(tx: NexusSqlDriver = this.ctx.driver): Promise<SyncPeerDevice[]> {
    const rows = await tx.getAll(
      `SELECT * FROM devices
       WHERE trusted = 1 AND revoked_at IS NULL
       ORDER BY updated_at DESC`,
    );
    return rows.map(mapDeviceRow);
  }

  async getById(
    id: string,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<SyncPeerDevice | null> {
    const row = await tx.getFirst('SELECT * FROM devices WHERE id = ?', [id]);
    return row ? mapDeviceRow(row) : null;
  }

  async updateSyncCursors(
    id: string,
    input: UpdatePeerSyncCursorsInput,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<SyncPeerDevice | null> {
    const now = new Date().toISOString();
    await tx.run(
      `UPDATE devices
       SET last_sent_hlc = COALESCE(?, last_sent_hlc),
           last_received_hlc = COALESCE(?, last_received_hlc),
           last_synced_hlc = COALESCE(?, last_synced_hlc),
           last_seen_ip = COALESCE(?, last_seen_ip),
           last_seen_port = COALESCE(?, last_seen_port),
           last_sync_at = ?,
           last_seen_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        input.last_sent_hlc ?? null,
        input.last_received_hlc ?? null,
        input.last_received_hlc ?? input.last_sent_hlc ?? null,
        input.last_seen_ip ?? null,
        input.last_seen_port ?? null,
        input.last_sync_at ?? now,
        now,
        now,
        id,
      ],
    );
    return this.getById(id, tx);
  }

  async revokePeer(
    id: string,
    tx: NexusSqlDriver = this.ctx.driver,
  ): Promise<SyncPeerDevice | null> {
    const now = new Date().toISOString();
    await tx.run(
      `UPDATE devices
       SET trusted = 0, revoked_at = ?, updated_at = ?
       WHERE id = ?`,
      [now, now, id],
    );
    return this.getById(id, tx);
  }
}
