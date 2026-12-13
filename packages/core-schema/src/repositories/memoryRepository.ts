import type { SqlValue } from '../driver';
import type {
  AiMemory,
  CreateMemoryInput,
  ListMemoriesFilter,
  MemoryApprovalStatus,
  MemoryTier,
} from '../types';
import { ulid } from '../ulid';
import type { ActivityRepository } from './activityRepository';
import { mapAiMemoryRow, type RepositoryContext } from './base';
import type { ChangeJournalRepository } from './changeJournalRepository';

export class MemoryRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly journal: ChangeJournalRepository,
    private readonly activity: ActivityRepository,
  ) {}

  async create(input: CreateMemoryInput): Promise<AiMemory> {
    const content = input.content.trim();
    if (!content) {
      throw new Error('Memory fact content cannot be empty');
    }

    const tier: MemoryTier = input.tier ?? 'explicit';
    const approvalStatus: MemoryApprovalStatus =
      input.approvalStatus ?? (tier === 'derived' ? 'pending' : 'approved');
    const category = (input.category ?? 'general').trim() || 'general';
    const confidence = Math.max(
      0,
      Math.min(1, input.confidence ?? (tier === 'explicit' ? 1.0 : 0.75)),
    );
    const sourceIds = Array.from(new Set(input.sourceItemIds ?? []));
    const pinned = input.pinned ?? false;
    const now = new Date().toISOString();
    const id = input.id ?? ulid();

    return this.ctx.driver.withTransaction(async (tx) => {
      await tx.run(
        `INSERT INTO ai_memories (
          id, category, content, tier, approval_status, confidence,
          source_item_ids_json, pinned, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          id,
          category,
          content,
          tier,
          approvalStatus,
          confidence,
          JSON.stringify(sourceIds),
          pinned ? 1 : 0,
          now,
          now,
        ],
      );

      const created: AiMemory = {
        id,
        category,
        content,
        tier,
        approval_status: approvalStatus,
        confidence,
        source_item_ids_json: JSON.stringify(sourceIds),
        pinned,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };

      await this.journal.append(
        {
          entity_table: 'ai_memories',
          entity_id: id,
          op: 'upsert',
          payload: created,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: tier === 'explicit' ? 'memory.created' : 'memory.proposed',
          summary: `${tier === 'explicit' ? 'Saved memory' : 'Proposed derived memory'}: ${content.slice(0, 80)}`,
          metadata: { memory_id: id, tier, approval_status: approvalStatus },
        },
        tx,
      );

      return created;
    });
  }

  async getById(id: string, includeDeleted: boolean = false): Promise<AiMemory | null> {
    const row = await this.ctx.driver.getFirst(
      includeDeleted
        ? 'SELECT * FROM ai_memories WHERE id = ?'
        : 'SELECT * FROM ai_memories WHERE id = ? AND deleted_at IS NULL',
      [id],
    );
    return row ? mapAiMemoryRow(row) : null;
  }

  async list(filter: ListMemoriesFilter = {}): Promise<AiMemory[]> {
    const clauses: string[] = [];
    const params: SqlValue[] = [];

    if (!filter.includeDeleted) {
      clauses.push('deleted_at IS NULL');
    }
    if (filter.tier) {
      clauses.push('tier = ?');
      params.push(filter.tier);
    }
    if (filter.approvalStatus) {
      clauses.push('approval_status = ?');
      params.push(filter.approvalStatus);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = filter.limit ?? 200;
    params.push(limit);

    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM ai_memories ${where} ORDER BY pinned DESC, updated_at DESC LIMIT ?`,
      params,
    );
    return rows.map(mapAiMemoryRow);
  }

  async approve(id: string): Promise<AiMemory> {
    return this.setApprovalStatus(id, 'approved', 'memory.approved');
  }

  async reject(id: string): Promise<AiMemory> {
    return this.setApprovalStatus(id, 'rejected', 'memory.rejected');
  }

  private async setApprovalStatus(
    id: string,
    status: MemoryApprovalStatus,
    eventType: string,
  ): Promise<AiMemory> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existingRow = await tx.getFirst(
        'SELECT * FROM ai_memories WHERE id = ? AND deleted_at IS NULL',
        [id],
      );
      if (!existingRow) {
        throw new Error(`Memory not found: ${id}`);
      }
      const existing = mapAiMemoryRow(existingRow);
      const now = new Date().toISOString();

      await tx.run(
        'UPDATE ai_memories SET approval_status = ?, updated_at = ? WHERE id = ?',
        [status, now, id],
      );

      const updated: AiMemory = {
        ...existing,
        approval_status: status,
        updated_at: now,
      };

      await this.journal.append(
        {
          entity_table: 'ai_memories',
          entity_id: id,
          op: 'upsert',
          payload: updated,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: eventType,
          summary: `${status === 'approved' ? 'Approved' : 'Rejected'} memory: ${updated.content.slice(0, 80)}`,
          metadata: { memory_id: id, approval_status: status },
        },
        tx,
      );

      return updated;
    });
  }

  async updateFact(id: string, factText: string): Promise<AiMemory> {
    const content = factText.trim();
    if (!content) {
      throw new Error('Memory fact content cannot be empty');
    }

    return this.ctx.driver.withTransaction(async (tx) => {
      const existingRow = await tx.getFirst(
        'SELECT * FROM ai_memories WHERE id = ? AND deleted_at IS NULL',
        [id],
      );
      if (!existingRow) {
        throw new Error(`Memory not found: ${id}`);
      }
      const existing = mapAiMemoryRow(existingRow);
      const now = new Date().toISOString();

      await tx.run(
        'UPDATE ai_memories SET content = ?, updated_at = ? WHERE id = ?',
        [content, now, id],
      );

      const updated: AiMemory = {
        ...existing,
        content,
        updated_at: now,
      };

      await this.journal.append(
        {
          entity_table: 'ai_memories',
          entity_id: id,
          op: 'upsert',
          payload: updated,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'memory.updated',
          summary: `Updated memory: ${content.slice(0, 80)}`,
          metadata: { memory_id: id },
        },
        tx,
      );

      return updated;
    });
  }

  async remove(id: string): Promise<void> {
    await this.ctx.driver.withTransaction(async (tx) => {
      const existingRow = await tx.getFirst(
        'SELECT * FROM ai_memories WHERE id = ? AND deleted_at IS NULL',
        [id],
      );
      if (!existingRow) {
        return;
      }
      const existing = mapAiMemoryRow(existingRow);
      const now = new Date().toISOString();

      await tx.run(
        'UPDATE ai_memories SET deleted_at = ?, updated_at = ? WHERE id = ?',
        [now, now, id],
      );

      await this.journal.append(
        {
          entity_table: 'ai_memories',
          entity_id: id,
          op: 'delete',
          payload: { id, deleted_at: now },
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'memory.deleted',
          summary: `Deleted memory: ${existing.content.slice(0, 80)}`,
          metadata: { memory_id: id },
        },
        tx,
      );
    });
  }

  /**
   * Returns relevant approved memories for RAG grounding.
   * Ranks pinned memories and keyword matches first, falling back to recent approved facts.
   */
  async searchApproved(query: string, limit: number = 6): Promise<AiMemory[]> {
    const approved = await this.list({
      approvalStatus: 'approved',
      includeDeleted: false,
      limit: 100,
    });
    if (approved.length === 0) return [];

    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);

    if (tokens.length === 0) {
      return approved.slice(0, limit);
    }

    const scored = approved.map((mem) => {
      const hay = `${mem.category} ${mem.content}`.toLowerCase();
      let score = mem.pinned ? 2 : 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) {
          score += 3;
        }
      }
      if (mem.tier === 'explicit') {
        score += 1;
      }
      return { mem, score };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.mem.updated_at.localeCompare(a.mem.updated_at);
    });

    return scored.slice(0, limit).map((s) => s.mem);
  }
}
