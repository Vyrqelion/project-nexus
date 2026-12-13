import type { Migration } from './0001_initial';

/**
 * Migration 0004: Encrypted LAN Sync peers metadata & sync runs audit table.
 * Extends existing `devices` table with Ed25519/X25519 keys, LAN endpoint info,
 * bidirectional HLC cursors, primary-device flag, and revocation timestamp.
 */
export const migration0004SyncPeersAndConflicts: Migration = {
  version: 4,
  name: '0004_sync_peers_and_conflicts',
  sql: `
ALTER TABLE devices ADD COLUMN ed25519_pub_b64 TEXT;
ALTER TABLE devices ADD COLUMN x25519_pub_b64 TEXT;
ALTER TABLE devices ADD COLUMN last_seen_ip TEXT;
ALTER TABLE devices ADD COLUMN last_seen_port INTEGER;
ALTER TABLE devices ADD COLUMN last_sent_hlc TEXT;
ALTER TABLE devices ADD COLUMN last_received_hlc TEXT;
ALTER TABLE devices ADD COLUMN last_sync_at TEXT;
ALTER TABLE devices ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1));
ALTER TABLE devices ADD COLUMN revoked_at TEXT;

CREATE INDEX IF NOT EXISTS idx_change_journal_device_hlc
  ON change_journal(device_id, hlc ASC);

CREATE TABLE IF NOT EXISTS sync_runs (
  id TEXT PRIMARY KEY,
  peer_device_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('bidirectional', 'push', 'pull')),
  pushed_count INTEGER NOT NULL DEFAULT 0,
  pulled_count INTEGER NOT NULL DEFAULT 0,
  conflicts_count INTEGER NOT NULL DEFAULT 0,
  attachments_transferred INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'error')),
  error_text TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_started_at
  ON sync_runs(started_at DESC);
`,
};
