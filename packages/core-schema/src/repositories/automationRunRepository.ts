import type {
  AutomationRun,
  AutomationRunStatus,
  CreateAutomationRunInput,
  UpdateAutomationRunInput,
} from '../types';
import { ulid } from '../ulid';
import type { RepositoryContext } from './base';

function mapAutomationRunRow(row: Record<string, unknown>): AutomationRun {
  return {
    id: String(row.id),
    automation_id: String(row.automation_id),
    automation_name: String(row.automation_name ?? ''),
    trigger_event_type: String(row.trigger_event_type ?? 'manual.command'),
    status: String(row.status) as AutomationRunStatus,
    input_json: String(row.input_json ?? '{}'),
    output_json: String(row.output_json ?? '{}'),
    pending_step_index:
      row.pending_step_index != null ? Number(row.pending_step_index) : null,
    pending_actions_json: String(row.pending_actions_json ?? '[]'),
    undo_payload_json: String(row.undo_payload_json ?? '[]'),
    error_text: row.error_text != null ? String(row.error_text) : null,
    duration_ms: Number(row.duration_ms ?? 0),
    started_at: String(row.started_at),
    finished_at: row.finished_at != null ? String(row.finished_at) : null,
  };
}

export class AutomationRunRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async createRun(input: CreateAutomationRunInput): Promise<AutomationRun> {
    const id = input.id ?? ulid();
    const startedAt = input.started_at ?? new Date().toISOString();
    const status: AutomationRunStatus = input.status ?? 'running';
    const inputJson = input.input_json ?? '{}';
    const outputJson = input.output_json ?? '{}';
    const pendingStepIndex = input.pending_step_index ?? null;
    const pendingActionsJson = input.pending_actions_json ?? '[]';
    const undoPayloadJson = input.undo_payload_json ?? '[]';
    const errorText = input.error_text ?? null;
    const durationMs = Math.max(0, Math.round(input.duration_ms ?? 0));
    const finishedAt = input.finished_at ?? null;

    await this.ctx.driver.run(
      `INSERT INTO automation_runs (
        id, automation_id, automation_name, trigger_event_type, status,
        input_json, output_json, pending_step_index, pending_actions_json,
        undo_payload_json, error_text, duration_ms, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.automation_id,
        input.automation_name,
        input.trigger_event_type,
        status,
        inputJson,
        outputJson,
        pendingStepIndex,
        pendingActionsJson,
        undoPayloadJson,
        errorText,
        durationMs,
        startedAt,
        finishedAt,
      ],
    );

    return {
      id,
      automation_id: input.automation_id,
      automation_name: input.automation_name,
      trigger_event_type: input.trigger_event_type,
      status,
      input_json: inputJson,
      output_json: outputJson,
      pending_step_index: pendingStepIndex,
      pending_actions_json: pendingActionsJson,
      undo_payload_json: undoPayloadJson,
      error_text: errorText,
      duration_ms: durationMs,
      started_at: startedAt,
      finished_at: finishedAt,
    };
  }

  async updateRun(id: string, patch: UpdateAutomationRunInput): Promise<AutomationRun> {
    const existing = await this.getById(id);
    if (!existing) {
      throw new Error(`AutomationRun not found: ${id}`);
    }

    const updated: AutomationRun = {
      ...existing,
      status: patch.status ?? existing.status,
      output_json: patch.output_json ?? existing.output_json,
      pending_step_index:
        patch.pending_step_index !== undefined
          ? patch.pending_step_index
          : existing.pending_step_index,
      pending_actions_json: patch.pending_actions_json ?? existing.pending_actions_json,
      undo_payload_json: patch.undo_payload_json ?? existing.undo_payload_json,
      error_text: patch.error_text !== undefined ? patch.error_text : existing.error_text,
      duration_ms:
        patch.duration_ms !== undefined
          ? Math.max(0, Math.round(patch.duration_ms))
          : existing.duration_ms,
      finished_at: patch.finished_at !== undefined ? patch.finished_at : existing.finished_at,
    };

    await this.ctx.driver.run(
      `UPDATE automation_runs
       SET status = ?, output_json = ?, pending_step_index = ?,
           pending_actions_json = ?, undo_payload_json = ?,
           error_text = ?, duration_ms = ?, finished_at = ?
       WHERE id = ?`,
      [
        updated.status,
        updated.output_json,
        updated.pending_step_index,
        updated.pending_actions_json,
        updated.undo_payload_json,
        updated.error_text,
        updated.duration_ms,
        updated.finished_at,
        id,
      ],
    );

    return updated;
  }

  async getById(id: string): Promise<AutomationRun | null> {
    const row = await this.ctx.driver.getFirst(
      'SELECT * FROM automation_runs WHERE id = ?',
      [id],
    );
    return row ? mapAutomationRunRow(row) : null;
  }

  async listRecent(limit: number = 50): Promise<AutomationRun[]> {
    const safeLimit = Math.max(1, Math.min(250, limit));
    const rows = await this.ctx.driver.getAll(
      'SELECT * FROM automation_runs ORDER BY started_at DESC LIMIT ?',
      [safeLimit],
    );
    return rows.map(mapAutomationRunRow);
  }

  async listPendingApprovals(): Promise<AutomationRun[]> {
    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM automation_runs
       WHERE status = 'awaiting_approval'
       ORDER BY started_at DESC`,
    );
    return rows.map(mapAutomationRunRow);
  }

  async listByAutomationId(automationId: string, limit: number = 30): Promise<AutomationRun[]> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM automation_runs
       WHERE automation_id = ?
       ORDER BY started_at DESC
       LIMIT ?`,
      [automationId, safeLimit],
    );
    return rows.map(mapAutomationRunRow);
  }
}
