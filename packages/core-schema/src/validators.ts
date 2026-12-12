import { z } from 'zod';
import {
  AUTOMATION_RUN_STATUSES,
  CONTEXT_STATUSES,
  DEVICE_PLATFORMS,
  EDGE_RELATION_TYPES,
  ITEM_STATUSES,
  ITEM_TYPES,
  JOURNAL_OPS,
  OCR_STATUSES,
  TAG_ORIGINS,
} from './types';

export const isoTimestampSchema = z.string().min(1);
export const idSchema = z.string().min(1).max(128);

export const itemTypeSchema = z.enum(ITEM_TYPES);
export const itemStatusSchema = z.enum(ITEM_STATUSES);
export const ocrStatusSchema = z.enum(OCR_STATUSES);
export const contextStatusSchema = z.enum(CONTEXT_STATUSES);
export const tagOriginSchema = z.enum(TAG_ORIGINS);
export const edgeRelationTypeSchema = z.enum(EDGE_RELATION_TYPES);
export const journalOpSchema = z.enum(JOURNAL_OPS);
export const automationRunStatusSchema = z.enum(AUTOMATION_RUN_STATUSES);
export const devicePlatformSchema = z.enum(DEVICE_PLATFORMS);

export const itemSchema = z.object({
  id: idSchema,
  type: itemTypeSchema,
  title: z.string(),
  body_md: z.string(),
  extracted_text: z.string(),
  source_uri: z.string().nullable(),
  source_app: z.string().nullable(),
  mime_type: z.string().nullable(),
  content_hash: z.string().nullable(),
  status: itemStatusSchema,
  pinned: z.boolean(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
  deleted_at: isoTimestampSchema.nullable(),
});

export const createItemInputSchema = z.object({
  id: idSchema.optional(),
  type: itemTypeSchema,
  title: z.string().min(1),
  body_md: z.string().optional().default(''),
  extracted_text: z.string().optional().default(''),
  source_uri: z.string().nullable().optional().default(null),
  source_app: z.string().nullable().optional().default(null),
  mime_type: z.string().nullable().optional().default(null),
  content_hash: z.string().nullable().optional().default(null),
  status: itemStatusSchema.optional().default('inbox'),
  pinned: z.boolean().optional().default(false),
  tags: z.array(z.string().min(1)).optional(),
  tagOrigin: tagOriginSchema.optional().default('user'),
});

export const updateItemInputSchema = z.object({
  title: z.string().min(1).optional(),
  body_md: z.string().optional(),
  extracted_text: z.string().optional(),
  source_uri: z.string().nullable().optional(),
  source_app: z.string().nullable().optional(),
  mime_type: z.string().nullable().optional(),
  content_hash: z.string().nullable().optional(),
  status: itemStatusSchema.optional(),
  pinned: z.boolean().optional(),
});

export const itemAttachmentSchema = z.object({
  id: idSchema,
  item_id: idSchema,
  local_path: z.string().nullable(),
  saf_uri: z.string().nullable(),
  byte_size: z.number().int().nonnegative(),
  sha256: z.string().nullable(),
  ocr_status: ocrStatusSchema,
  synced_mask: z.number().int().nonnegative(),
  saf_last_modified: z.number().int().nullable().optional().default(null),
  watched_folder_id: idSchema.nullable().optional().default(null),
  created_at: isoTimestampSchema,
});

export const watchedFolderSchema = z.object({
  id: idSchema,
  tree_uri: z.string().min(1),
  display_name: z.string().min(1),
  auto_context_id: idSchema.nullable(),
  enabled: z.boolean(),
  file_count: z.number().int().nonnegative(),
  last_scanned_at: isoTimestampSchema.nullable(),
  last_error: z.string().nullable(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
});

export const createWatchedFolderInputSchema = z.object({
  id: idSchema.optional(),
  tree_uri: z.string().min(1),
  display_name: z.string().min(1),
  auto_context_id: idSchema.nullable().optional().default(null),
  enabled: z.boolean().optional().default(true),
});

export const contextSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  description: z.string(),
  color_token: z.string(),
  icon: z.string().nullable(),
  status: contextStatusSchema,
  last_opened_at: isoTimestampSchema.nullable(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
  deleted_at: isoTimestampSchema.nullable(),
});

export const createContextInputSchema = z.object({
  id: idSchema.optional(),
  name: z.string().min(1),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  description: z.string().optional().default(''),
  color_token: z.string().optional().default('#6366F1'),
  icon: z.string().nullable().optional().default(null),
  status: contextStatusSchema.optional().default('active'),
});

export const updateContextInputSchema = z.object({
  name: z.string().min(1).optional(),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case')
    .optional(),
  description: z.string().optional(),
  color_token: z.string().optional(),
  icon: z.string().nullable().optional(),
  status: contextStatusSchema.optional(),
});

export const tagSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  created_at: isoTimestampSchema,
});

export const itemTagSchema = z.object({
  item_id: idSchema,
  tag_id: idSchema,
  origin: tagOriginSchema,
  created_at: isoTimestampSchema,
});

export const edgeSchema = z.object({
  id: idSchema,
  from_id: idSchema,
  to_id: idSchema,
  relation_type: edgeRelationTypeSchema,
  weight: z.number(),
  created_by: z.string().min(1),
  created_at: isoTimestampSchema,
  deleted_at: isoTimestampSchema.nullable(),
});

export const linkEdgeInputSchema = z.object({
  id: idSchema.optional(),
  from_id: idSchema,
  to_id: idSchema,
  relation_type: edgeRelationTypeSchema,
  weight: z.number().optional().default(1.0),
  created_by: z.string().min(1).optional().default('user'),
});

export const changeJournalEntrySchema = z.object({
  seq: z.number().int().positive(),
  hlc: z.string().min(1),
  device_id: z.string().min(1),
  entity_table: z.string().min(1),
  entity_id: idSchema,
  op: journalOpSchema,
  payload_json: z.string(),
  synced_to_peers_json: z.string(),
  created_at: isoTimestampSchema,
});

export const activityLogEntrySchema = z.object({
  id: idSchema,
  event_type: z.string().min(1),
  item_id: idSchema.nullable(),
  context_id: idSchema.nullable(),
  device_id: z.string().min(1),
  summary: z.string(),
  metadata_json: z.string(),
  created_at: isoTimestampSchema,
});

export const aiMemorySchema = z.object({
  id: idSchema,
  category: z.string().min(1),
  content: z.string().min(1),
  confidence: z.number().min(0).max(1),
  source_item_ids_json: z.string(),
  pinned: z.boolean(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
  deleted_at: isoTimestampSchema.nullable(),
});

export const automationSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  description: z.string(),
  enabled: z.boolean(),
  trigger_type: z.string().min(1),
  trigger_config_json: z.string(),
  conditions_json: z.string(),
  actions_json: z.string(),
  last_run_at: isoTimestampSchema.nullable(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
  deleted_at: isoTimestampSchema.nullable(),
});

export const automationRunSchema = z.object({
  id: idSchema,
  automation_id: idSchema,
  status: automationRunStatusSchema,
  trigger_event_id: idSchema.nullable(),
  started_at: isoTimestampSchema,
  finished_at: isoTimestampSchema.nullable(),
  result_json: z.string(),
  error_message: z.string().nullable(),
});

export const deviceSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  platform: devicePlatformSchema,
  public_key: z.string().nullable(),
  last_seen_at: isoTimestampSchema.nullable(),
  last_synced_hlc: z.string().nullable(),
  trusted: z.boolean(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
});
