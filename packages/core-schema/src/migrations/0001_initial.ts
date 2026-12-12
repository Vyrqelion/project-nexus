/**
 * Migration 0001: Initial PROJECT NEXUS v1 Schema.
 *
 * Creates all 13 domain tables (plus `_migrations` managed by the migrator = 14 tables total)
 * and the `items_fts` FTS5 virtual table with sync triggers for `items` and `item_tags`.
 */

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migration0001Initial: Migration = {
  version: 1,
  name: '0001_initial',
  sql: `
-- 1. Core polymorphic Items table
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('note', 'file', 'bookmark', 'snippet', 'task', 'notification')),
  title TEXT NOT NULL,
  body_md TEXT NOT NULL DEFAULT '',
  extracted_text TEXT NOT NULL DEFAULT '',
  source_uri TEXT,
  source_app TEXT,
  mime_type TEXT,
  content_hash TEXT,
  status TEXT NOT NULL DEFAULT 'inbox' CHECK (status IN ('inbox', 'active', 'archived')),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_items_type_status ON items(type, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_items_content_hash ON items(content_hash) WHERE content_hash IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_items_updated_at ON items(updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_items_pinned ON items(pinned DESC, updated_at DESC) WHERE deleted_at IS NULL;

-- 2. Item Attachments
CREATE TABLE IF NOT EXISTS item_attachments (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  local_path TEXT,
  saf_uri TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
  sha256 TEXT,
  ocr_status TEXT NOT NULL DEFAULT 'none' CHECK (ocr_status IN ('none', 'pending', 'processing', 'done', 'failed')),
  synced_mask INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_item_attachments_item_id ON item_attachments(item_id);
CREATE INDEX IF NOT EXISTS idx_item_attachments_sha256 ON item_attachments(sha256) WHERE sha256 IS NOT NULL;

-- 3. Contexts (Workspaces / Projects / Focus Spaces)
CREATE TABLE IF NOT EXISTS contexts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  color_token TEXT NOT NULL DEFAULT '#6366F1',
  icon TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
  last_opened_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_contexts_status ON contexts(status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_contexts_last_opened ON contexts(last_opened_at DESC) WHERE deleted_at IS NULL;

-- 4. Tags
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

-- 5. Item-Tag Join Table
CREATE TABLE IF NOT EXISTS item_tags (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'ai', 'rule')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_item_tags_tag_id ON item_tags(tag_id);

-- 6. Knowledge Graph Edges
CREATE TABLE IF NOT EXISTS edges (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  relation_type TEXT NOT NULL CHECK (relation_type IN ('in_context', 'backlink', 'references', 'derived_from', 'duplicate_of')),
  weight REAL NOT NULL DEFAULT 1.0,
  created_by TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_edges_from_id ON edges(from_id, relation_type) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_edges_to_id ON edges(to_id, relation_type) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_edges_unique_active
  ON edges(from_id, to_id, relation_type)
  WHERE deleted_at IS NULL;

-- 7. FTS5 Full-Text Search Virtual Table
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  item_id UNINDEXED,
  title,
  body_md,
  extracted_text,
  tags_flat,
  tokenize='porter unicode61'
);

-- FTS5 Sync Triggers on items
CREATE TRIGGER IF NOT EXISTS trg_items_fts_after_insert
AFTER INSERT ON items
WHEN NEW.deleted_at IS NULL
BEGIN
  DELETE FROM items_fts WHERE item_id = NEW.id;
  INSERT INTO items_fts (item_id, title, body_md, extracted_text, tags_flat)
  VALUES (
    NEW.id,
    NEW.title,
    NEW.body_md,
    NEW.extracted_text,
    COALESCE((
      SELECT group_concat(t.name, ' ')
      FROM item_tags it
      INNER JOIN tags t ON t.id = it.tag_id
      WHERE it.item_id = NEW.id
    ), '')
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_items_fts_after_update
AFTER UPDATE ON items
BEGIN
  DELETE FROM items_fts WHERE item_id = NEW.id;
  INSERT INTO items_fts (item_id, title, body_md, extracted_text, tags_flat)
  SELECT
    NEW.id,
    NEW.title,
    NEW.body_md,
    NEW.extracted_text,
    COALESCE((
      SELECT group_concat(t.name, ' ')
      FROM item_tags it
      INNER JOIN tags t ON t.id = it.tag_id
      WHERE it.item_id = NEW.id
    ), '')
  WHERE NEW.deleted_at IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_items_fts_after_delete
AFTER DELETE ON items
BEGIN
  DELETE FROM items_fts WHERE item_id = OLD.id;
END;

-- FTS5 Sync Triggers on item_tags
CREATE TRIGGER IF NOT EXISTS trg_item_tags_fts_after_insert
AFTER INSERT ON item_tags
BEGIN
  DELETE FROM items_fts WHERE item_id = NEW.item_id;
  INSERT INTO items_fts (item_id, title, body_md, extracted_text, tags_flat)
  SELECT
    i.id,
    i.title,
    i.body_md,
    i.extracted_text,
    COALESCE((
      SELECT group_concat(t.name, ' ')
      FROM item_tags it
      INNER JOIN tags t ON t.id = it.tag_id
      WHERE it.item_id = i.id
    ), '')
  FROM items i
  WHERE i.id = NEW.item_id AND i.deleted_at IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_item_tags_fts_after_delete
AFTER DELETE ON item_tags
BEGIN
  DELETE FROM items_fts WHERE item_id = OLD.item_id;
  INSERT INTO items_fts (item_id, title, body_md, extracted_text, tags_flat)
  SELECT
    i.id,
    i.title,
    i.body_md,
    i.extracted_text,
    COALESCE((
      SELECT group_concat(t.name, ' ')
      FROM item_tags it
      INNER JOIN tags t ON t.id = it.tag_id
      WHERE it.item_id = i.id
    ), '')
  FROM items i
  WHERE i.id = OLD.item_id AND i.deleted_at IS NULL;
END;

-- 8. Item Embeddings (Phase 3 vector search)
CREATE TABLE IF NOT EXISTS item_embeddings (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  chunk_text TEXT NOT NULL,
  model_id TEXT NOT NULL,
  vector_blob BLOB NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (item_id, chunk_index, model_id)
);

CREATE INDEX IF NOT EXISTS idx_item_embeddings_item_id ON item_embeddings(item_id);

-- 9. Append-Only HLC Change Journal (Phase 2 LAN Sync)
CREATE TABLE IF NOT EXISTS change_journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  hlc TEXT NOT NULL,
  device_id TEXT NOT NULL,
  entity_table TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  payload_json TEXT NOT NULL,
  synced_to_peers_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_change_journal_hlc ON change_journal(hlc ASC);
CREATE INDEX IF NOT EXISTS idx_change_journal_entity ON change_journal(entity_table, entity_id);

-- 10. Activity Log
CREATE TABLE IF NOT EXISTS activity_log (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  context_id TEXT REFERENCES contexts(id) ON DELETE SET NULL,
  device_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_log_created_at ON activity_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_log_item_id ON activity_log(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_activity_log_context_id ON activity_log(context_id) WHERE context_id IS NOT NULL;

-- 11. AI Memories (Phase 3)
CREATE TABLE IF NOT EXISTS ai_memories (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  source_item_ids_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_memories_category ON ai_memories(category) WHERE deleted_at IS NULL;

-- 12. Automations (Phase 4)
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  trigger_type TEXT NOT NULL,
  trigger_config_json TEXT NOT NULL DEFAULT '{}',
  conditions_json TEXT NOT NULL DEFAULT '[]',
  actions_json TEXT NOT NULL DEFAULT '[]',
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_automations_enabled ON automations(enabled) WHERE deleted_at IS NULL;

-- 13. Automation Runs (Phase 4)
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'skipped')),
  trigger_event_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  result_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_automation_runs_automation_id ON automation_runs(automation_id, started_at DESC);

-- 14. Devices (Phase 2 Sync Peers)
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('android', 'windows', 'macos', 'linux', 'ios')),
  public_key TEXT,
  last_seen_at TEXT,
  last_synced_hlc TEXT,
  trusted INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
};
