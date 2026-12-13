import type { NexusSqlDriver, SqlValue } from '../driver';
import type {
  Context,
  ContextStatus,
  CreateContextInput,
  Item,
  ItemSummary,
  UpdateContextInput,
} from '../types';
import { ulid } from '../ulid';
import { createContextInputSchema, updateContextInputSchema } from '../validators';
import type { ActivityRepository } from './activityRepository';
import { ITEM_SUMMARY_SELECT_COLS, mapContextRow, mapItemRow, mapItemSummaryRow, type RepositoryContext } from './base';
import type { ChangeJournalRepository } from './changeJournalRepository';

export interface ListContextsFilter {
  status?: ContextStatus;
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
}

export class ContextRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly journal: ChangeJournalRepository,
    private readonly activity: ActivityRepository,
  ) {}

  async create(rawInput: CreateContextInput): Promise<Context> {
    const input = createContextInputSchema.parse(rawInput);
    const id = input.id ?? ulid();
    const now = new Date().toISOString();

    return this.ctx.driver.withTransaction(async (tx) => {
      await tx.run(
        `INSERT INTO contexts (
          id, name, slug, description, color_token, icon,
          status, last_opened_at, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)`,
        [
          id,
          input.name,
          input.slug,
          input.description,
          input.color_token,
          input.icon,
          input.status,
          now,
          now,
        ],
      );

      const created = await this.getByIdInTx(tx, id, true);
      if (!created) {
        throw new Error(`Failed to read back created context: ${id}`);
      }

      await this.journal.append(
        {
          entity_table: 'contexts',
          entity_id: id,
          op: 'upsert',
          payload: created,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'context.created',
          context_id: id,
          summary: `Created context: ${created.name}`,
          metadata: { slug: created.slug },
        },
        tx,
      );

      return created;
    });
  }

  async getById(id: string, includeDeleted: boolean = false): Promise<Context | null> {
    return this.getByIdInTx(this.ctx.driver, id, includeDeleted);
  }

  private async getByIdInTx(
    tx: NexusSqlDriver,
    id: string,
    includeDeleted: boolean,
  ): Promise<Context | null> {
    const sql = includeDeleted
      ? 'SELECT * FROM contexts WHERE id = ?'
      : 'SELECT * FROM contexts WHERE id = ? AND deleted_at IS NULL';
    const row = await tx.getFirst(sql, [id]);
    return row ? mapContextRow(row) : null;
  }

  async getBySlug(slug: string, includeDeleted: boolean = false): Promise<Context | null> {
    const sql = includeDeleted
      ? 'SELECT * FROM contexts WHERE slug = ?'
      : 'SELECT * FROM contexts WHERE slug = ? AND deleted_at IS NULL';
    const row = await this.ctx.driver.getFirst(sql, [slug]);
    return row ? mapContextRow(row) : null;
  }

  async list(filter: ListContextsFilter = {}): Promise<Context[]> {
    const conditions: string[] = [];
    const params: SqlValue[] = [];

    if (!filter.includeDeleted) {
      conditions.push('deleted_at IS NULL');
    }
    if (filter.status) {
      conditions.push('status = ?');
      params.push(filter.status);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;

    params.push(limit, offset);
    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM contexts ${whereSql} ORDER BY COALESCE(last_opened_at, updated_at) DESC LIMIT ? OFFSET ?`,
      params,
    );
    return rows.map(mapContextRow);
  }

  async update(id: string, rawInput: UpdateContextInput): Promise<Context> {
    const input = updateContextInputSchema.parse(rawInput);

    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id, false);
      if (!existing) {
        throw new Error(`Context not found or already deleted: ${id}`);
      }

      const now = new Date().toISOString();
      const setClauses: string[] = ['updated_at = ?'];
      const params: SqlValue[] = [now];

      if (input.name !== undefined) {
        setClauses.push('name = ?');
        params.push(input.name);
      }
      if (input.slug !== undefined) {
        setClauses.push('slug = ?');
        params.push(input.slug);
      }
      if (input.description !== undefined) {
        setClauses.push('description = ?');
        params.push(input.description);
      }
      if (input.color_token !== undefined) {
        setClauses.push('color_token = ?');
        params.push(input.color_token);
      }
      if (input.icon !== undefined) {
        setClauses.push('icon = ?');
        params.push(input.icon);
      }
      if (input.status !== undefined) {
        setClauses.push('status = ?');
        params.push(input.status);
      }

      params.push(id);
      await tx.run(`UPDATE contexts SET ${setClauses.join(', ')} WHERE id = ?`, params);

      const updated = await this.getByIdInTx(tx, id, false);
      if (!updated) {
        throw new Error(`Failed to read back updated context: ${id}`);
      }

      await this.journal.append(
        {
          entity_table: 'contexts',
          entity_id: id,
          op: 'upsert',
          payload: updated,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'context.updated',
          context_id: id,
          summary: `Updated context: ${updated.name}`,
          metadata: { changedFields: Object.keys(input) },
        },
        tx,
      );

      return updated;
    });
  }

  async markOpened(id: string): Promise<Context> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id, false);
      if (!existing) {
        throw new Error(`Context not found or already deleted: ${id}`);
      }

      const now = new Date().toISOString();
      await tx.run(
        'UPDATE contexts SET last_opened_at = ?, updated_at = ? WHERE id = ?',
        [now, now, id],
      );

      const updated = await this.getByIdInTx(tx, id, false);
      if (!updated) {
        throw new Error(`Failed to read back opened context: ${id}`);
      }

      await this.journal.append(
        {
          entity_table: 'contexts',
          entity_id: id,
          op: 'upsert',
          payload: updated,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'context.opened',
          context_id: id,
          summary: `Opened context: ${updated.name}`,
          metadata: { last_opened_at: now },
        },
        tx,
      );

      return updated;
    });
  }

  async softDelete(id: string): Promise<Context> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id, false);
      if (!existing) {
        throw new Error(`Context not found or already deleted: ${id}`);
      }

      const now = new Date().toISOString();
      await tx.run(
        'UPDATE contexts SET deleted_at = ?, updated_at = ? WHERE id = ?',
        [now, now, id],
      );

      const deleted = await this.getByIdInTx(tx, id, true);
      if (!deleted) {
        throw new Error(`Failed to read back deleted context: ${id}`);
      }

      await this.journal.append(
        {
          entity_table: 'contexts',
          entity_id: id,
          op: 'delete',
          payload: { id, deleted_at: now },
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'context.deleted',
          context_id: id,
          summary: `Deleted context: ${existing.name}`,
          metadata: { deleted_at: now },
        },
        tx,
      );

      return deleted;
    });
  }

  async getItemsInContext(
    contextId: string,
    limit: number = 100,
    offset: number = 0,
  ): Promise<Item[]> {
    const rows = await this.ctx.driver.getAll(
      `SELECT i.*
       FROM items i
       INNER JOIN edges e
         ON e.from_id = i.id
        AND e.to_id = ?
        AND e.relation_type = 'in_context'
        AND e.deleted_at IS NULL
       WHERE i.deleted_at IS NULL
       ORDER BY i.pinned DESC, i.updated_at DESC
       LIMIT ? OFFSET ?`,
      [contextId, limit, offset],
    );
    return rows.map(mapItemRow);
  }

  async getItemSummariesInContext(
    contextId: string,
    limit: number = 100,
    offset: number = 0,
  ): Promise<ItemSummary[]> {
    const rows = await this.ctx.driver.getAll(
      `SELECT ${ITEM_SUMMARY_SELECT_COLS}
       FROM items i
       INNER JOIN edges e
         ON e.from_id = i.id
        AND e.to_id = ?
        AND e.relation_type = 'in_context'
        AND e.deleted_at IS NULL
       WHERE i.deleted_at IS NULL
       ORDER BY i.pinned DESC, i.updated_at DESC
       LIMIT ? OFFSET ?`,
      [contextId, limit, offset],
    );
    return rows.map(mapItemSummaryRow);
  }

  async getItemCounts(): Promise<Record<string, number>> {
    const rows = await this.ctx.driver.getAll<{ context_id: string; count: number }>(
      `SELECT e.to_id AS context_id, COUNT(DISTINCT i.id) AS count
       FROM edges e
       INNER JOIN items i ON i.id = e.from_id AND i.deleted_at IS NULL
       WHERE e.relation_type = 'in_context' AND e.deleted_at IS NULL
       GROUP BY e.to_id`,
    );
    const counts: Record<string, number> = {};
    for (const row of rows) {
      counts[String(row.context_id)] = Number(row.count ?? 0);
    }
    return counts;
  }

  async listByIds(ids: readonly string[]): Promise<Context[]> {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(', ');
    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM contexts WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
      [...ids],
    );
    return rows.map(mapContextRow);
  }

  async count(includeDeleted: boolean = false): Promise<number> {
    const sql = includeDeleted
      ? 'SELECT COUNT(*) AS count FROM contexts'
      : 'SELECT COUNT(*) AS count FROM contexts WHERE deleted_at IS NULL';
    const row = await this.ctx.driver.getFirst<{ count: number }>(sql);
    return Number(row?.count ?? 0);
  }
}
