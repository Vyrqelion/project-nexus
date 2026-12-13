import type { Migration } from './0001_initial';

/**
 * Migration 0003: Grounded AI Audit Log & Structured Personal Memory Tiers.
 *
 * Extends `ai_memories` with `tier` (`explicit | derived`) and `approval_status`
 * (`approved | pending | rejected`), and creates `ai_audit_log` to record every
 * local or outbound AI request transparently.
 */
export const migration0003AiAuditAndMemory: Migration = {
  version: 3,
  name: '0003_ai_audit_and_memory',
  sql: `
ALTER TABLE ai_memories ADD COLUMN tier TEXT NOT NULL DEFAULT 'explicit' CHECK (tier IN ('explicit', 'derived'));
ALTER TABLE ai_memories ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('approved', 'pending', 'rejected'));

CREATE INDEX IF NOT EXISTS idx_ai_memories_tier_status
  ON ai_memories(tier, approval_status, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS ai_audit_log (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('offline', 'gemini', 'openai_compatible')),
  model_id TEXT NOT NULL,
  task_type TEXT NOT NULL CHECK (task_type IN ('ask', 'summarize_item', 'summarize_context', 'extract_tasks', 'suggest_tags')),
  prompt_preview TEXT NOT NULL,
  sent_item_ids_json TEXT NOT NULL DEFAULT '[]',
  sent_char_count INTEGER NOT NULL DEFAULT 0 CHECK (sent_char_count >= 0),
  status TEXT NOT NULL CHECK (status IN ('success', 'error', 'blocked_offline')),
  error_text TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_audit_log_created_at
  ON ai_audit_log(created_at DESC);
`,
};
