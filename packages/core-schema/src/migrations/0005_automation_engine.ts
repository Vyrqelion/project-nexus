import type { Migration } from './0001_initial';

/**
 * Migration 0005 — Phase 4A Event-Driven Automation Engine.
 * - Extends `automations` with `trigger_json`, `requires_approval`, `next_run_at`, `run_count`
 *   and a composite index on `(enabled, trigger_type, deleted_at)`.
 * - Rebuilds `automation_runs` cleanly to expand the status CHECK constraint
 *   (`awaiting_approval`, `rejected`, `undone`) and add approval-queue, undo-payload,
 *   and execution-telemetry columns.
 */
export const migration0005AutomationEngine: Migration = {
  version: 5,
  name: '0005_automation_engine',
  sql: `
-- 1. Extend automations table with Phase 4A fields
ALTER TABLE automations ADD COLUMN trigger_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE automations ADD COLUMN requires_approval INTEGER NOT NULL DEFAULT 0 CHECK (requires_approval IN (0, 1));
ALTER TABLE automations ADD COLUMN next_run_at TEXT;
ALTER TABLE automations ADD COLUMN run_count INTEGER NOT NULL DEFAULT 0;

UPDATE automations
SET trigger_json = trigger_config_json
WHERE trigger_json = '{}' AND trigger_config_json IS NOT NULL AND trigger_config_json != '{}';

CREATE INDEX IF NOT EXISTS idx_automations_enabled_trigger
  ON automations(enabled, trigger_type, deleted_at);

-- 2. Rebuild automation_runs with expanded status CHECK & Phase 4A columns
CREATE TABLE IF NOT EXISTS automation_runs_v5 (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  automation_name TEXT NOT NULL DEFAULT '',
  trigger_event_type TEXT NOT NULL DEFAULT 'manual.command',
  status TEXT NOT NULL CHECK (
    status IN (
      'queued',
      'running',
      'awaiting_approval',
      'succeeded',
      'failed',
      'skipped',
      'rejected',
      'undone'
    )
  ),
  input_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT NOT NULL DEFAULT '{}',
  pending_step_index INTEGER,
  pending_actions_json TEXT NOT NULL DEFAULT '[]',
  undo_payload_json TEXT NOT NULL DEFAULT '[]',
  error_text TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

INSERT INTO automation_runs_v5 (
  id,
  automation_id,
  automation_name,
  trigger_event_type,
  status,
  input_json,
  output_json,
  pending_step_index,
  pending_actions_json,
  undo_payload_json,
  error_text,
  duration_ms,
  started_at,
  finished_at
)
SELECT
  r.id,
  r.automation_id,
  COALESCE(a.name, ''),
  COALESCE(a.trigger_type, 'manual.command'),
  r.status,
  '{}',
  COALESCE(r.result_json, '{}'),
  NULL,
  '[]',
  '[]',
  r.error_message,
  0,
  r.started_at,
  r.finished_at
FROM automation_runs r
LEFT JOIN automations a ON a.id = r.automation_id;

DROP TABLE automation_runs;
ALTER TABLE automation_runs_v5 RENAME TO automation_runs;

CREATE INDEX IF NOT EXISTS idx_automation_runs_status_started
  ON automation_runs(status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_automation_runs_automation_started
  ON automation_runs(automation_id, started_at DESC);
`,
};
