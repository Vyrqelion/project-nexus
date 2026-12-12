import type { NexusSqlDriver, SqlValue } from '../driver';
import type { Edge, EdgeRelationType, LinkEdgeInput } from '../types';
import { ulid } from '../ulid';
import { linkEdgeInputSchema } from '../validators';
import type { ActivityRepository } from './activityRepository';
import { mapEdgeRow, type RepositoryContext } from './base';
import type { ChangeJournalRepository } from './changeJournalRepository';

export interface OneHopConnections {
  outgoing: Edge[];
  incoming: Edge[];
}

export class EdgeRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly journal: ChangeJournalRepository,
    private readonly activity: ActivityRepository,
  ) {}

  async link(rawInput: LinkEdgeInput): Promise<Edge> {
    const input = linkEdgeInputSchema.parse(rawInput);

    return this.ctx.driver.withTransaction(async (tx) => {
      // Idempotent return if active identical edge already exists
      const existingRow = await tx.getFirst(
        `SELECT * FROM edges
         WHERE from_id = ? AND to_id = ? AND relation_type = ? AND deleted_at IS NULL
         LIMIT 1`,
        [input.from_id, input.to_id, input.relation_type],
      );
      if (existingRow) {
        return mapEdgeRow(existingRow);
      }

      const id = input.id ?? ulid();
      const now = new Date().toISOString();

      await tx.run(
        `INSERT INTO edges (
          id, from_id, to_id, relation_type, weight, created_by, created_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          id,
          input.from_id,
          input.to_id,
          input.relation_type,
          input.weight,
          input.created_by,
          now,
        ],
      );

      const createdRow = await tx.getFirst('SELECT * FROM edges WHERE id = ?', [id]);
      if (!createdRow) {
        throw new Error(`Failed to read back created edge: ${id}`);
      }
      const created = mapEdgeRow(createdRow);

      await this.journal.append(
        {
          entity_table: 'edges',
          entity_id: id,
          op: 'upsert',
          payload: created,
        },
        tx,
      );

      // Attach item_id / context_id to activity_log only if those IDs exist in items/contexts
      const itemId = await this.resolveExistingItemId(tx, input.from_id);
      const contextId =
        input.relation_type === 'in_context'
          ? await this.resolveExistingContextId(tx, input.to_id)
          : null;

      await this.activity.record(
        {
          event_type: 'edge.linked',
          item_id: itemId,
          context_id: contextId,
          summary: `Linked ${input.from_id} -[${input.relation_type}]-> ${input.to_id}`,
          metadata: {
            edge_id: id,
            from_id: input.from_id,
            to_id: input.to_id,
            relation_type: input.relation_type,
          },
        },
        tx,
      );

      return created;
    });
  }

  async unlink(
    fromId: string,
    toId: string,
    relationType: EdgeRelationType,
  ): Promise<boolean> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existingRow = await tx.getFirst(
        `SELECT * FROM edges
         WHERE from_id = ? AND to_id = ? AND relation_type = ? AND deleted_at IS NULL
         LIMIT 1`,
        [fromId, toId, relationType],
      );
      if (!existingRow) {
        return false;
      }
      const existing = mapEdgeRow(existingRow);
      const now = new Date().toISOString();

      await tx.run('UPDATE edges SET deleted_at = ? WHERE id = ?', [now, existing.id]);

      await this.journal.append(
        {
          entity_table: 'edges',
          entity_id: existing.id,
          op: 'delete',
          payload: { id: existing.id, deleted_at: now },
        },
        tx,
      );

      const itemId = await this.resolveExistingItemId(tx, fromId);
      const contextId =
        relationType === 'in_context'
          ? await this.resolveExistingContextId(tx, toId)
          : null;

      await this.activity.record(
        {
          event_type: 'edge.unlinked',
          item_id: itemId,
          context_id: contextId,
          summary: `Unlinked ${fromId} -[${relationType}]-> ${toId}`,
          metadata: {
            edge_id: existing.id,
            from_id: fromId,
            to_id: toId,
            relation_type: relationType,
          },
        },
        tx,
      );

      return true;
    });
  }

  async getOutgoing(
    fromId: string,
    relationType?: EdgeRelationType,
  ): Promise<Edge[]> {
    const params: SqlValue[] = [fromId];
    let relationClause = '';
    if (relationType) {
      relationClause = 'AND relation_type = ?';
      params.push(relationType);
    }

    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM edges
       WHERE from_id = ? ${relationClause} AND deleted_at IS NULL
       ORDER BY weight DESC, created_at DESC`,
      params,
    );
    return rows.map(mapEdgeRow);
  }

  async getIncoming(
    toId: string,
    relationType?: EdgeRelationType,
  ): Promise<Edge[]> {
    const params: SqlValue[] = [toId];
    let relationClause = '';
    if (relationType) {
      relationClause = 'AND relation_type = ?';
      params.push(relationType);
    }

    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM edges
       WHERE to_id = ? ${relationClause} AND deleted_at IS NULL
       ORDER BY weight DESC, created_at DESC`,
      params,
    );
    return rows.map(mapEdgeRow);
  }

  async getOneHopConnections(
    nodeId: string,
    relationType?: EdgeRelationType,
  ): Promise<OneHopConnections> {
    const [outgoing, incoming] = await Promise.all([
      this.getOutgoing(nodeId, relationType),
      this.getIncoming(nodeId, relationType),
    ]);
    return { outgoing, incoming };
  }

  private async resolveExistingItemId(
    tx: NexusSqlDriver,
    candidateId: string,
  ): Promise<string | null> {
    const row = await tx.getFirst<{ id: string }>(
      'SELECT id FROM items WHERE id = ?',
      [candidateId],
    );
    return row ? row.id : null;
  }

  private async resolveExistingContextId(
    tx: NexusSqlDriver,
    candidateId: string,
  ): Promise<string | null> {
    const row = await tx.getFirst<{ id: string }>(
      'SELECT id FROM contexts WHERE id = ?',
      [candidateId],
    );
    return row ? row.id : null;
  }
}
