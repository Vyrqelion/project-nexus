import type { AiAuditLogEntry, RecordAiAuditInput } from '../types';
import { ulid } from '../ulid';
import { mapAiAuditLogRow, type RepositoryContext } from './base';

export class AiAuditRepository {
  constructor(private readonly ctx: RepositoryContext) {}

  async record(input: RecordAiAuditInput): Promise<AiAuditLogEntry> {
    const id = input.id ?? ulid();
    const now = new Date().toISOString();
    const promptPreview = input.prompt_preview.trim().slice(0, 240);
    const sentItemIdsJson = JSON.stringify(Array.from(new Set(input.sent_item_ids)));
    const sentCharCount = Math.max(0, Math.round(input.sent_char_count));
    const latencyMs = Math.max(0, Math.round(input.latency_ms));
    const errorText = input.error_text ? input.error_text.slice(0, 500) : null;

    await this.ctx.driver.run(
      `INSERT INTO ai_audit_log (
        id, provider, model_id, task_type, prompt_preview,
        sent_item_ids_json, sent_char_count, status, error_text, latency_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.provider,
        input.model_id,
        input.task_type,
        promptPreview,
        sentItemIdsJson,
        sentCharCount,
        input.status,
        errorText,
        latencyMs,
        now,
      ],
    );

    return {
      id,
      provider: input.provider,
      model_id: input.model_id,
      task_type: input.task_type,
      prompt_preview: promptPreview,
      sent_item_ids_json: sentItemIdsJson,
      sent_char_count: sentCharCount,
      status: input.status,
      error_text: errorText,
      latency_ms: latencyMs,
      created_at: now,
    };
  }

  async listRecent(limit: number = 30): Promise<AiAuditLogEntry[]> {
    const rows = await this.ctx.driver.getAll(
      'SELECT * FROM ai_audit_log ORDER BY created_at DESC, id DESC LIMIT ?',
      [limit],
    );
    return rows.map(mapAiAuditLogRow);
  }

  async clearAll(): Promise<void> {
    await this.ctx.driver.run('DELETE FROM ai_audit_log');
  }
}
