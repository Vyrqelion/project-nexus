import type { NexusSqlDriver, SqlRow } from '../driver';
import type { HlcClock } from '../hlc';
import type {
  ActivityLogEntry,
  AiAuditLogEntry,
  AiAuditStatus,
  AiMemory,
  AiProviderId,
  AiTaskType,
  ChangeJournalEntry,
  Context,
  ContextStatus,
  Edge,
  EdgeRelationType,
  Item,
  ItemSummary,
  ItemAttachment,
  ItemStatus,
  ItemType,
  JournalOp,
  MemoryApprovalStatus,
  MemoryTier,
  OcrStatus,
  Tag,
  WatchedFolder,
} from '../types';

export interface RepositoryContext {
  driver: NexusSqlDriver;
  deviceId: string;
  clock: HlcClock;
}

export const ITEM_SUMMARY_SELECT_COLS = `
  i.id, i.type, i.title,
  SUBSTR(COALESCE(NULLIF(i.body_md, ''), i.extracted_text, ''), 1, 240) AS preview_text,
  i.source_uri, i.source_app, i.mime_type, i.content_hash,
  i.status, i.pinned, i.created_at, i.updated_at, i.deleted_at
`.trim();

export function mapItemSummaryRow(row: SqlRow): ItemSummary {
  return {
    id: String(row.id),
    type: String(row.type) as ItemType,
    title: String(row.title),
    preview_text: String(row.preview_text ?? '').slice(0, 240),
    source_uri: row.source_uri == null ? null : String(row.source_uri),
    source_app: row.source_app == null ? null : String(row.source_app),
    mime_type: row.mime_type == null ? null : String(row.mime_type),
    content_hash: row.content_hash == null ? null : String(row.content_hash),
    status: String(row.status) as ItemStatus,
    pinned: Boolean(Number(row.pinned)),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
  };
}

export function mapItemRow(row: SqlRow): Item {
  return {
    id: String(row.id),
    type: String(row.type) as ItemType,
    title: String(row.title),
    body_md: String(row.body_md ?? ''),
    extracted_text: String(row.extracted_text ?? ''),
    source_uri: row.source_uri == null ? null : String(row.source_uri),
    source_app: row.source_app == null ? null : String(row.source_app),
    mime_type: row.mime_type == null ? null : String(row.mime_type),
    content_hash: row.content_hash == null ? null : String(row.content_hash),
    status: String(row.status) as ItemStatus,
    pinned: Boolean(Number(row.pinned)),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
  };
}

export function mapContextRow(row: SqlRow): Context {
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    description: String(row.description ?? ''),
    color_token: String(row.color_token ?? '#6366F1'),
    icon: row.icon == null ? null : String(row.icon),
    status: String(row.status) as ContextStatus,
    last_opened_at: row.last_opened_at == null ? null : String(row.last_opened_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
  };
}

export function mapEdgeRow(row: SqlRow): Edge {
  return {
    id: String(row.id),
    from_id: String(row.from_id),
    to_id: String(row.to_id),
    relation_type: String(row.relation_type) as EdgeRelationType,
    weight: Number(row.weight ?? 1.0),
    created_by: String(row.created_by ?? 'user'),
    created_at: String(row.created_at),
    deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
  };
}

export function mapTagRow(row: SqlRow): Tag {
  return {
    id: String(row.id),
    name: String(row.name),
    created_at: String(row.created_at),
  };
}

export function mapChangeJournalRow(row: SqlRow): ChangeJournalEntry {
  return {
    seq: Number(row.seq),
    hlc: String(row.hlc),
    device_id: String(row.device_id),
    entity_table: String(row.entity_table),
    entity_id: String(row.entity_id),
    op: String(row.op) as JournalOp,
    payload_json: String(row.payload_json),
    synced_to_peers_json: String(row.synced_to_peers_json ?? '[]'),
    created_at: String(row.created_at),
  };
}

export function mapActivityLogRow(row: SqlRow): ActivityLogEntry {
  return {
    id: String(row.id),
    event_type: String(row.event_type),
    item_id: row.item_id == null ? null : String(row.item_id),
    context_id: row.context_id == null ? null : String(row.context_id),
    device_id: String(row.device_id),
    summary: String(row.summary),
    metadata_json: String(row.metadata_json ?? '{}'),
    created_at: String(row.created_at),
  };
}

/**
 * Idempotently refreshes an item's entry in `items_fts`.
 * Removes soft-deleted items from FTS5 and keeps `tags_flat` synchronized.
 */
export async function refreshItemFts(tx: NexusSqlDriver, itemId: string): Promise<void> {
  await tx.run('DELETE FROM items_fts WHERE item_id = ?', [itemId]);
  await tx.run(
    `INSERT INTO items_fts (item_id, title, body_md, extracted_text, tags_flat)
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
     WHERE i.id = ? AND i.deleted_at IS NULL`,
    [itemId],
  );
}

export function mapItemAttachmentRow(row: SqlRow): ItemAttachment {
  return {
    id: String(row.id),
    item_id: String(row.item_id),
    local_path: row.local_path == null ? null : String(row.local_path),
    saf_uri: row.saf_uri == null ? null : String(row.saf_uri),
    byte_size: Number(row.byte_size ?? 0),
    sha256: row.sha256 == null ? null : String(row.sha256),
    ocr_status: String(row.ocr_status ?? 'none') as OcrStatus,
    synced_mask: Number(row.synced_mask ?? 0),
    saf_last_modified: row.saf_last_modified == null ? null : Number(row.saf_last_modified),
    watched_folder_id: row.watched_folder_id == null ? null : String(row.watched_folder_id),
    created_at: String(row.created_at),
  };
}

export function mapWatchedFolderRow(row: SqlRow): WatchedFolder {
  return {
    id: String(row.id),
    tree_uri: String(row.tree_uri),
    display_name: String(row.display_name),
    auto_context_id: row.auto_context_id == null ? null : String(row.auto_context_id),
    enabled: Boolean(Number(row.enabled)),
    file_count: Number(row.file_count ?? 0),
    last_scanned_at: row.last_scanned_at == null ? null : String(row.last_scanned_at),
    last_error: row.last_error == null ? null : String(row.last_error),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function mapAiMemoryRow(row: SqlRow): AiMemory {
  return {
    id: String(row.id),
    category: String(row.category ?? 'general'),
    content: String(row.content ?? ''),
    tier: String(row.tier ?? 'explicit') as MemoryTier,
    approval_status: String(row.approval_status ?? 'approved') as MemoryApprovalStatus,
    confidence: Number(row.confidence ?? 1.0),
    source_item_ids_json: String(row.source_item_ids_json ?? '[]'),
    pinned: Boolean(Number(row.pinned)),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
  };
}

export function mapAiAuditLogRow(row: SqlRow): AiAuditLogEntry {
  return {
    id: String(row.id),
    provider: String(row.provider) as AiProviderId,
    model_id: String(row.model_id),
    task_type: String(row.task_type) as AiTaskType,
    prompt_preview: String(row.prompt_preview ?? ''),
    sent_item_ids_json: String(row.sent_item_ids_json ?? '[]'),
    sent_char_count: Number(row.sent_char_count ?? 0),
    status: String(row.status) as AiAuditStatus,
    error_text: row.error_text == null ? null : String(row.error_text),
    latency_ms: Number(row.latency_ms ?? 0),
    created_at: String(row.created_at),
  };
}
