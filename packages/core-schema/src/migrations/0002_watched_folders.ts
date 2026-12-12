import type { Migration } from './0001_initial';

/**
 * Migration 0002: Watched Folders & SAF Delta Tracking.
 *
 * Adds `watched_folders` table for Android Storage Access Framework (SAF) directories
 * and extends `item_attachments` with `saf_last_modified`, `watched_folder_id`,
 * and lookup indexes for incremental delta scanning.
 */
export const migration0002WatchedFolders: Migration = {
  version: 2,
  name: '0002_watched_folders',
  sql: `
CREATE TABLE IF NOT EXISTS watched_folders (
  id TEXT PRIMARY KEY,
  tree_uri TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  auto_context_id TEXT REFERENCES contexts(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  last_scanned_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watched_folders_enabled ON watched_folders(enabled);

ALTER TABLE item_attachments ADD COLUMN saf_last_modified INTEGER;
ALTER TABLE item_attachments ADD COLUMN watched_folder_id TEXT REFERENCES watched_folders(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_item_attachments_saf_uri
  ON item_attachments(saf_uri)
  WHERE saf_uri IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_item_attachments_watched_folder
  ON item_attachments(watched_folder_id)
  WHERE watched_folder_id IS NOT NULL;
`,
};
