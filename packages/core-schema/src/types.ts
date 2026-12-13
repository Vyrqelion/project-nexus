/**
 * Domain TypeScript contracts for PROJECT NEXUS (Phase 1–4 schema).
 */

export const ITEM_TYPES = [
  'note',
  'file',
  'bookmark',
  'snippet',
  'task',
  'notification',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_STATUSES = ['inbox', 'active', 'archived'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const OCR_STATUSES = ['none', 'pending', 'processing', 'done', 'failed'] as const;
export type OcrStatus = (typeof OCR_STATUSES)[number];

export const CONTEXT_STATUSES = ['active', 'paused', 'archived'] as const;
export type ContextStatus = (typeof CONTEXT_STATUSES)[number];

export const TAG_ORIGINS = ['user', 'ai', 'rule'] as const;
export type TagOrigin = (typeof TAG_ORIGINS)[number];

export const EDGE_RELATION_TYPES = [
  'in_context',
  'backlink',
  'references',
  'derived_from',
  'duplicate_of',
] as const;
export type EdgeRelationType = (typeof EDGE_RELATION_TYPES)[number];

export const JOURNAL_OPS = ['upsert', 'delete'] as const;
export type JournalOp = (typeof JOURNAL_OPS)[number];

export const AUTOMATION_RUN_STATUSES = [
  'queued',
  'running',
  'awaiting_approval',
  'succeeded',
  'failed',
  'skipped',
  'rejected',
  'undone',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

export const DEVICE_PLATFORMS = ['android', 'windows', 'macos', 'linux', 'ios'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export const MEMORY_TIERS = ['explicit', 'derived'] as const;
export type MemoryTier = (typeof MEMORY_TIERS)[number];

export const MEMORY_APPROVAL_STATUSES = ['approved', 'pending', 'rejected'] as const;
export type MemoryApprovalStatus = (typeof MEMORY_APPROVAL_STATUSES)[number];

export const AI_PROVIDER_IDS = ['offline', 'gemini', 'openai_compatible'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_TASK_TYPES = [
  'ask',
  'summarize_item',
  'summarize_context',
  'extract_tasks',
  'suggest_tags',
] as const;
export type AiTaskType = (typeof AI_TASK_TYPES)[number];

export const AI_AUDIT_STATUSES = ['success', 'error', 'blocked_offline'] as const;
export type AiAuditStatus = (typeof AI_AUDIT_STATUSES)[number];

export interface Item {
  id: string;
  type: ItemType;
  title: string;
  body_md: string;
  extracted_text: string;
  source_uri: string | null;
  source_app: string | null;
  mime_type: string | null;
  content_hash: string | null;
  status: ItemStatus;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/** Lightweight list-row projection that omits multi-KB body_md and extracted_text blobs. */
export interface ItemSummary {
  id: string;
  type: ItemType;
  title: string;
  preview_text: string;
  source_uri: string | null;
  source_app: string | null;
  mime_type: string | null;
  content_hash: string | null;
  status: ItemStatus;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ItemAttachment {
  id: string;
  item_id: string;
  local_path: string | null;
  saf_uri: string | null;
  byte_size: number;
  sha256: string | null;
  ocr_status: OcrStatus;
  synced_mask: number;
  saf_last_modified: number | null;
  watched_folder_id: string | null;
  created_at: string;
}

export interface UpsertItemAttachmentInput {
  id?: string;
  item_id: string;
  local_path?: string | null;
  saf_uri?: string | null;
  byte_size?: number;
  sha256?: string | null;
  ocr_status?: OcrStatus;
  synced_mask?: number;
  saf_last_modified?: number | null;
  watched_folder_id?: string | null;
}

export interface WatchedFolder {
  id: string;
  tree_uri: string;
  display_name: string;
  auto_context_id: string | null;
  enabled: boolean;
  file_count: number;
  last_scanned_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateWatchedFolderInput {
  id?: string;
  tree_uri: string;
  display_name: string;
  auto_context_id?: string | null;
  enabled?: boolean;
}

export interface UpdateWatchedFolderScanStatsInput {
  file_count: number;
  last_scanned_at?: string | null;
  last_error?: string | null;
}

export interface Context {
  id: string;
  name: string;
  slug: string;
  description: string;
  color_token: string;
  icon: string | null;
  status: ContextStatus;
  last_opened_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Tag {
  id: string;
  name: string;
  created_at: string;
}

export interface ItemTag {
  item_id: string;
  tag_id: string;
  origin: TagOrigin;
  created_at: string;
}

export interface Edge {
  id: string;
  from_id: string;
  to_id: string;
  relation_type: EdgeRelationType;
  weight: number;
  created_by: string;
  created_at: string;
  deleted_at: string | null;
}

export interface ItemEmbedding {
  id: string;
  item_id: string;
  chunk_index: number;
  chunk_text: string;
  model_id: string;
  vector_blob: Uint8Array;
  updated_at: string;
}

export interface ChangeJournalEntry {
  seq: number;
  hlc: string;
  device_id: string;
  entity_table: string;
  entity_id: string;
  op: JournalOp;
  payload_json: string;
  synced_to_peers_json: string;
  created_at: string;
}

export interface ActivityLogEntry {
  id: string;
  event_type: string;
  item_id: string | null;
  context_id: string | null;
  device_id: string;
  summary: string;
  metadata_json: string;
  created_at: string;
}

export interface AiMemory {
  id: string;
  category: string;
  content: string;
  tier: MemoryTier;
  approval_status: MemoryApprovalStatus;
  confidence: number;
  source_item_ids_json: string;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateMemoryInput {
  id?: string;
  category?: string;
  content: string;
  tier?: MemoryTier;
  approvalStatus?: MemoryApprovalStatus;
  confidence?: number;
  sourceItemIds?: string[];
  pinned?: boolean;
}

export interface ListMemoriesFilter {
  tier?: MemoryTier;
  approvalStatus?: MemoryApprovalStatus;
  includeDeleted?: boolean;
  limit?: number;
}

export interface AiAuditLogEntry {
  id: string;
  provider: AiProviderId;
  model_id: string;
  task_type: AiTaskType;
  prompt_preview: string;
  sent_item_ids_json: string;
  sent_char_count: number;
  status: AiAuditStatus;
  error_text: string | null;
  latency_ms: number;
  created_at: string;
}

export interface RecordAiAuditInput {
  id?: string;
  provider: AiProviderId;
  model_id: string;
  task_type: AiTaskType;
  prompt_preview: string;
  sent_item_ids: string[];
  sent_char_count: number;
  status: AiAuditStatus;
  error_text?: string | null;
  latency_ms: number;
}

export interface Automation {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger_type: string;
  trigger_json: string;
  conditions_json: string;
  actions_json: string;
  requires_approval: boolean;
  last_run_at: string | null;
  next_run_at: string | null;
  run_count: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CreateAutomationInput {
  id?: string;
  name: string;
  description?: string;
  enabled?: boolean;
  trigger_type: string;
  trigger_json: string;
  conditions_json: string;
  actions_json: string;
  requires_approval?: boolean;
  next_run_at?: string | null;
}

export interface UpdateAutomationInput {
  name?: string;
  description?: string;
  enabled?: boolean;
  trigger_type?: string;
  trigger_json?: string;
  conditions_json?: string;
  actions_json?: string;
  requires_approval?: boolean;
  next_run_at?: string | null;
}

export interface ListAutomationsFilter {
  enabledOnly?: boolean;
  triggerType?: string;
  includeDeleted?: boolean;
  limit?: number;
}

export interface AutomationRun {
  id: string;
  automation_id: string;
  automation_name: string;
  trigger_event_type: string;
  status: AutomationRunStatus;
  input_json: string;
  output_json: string;
  pending_step_index: number | null;
  pending_actions_json: string;
  undo_payload_json: string;
  error_text: string | null;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
}

export interface CreateAutomationRunInput {
  id?: string;
  automation_id: string;
  automation_name: string;
  trigger_event_type: string;
  status?: AutomationRunStatus;
  input_json?: string;
  output_json?: string;
  pending_step_index?: number | null;
  pending_actions_json?: string;
  undo_payload_json?: string;
  error_text?: string | null;
  duration_ms?: number;
  started_at?: string;
  finished_at?: string | null;
}

export interface UpdateAutomationRunInput {
  status?: AutomationRunStatus;
  output_json?: string;
  pending_step_index?: number | null;
  pending_actions_json?: string;
  undo_payload_json?: string;
  error_text?: string | null;
  duration_ms?: number;
  finished_at?: string | null;
}

export interface Device {
  id: string;
  name: string;
  platform: DevicePlatform;
  public_key: string | null;
  last_seen_at: string | null;
  last_synced_hlc: string | null;
  trusted: boolean;
  created_at: string;
  updated_at: string;
}

export interface MigrationRecord {
  version: number;
  name: string;
  applied_at: string;
}

export interface CreateItemInput {
  id?: string;
  type: ItemType;
  title: string;
  body_md?: string;
  extracted_text?: string;
  source_uri?: string | null;
  source_app?: string | null;
  mime_type?: string | null;
  content_hash?: string | null;
  status?: ItemStatus;
  pinned?: boolean;
  tags?: string[];
  tagOrigin?: TagOrigin;
}

export interface UpdateItemInput {
  title?: string;
  body_md?: string;
  extracted_text?: string;
  source_uri?: string | null;
  source_app?: string | null;
  mime_type?: string | null;
  content_hash?: string | null;
  status?: ItemStatus;
  pinned?: boolean;
}

export interface ListItemsFilter {
  type?: ItemType;
  status?: ItemStatus;
  contextId?: string;
  tag?: string;
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
}

export interface CreateContextInput {
  id?: string;
  name: string;
  slug: string;
  description?: string;
  color_token?: string;
  icon?: string | null;
  status?: ContextStatus;
}

export interface UpdateContextInput {
  name?: string;
  slug?: string;
  description?: string;
  color_token?: string;
  icon?: string | null;
  status?: ContextStatus;
}

export interface LinkEdgeInput {
  id?: string;
  from_id: string;
  to_id: string;
  relation_type: EdgeRelationType;
  weight?: number;
  created_by?: string;
}

export interface SearchFilters {
  type?: ItemType;
  status?: ItemStatus;
  contextId?: string;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface SearchResult {
  item: Item;
  rank: number;
  snippet: string;
  tags: string[];
}

export type SyncDirection = 'bidirectional' | 'push' | 'pull';
export type SyncRunStatus = 'running' | 'success' | 'error';

export interface SyncPeerDevice {
  id: string;
  name: string;
  platform: DevicePlatform;
  ed25519_pub_b64: string | null;
  x25519_pub_b64: string | null;
  last_seen_ip: string | null;
  last_seen_port: number | null;
  last_sent_hlc: string | null;
  last_received_hlc: string | null;
  last_sync_at: string | null;
  is_primary: boolean;
  trusted: boolean;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpsertSyncPeerInput {
  id: string;
  name: string;
  platform: DevicePlatform;
  ed25519_pub_b64: string;
  x25519_pub_b64: string;
  last_seen_ip?: string | null;
  last_seen_port?: number | null;
  is_primary?: boolean;
}

export interface UpdatePeerSyncCursorsInput {
  last_sent_hlc?: string | null;
  last_received_hlc?: string | null;
  last_seen_ip?: string | null;
  last_seen_port?: number | null;
  last_sync_at?: string | null;
}

export interface SyncRunEntry {
  id: string;
  peer_device_id: string;
  direction: SyncDirection;
  pushed_count: number;
  pulled_count: number;
  conflicts_count: number;
  attachments_transferred: number;
  status: SyncRunStatus;
  error_text: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface StartSyncRunInput {
  id?: string;
  peer_device_id: string;
  direction?: SyncDirection;
}

export interface FinishSyncRunInput {
  pushed_count?: number;
  pulled_count?: number;
  conflicts_count?: number;
  attachments_transferred?: number;
  status: 'success' | 'error';
  error_text?: string | null;
}
