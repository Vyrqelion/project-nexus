import type { SqlValue } from '../driver';
import type {
  Automation,
  CreateAutomationInput,
  ListAutomationsFilter,
  UpdateAutomationInput,
} from '../types';
import { ulid } from '../ulid';
import type { ActivityRepository } from './activityRepository';
import type { RepositoryContext } from './base';
import type { ChangeJournalRepository } from './changeJournalRepository';

function mapAutomationRow(row: Record<string, unknown>): Automation {
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    description: String(row.description ?? ''),
    enabled: Number(row.enabled ?? 0) === 1,
    trigger_type: String(row.trigger_type ?? ''),
    trigger_json: String(row.trigger_json ?? row.trigger_config_json ?? '{}'),
    conditions_json: String(row.conditions_json ?? '{"match":"all","rules":[]}'),
    actions_json: String(row.actions_json ?? '[]'),
    requires_approval: Number(row.requires_approval ?? 0) === 1,
    last_run_at: row.last_run_at != null ? String(row.last_run_at) : null,
    next_run_at: row.next_run_at != null ? String(row.next_run_at) : null,
    run_count: Number(row.run_count ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    deleted_at: row.deleted_at != null ? String(row.deleted_at) : null,
  };
}

export class AutomationRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly journal: ChangeJournalRepository,
    private readonly activity: ActivityRepository,
  ) {}

  async create(input: CreateAutomationInput): Promise<Automation> {
    const name = input.name.trim();
    if (!name) {
      throw new Error('Automation name cannot be empty');
    }

    const id = input.id ?? ulid();
    const now = new Date().toISOString();
    const description = (input.description ?? '').trim();
    const enabled = input.enabled ?? true;
    const requiresApproval = input.requires_approval ?? false;
    const nextRunAt = input.next_run_at ?? null;

    return this.ctx.driver.withTransaction(async (tx) => {
      await tx.run(
        `INSERT INTO automations (
          id, name, description, enabled, trigger_type, trigger_config_json, trigger_json,
          conditions_json, actions_json, requires_approval, last_run_at, next_run_at,
          run_count, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, NULL)`,
        [
          id,
          name,
          description,
          enabled ? 1 : 0,
          input.trigger_type,
          input.trigger_json,
          input.trigger_json,
          input.conditions_json,
          input.actions_json,
          requiresApproval ? 1 : 0,
          nextRunAt,
          now,
          now,
        ],
      );

      const created: Automation = {
        id,
        name,
        description,
        enabled,
        trigger_type: input.trigger_type,
        trigger_json: input.trigger_json,
        conditions_json: input.conditions_json,
        actions_json: input.actions_json,
        requires_approval: requiresApproval,
        last_run_at: null,
        next_run_at: nextRunAt,
        run_count: 0,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };

      await this.journal.append(
        {
          entity_table: 'automations',
          entity_id: id,
          op: 'upsert',
          payload: created,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'automation.created',
          summary: `Created automation rule: ${name}`,
          metadata: { automation_id: id, trigger_type: input.trigger_type },
        },
        tx,
      );

      return created;
    });
  }

  async getById(id: string, includeDeleted: boolean = false): Promise<Automation | null> {
    const row = await this.ctx.driver.getFirst(
      includeDeleted
        ? 'SELECT * FROM automations WHERE id = ?'
        : 'SELECT * FROM automations WHERE id = ? AND deleted_at IS NULL',
      [id],
    );
    return row ? mapAutomationRow(row) : null;
  }

  async list(filter: ListAutomationsFilter = {}): Promise<Automation[]> {
    const clauses: string[] = [];
    const params: SqlValue[] = [];

    if (!filter.includeDeleted) {
      clauses.push('deleted_at IS NULL');
    }
    if (filter.enabledOnly) {
      clauses.push('enabled = 1');
    }
    if (filter.triggerType) {
      clauses.push('trigger_type = ?');
      params.push(filter.triggerType);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, filter.limit ?? 200));
    params.push(limit);

    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM automations ${where} ORDER BY enabled DESC, updated_at DESC LIMIT ?`,
      params,
    );
    return rows.map(mapAutomationRow);
  }

  async listDueScheduled(nowIso: string = new Date().toISOString()): Promise<Automation[]> {
    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM automations
       WHERE deleted_at IS NULL
         AND enabled = 1
         AND trigger_type = 'schedule.tick'
         AND (next_run_at IS NULL OR next_run_at <= ?)
       ORDER BY COALESCE(next_run_at, created_at) ASC`,
      [nowIso],
    );
    return rows.map(mapAutomationRow);
  }

  async update(id: string, patch: UpdateAutomationInput): Promise<Automation> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existingRow = await tx.getFirst(
        'SELECT * FROM automations WHERE id = ? AND deleted_at IS NULL',
        [id],
      );
      if (!existingRow) {
        throw new Error(`Automation not found: ${id}`);
      }
      const existing = mapAutomationRow(existingRow);
      const now = new Date().toISOString();

      const updated: Automation = {
        ...existing,
        name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
        description:
          patch.description !== undefined ? patch.description.trim() : existing.description,
        enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
        trigger_type: patch.trigger_type ?? existing.trigger_type,
        trigger_json: patch.trigger_json ?? existing.trigger_json,
        conditions_json: patch.conditions_json ?? existing.conditions_json,
        actions_json: patch.actions_json ?? existing.actions_json,
        requires_approval:
          patch.requires_approval !== undefined
            ? patch.requires_approval
            : existing.requires_approval,
        next_run_at: patch.next_run_at !== undefined ? patch.next_run_at : existing.next_run_at,
        updated_at: now,
      };

      await tx.run(
        `UPDATE automations
         SET name = ?, description = ?, enabled = ?, trigger_type = ?,
             trigger_config_json = ?, trigger_json = ?, conditions_json = ?,
             actions_json = ?, requires_approval = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`,
        [
          updated.name,
          updated.description,
          updated.enabled ? 1 : 0,
          updated.trigger_type,
          updated.trigger_json,
          updated.trigger_json,
          updated.conditions_json,
          updated.actions_json,
          updated.requires_approval ? 1 : 0,
          updated.next_run_at,
          now,
          id,
        ],
      );

      await this.journal.append(
        {
          entity_table: 'automations',
          entity_id: id,
          op: 'upsert',
          payload: updated,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'automation.updated',
          summary: `Updated automation rule: ${updated.name}`,
          metadata: { automation_id: id, enabled: updated.enabled },
        },
        tx,
      );

      return updated;
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<Automation> {
    return this.update(id, { enabled });
  }

  async recordRunMetadata(
    id: string,
    lastRunAt: string,
    nextRunAt?: string | null,
  ): Promise<void> {
    await this.ctx.driver.withTransaction(async (tx) => {
      if (nextRunAt !== undefined) {
        await tx.run(
          `UPDATE automations
           SET last_run_at = ?, next_run_at = ?, run_count = run_count + 1
           WHERE id = ?`,
          [lastRunAt, nextRunAt, id],
        );
      } else {
        await tx.run(
          `UPDATE automations
           SET last_run_at = ?, run_count = run_count + 1
           WHERE id = ?`,
          [lastRunAt, id],
        );
      }
    });
  }

  async softDelete(id: string): Promise<void> {
    await this.ctx.driver.withTransaction(async (tx) => {
      const existingRow = await tx.getFirst(
        'SELECT * FROM automations WHERE id = ? AND deleted_at IS NULL',
        [id],
      );
      if (!existingRow) return;
      const existing = mapAutomationRow(existingRow);
      const now = new Date().toISOString();

      await tx.run(
        'UPDATE automations SET deleted_at = ?, updated_at = ?, enabled = 0 WHERE id = ?',
        [now, now, id],
      );

      const deleted: Automation = {
        ...existing,
        enabled: false,
        updated_at: now,
        deleted_at: now,
      };

      await this.journal.append(
        {
          entity_table: 'automations',
          entity_id: id,
          op: 'delete',
          payload: deleted,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'automation.deleted',
          summary: `Deleted automation rule: ${existing.name}`,
          metadata: { automation_id: id },
        },
        tx,
      );
    });
  }
}
