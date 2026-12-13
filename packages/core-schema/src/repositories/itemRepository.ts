import type { NexusSqlDriver, SqlValue } from '../driver';
import type {
  CreateItemInput,
  Item,
  ItemSummary,
  ItemAttachment,
  UpsertItemAttachmentInput,
  ListItemsFilter,
  Tag,
  TagOrigin,
  UpdateItemInput,
} from '../types';
import { ulid } from '../ulid';
import { createItemInputSchema, updateItemInputSchema } from '../validators';
import type { ActivityRepository } from './activityRepository';
import { ITEM_SUMMARY_SELECT_COLS, mapItemAttachmentRow, mapItemRow, mapItemSummaryRow, mapTagRow, refreshItemFts, type RepositoryContext } from './base';
import type { ChangeJournalRepository } from './changeJournalRepository';

function normalizeTagName(tagName: string): string {
  return tagName.trim().toLowerCase();
}

export class ItemRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly journal: ChangeJournalRepository,
    private readonly activity: ActivityRepository,
  ) {}

  async create(rawInput: CreateItemInput): Promise<Item> {
    const input = createItemInputSchema.parse(rawInput);
    const id = input.id ?? ulid();
    const now = new Date().toISOString();

    return this.ctx.driver.withTransaction(async (tx) => {
      await tx.run(
        `INSERT INTO items (
          id, type, title, body_md, extracted_text,
          source_uri, source_app, mime_type, content_hash,
          status, pinned, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          id,
          input.type,
          input.title,
          input.body_md,
          input.extracted_text,
          input.source_uri,
          input.source_app,
          input.mime_type,
          input.content_hash,
          input.status,
          input.pinned ? 1 : 0,
          now,
          now,
        ],
      );

      if (input.tags && input.tags.length > 0) {
        for (const rawTag of input.tags) {
          await this.attachTagInTx(tx, id, rawTag, input.tagOrigin, now);
        }
      }

      await refreshItemFts(tx, id);

      const created = await this.getByIdInTx(tx, id, true);
      if (!created) {
        throw new Error(`Failed to read back created item: ${id}`);
      }

      await this.journal.append(
        {
          entity_table: 'items',
          entity_id: id,
          op: 'upsert',
          payload: created,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'item.created',
          item_id: id,
          summary: `Created ${created.type}: ${created.title}`,
          metadata: { type: created.type, status: created.status },
        },
        tx,
      );

      return created;
    });
  }

  async getById(id: string, includeDeleted: boolean = false): Promise<Item | null> {
    return this.getByIdInTx(this.ctx.driver, id, includeDeleted);
  }

  private async getByIdInTx(
    tx: NexusSqlDriver,
    id: string,
    includeDeleted: boolean,
  ): Promise<Item | null> {
    const sql = includeDeleted
      ? 'SELECT * FROM items WHERE id = ?'
      : 'SELECT * FROM items WHERE id = ? AND deleted_at IS NULL';
    const row = await tx.getFirst(sql, [id]);
    return row ? mapItemRow(row) : null;
  }

  async update(id: string, rawInput: UpdateItemInput): Promise<Item> {
    const input = updateItemInputSchema.parse(rawInput);

    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id, false);
      if (!existing) {
        throw new Error(`Item not found or already deleted: ${id}`);
      }

      const now = new Date().toISOString();
      const setClauses: string[] = ['updated_at = ?'];
      const params: SqlValue[] = [now];

      if (input.title !== undefined) {
        setClauses.push('title = ?');
        params.push(input.title);
      }
      if (input.body_md !== undefined) {
        setClauses.push('body_md = ?');
        params.push(input.body_md);
      }
      if (input.extracted_text !== undefined) {
        setClauses.push('extracted_text = ?');
        params.push(input.extracted_text);
      }
      if (input.source_uri !== undefined) {
        setClauses.push('source_uri = ?');
        params.push(input.source_uri);
      }
      if (input.source_app !== undefined) {
        setClauses.push('source_app = ?');
        params.push(input.source_app);
      }
      if (input.mime_type !== undefined) {
        setClauses.push('mime_type = ?');
        params.push(input.mime_type);
      }
      if (input.content_hash !== undefined) {
        setClauses.push('content_hash = ?');
        params.push(input.content_hash);
      }
      if (input.status !== undefined) {
        setClauses.push('status = ?');
        params.push(input.status);
      }
      if (input.pinned !== undefined) {
        setClauses.push('pinned = ?');
        params.push(input.pinned ? 1 : 0);
      }

      params.push(id);
      await tx.run(`UPDATE items SET ${setClauses.join(', ')} WHERE id = ?`, params);

      await refreshItemFts(tx, id);

      const updated = await this.getByIdInTx(tx, id, false);
      if (!updated) {
        throw new Error(`Failed to read back updated item: ${id}`);
      }

      await this.journal.append(
        {
          entity_table: 'items',
          entity_id: id,
          op: 'upsert',
          payload: updated,
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'item.updated',
          item_id: id,
          summary: `Updated ${updated.type}: ${updated.title}`,
          metadata: { changedFields: Object.keys(input) },
        },
        tx,
      );

      return updated;
    });
  }

  async softDelete(id: string): Promise<Item> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id, false);
      if (!existing) {
        throw new Error(`Item not found or already deleted: ${id}`);
      }

      const now = new Date().toISOString();
      await tx.run(
        'UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?',
        [now, now, id],
      );

      // Explicitly remove from FTS5 so soft-deleted items never leak into search results
      await refreshItemFts(tx, id);

      const deleted = await this.getByIdInTx(tx, id, true);
      if (!deleted) {
        throw new Error(`Failed to read back soft-deleted item: ${id}`);
      }

      await this.journal.append(
        {
          entity_table: 'items',
          entity_id: id,
          op: 'delete',
          payload: { id, deleted_at: now },
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'item.deleted',
          item_id: id,
          summary: `Deleted ${existing.type}: ${existing.title}`,
          metadata: { deleted_at: now },
        },
        tx,
      );

      return deleted;
    });
  }

  async list(filter: ListItemsFilter = {}): Promise<Item[]> {
    const joins: string[] = [];
    const conditions: string[] = [];
    const params: SqlValue[] = [];

    if (!filter.includeDeleted) {
      conditions.push('i.deleted_at IS NULL');
    }

    if (filter.type) {
      conditions.push('i.type = ?');
      params.push(filter.type);
    }

    if (filter.status) {
      conditions.push('i.status = ?');
      params.push(filter.status);
    }

    if (filter.contextId) {
      joins.push(
        `INNER JOIN edges e ON e.from_id = i.id AND e.to_id = ? AND e.relation_type = 'in_context' AND e.deleted_at IS NULL`,
      );
      params.push(filter.contextId);
    }

    if (filter.tag) {
      joins.push('INNER JOIN item_tags it ON it.item_id = i.id');
      joins.push('INNER JOIN tags t ON t.id = it.tag_id');
      conditions.push('t.name = ?');
      params.push(normalizeTagName(filter.tag));
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;

    const sql = `
      SELECT DISTINCT i.*
      FROM items i
      ${joins.join('\n')}
      ${whereSql}
      ORDER BY i.pinned DESC, i.updated_at DESC, i.id DESC
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);
    const rows = await this.ctx.driver.getAll(sql, params);
    return rows.map(mapItemRow);
  }

  /**
   * Lightweight list projection returning <=240 char preview_text instead of full body_md/extracted_text.
   */
  async listSummaries(filter: ListItemsFilter = {}): Promise<ItemSummary[]> {
    const joins: string[] = [];
    const conditions: string[] = [];
    const params: SqlValue[] = [];

    if (!filter.includeDeleted) {
      conditions.push('i.deleted_at IS NULL');
    }
    if (filter.type) {
      conditions.push('i.type = ?');
      params.push(filter.type);
    }
    if (filter.status) {
      conditions.push('i.status = ?');
      params.push(filter.status);
    }
    if (filter.contextId) {
      joins.push(
        `INNER JOIN edges e ON e.from_id = i.id AND e.to_id = ? AND e.relation_type = 'in_context' AND e.deleted_at IS NULL`,
      );
      params.push(filter.contextId);
    }
    if (filter.tag) {
      joins.push('INNER JOIN item_tags it ON it.item_id = i.id');
      joins.push('INNER JOIN tags t ON t.id = it.tag_id');
      conditions.push('t.name = ?');
      params.push(normalizeTagName(filter.tag));
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;

    const sql = `
      SELECT DISTINCT ${ITEM_SUMMARY_SELECT_COLS}
      FROM items i
      ${joins.join('\n')}
      ${whereSql}
      ORDER BY i.pinned DESC, i.updated_at DESC, i.id DESC
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);
    const rows = await this.ctx.driver.getAll(sql, params);
    return rows.map(mapItemSummaryRow);
  }

  async findByContentHash(contentHash: string): Promise<Item | null> {
    const row = await this.ctx.driver.getFirst(
      'SELECT * FROM items WHERE content_hash = ? AND deleted_at IS NULL LIMIT 1',
      [contentHash],
    );
    return row ? mapItemRow(row) : null;
  }

  async addTag(
    itemId: string,
    tagName: string,
    origin: TagOrigin = 'user',
  ): Promise<Tag> {
    const normalized = normalizeTagName(tagName);
    if (!normalized) {
      throw new Error('Tag name cannot be empty');
    }

    return this.ctx.driver.withTransaction(async (tx) => {
      const item = await this.getByIdInTx(tx, itemId, false);
      if (!item) {
        throw new Error(`Item not found or already deleted: ${itemId}`);
      }

      const now = new Date().toISOString();
      const tag = await this.attachTagInTx(tx, itemId, normalized, origin, now);
      await refreshItemFts(tx, itemId);

      await this.journal.append(
        {
          entity_table: 'item_tags',
          entity_id: `${itemId}:${tag.id}`,
          op: 'upsert',
          payload: { item_id: itemId, tag_id: tag.id, tag_name: tag.name, origin, created_at: now },
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'item.tag_added',
          item_id: itemId,
          summary: `Tagged "${item.title}" with #${tag.name}`,
          metadata: { tag_id: tag.id, tag_name: tag.name, origin },
        },
        tx,
      );

      return tag;
    });
  }

  async removeTag(itemId: string, tagName: string): Promise<boolean> {
    const normalized = normalizeTagName(tagName);
    if (!normalized) {
      return false;
    }

    return this.ctx.driver.withTransaction(async (tx) => {
      const tagRow = await tx.getFirst('SELECT * FROM tags WHERE name = ?', [normalized]);
      if (!tagRow) {
        return false;
      }
      const tag = mapTagRow(tagRow);

      const res = await tx.run(
        'DELETE FROM item_tags WHERE item_id = ? AND tag_id = ?',
        [itemId, tag.id],
      );

      if (res.changes === 0) {
        return false;
      }

      await refreshItemFts(tx, itemId);

      await this.journal.append(
        {
          entity_table: 'item_tags',
          entity_id: `${itemId}:${tag.id}`,
          op: 'delete',
          payload: { item_id: itemId, tag_id: tag.id, tag_name: tag.name },
        },
        tx,
      );

      await this.activity.record(
        {
          event_type: 'item.tag_removed',
          item_id: itemId,
          summary: `Removed tag #${tag.name}`,
          metadata: { tag_id: tag.id, tag_name: tag.name },
        },
        tx,
      );

      return true;
    });
  }

  async getTagsForItem(itemId: string): Promise<Tag[]> {
    const rows = await this.ctx.driver.getAll(
      `SELECT t.*
       FROM tags t
       INNER JOIN item_tags it ON it.tag_id = t.id
       WHERE it.item_id = ?
       ORDER BY t.name ASC`,
      [itemId],
    );
    return rows.map(mapTagRow);
  }

  async findByTitle(title: string): Promise<Item | null> {
    const trimmed = title.trim();
    if (!trimmed) return null;
    const row = await this.ctx.driver.getFirst(
      'SELECT * FROM items WHERE LOWER(title) = LOWER(?) AND deleted_at IS NULL LIMIT 1',
      [trimmed],
    );
    return row ? mapItemRow(row) : null;
  }

  async listByIds(ids: readonly string[]): Promise<Item[]> {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(', ');
    const rows = await this.ctx.driver.getAll(
      `SELECT * FROM items WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
      [...ids],
    );
    return rows.map(mapItemRow);
  }

  async upsertAttachment(input: UpsertItemAttachmentInput): Promise<ItemAttachment> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const now = new Date().toISOString();
      const existing = input.saf_uri
        ? await tx.getFirst('SELECT * FROM item_attachments WHERE saf_uri = ? LIMIT 1', [
            input.saf_uri,
          ])
        : input.id
          ? await tx.getFirst('SELECT * FROM item_attachments WHERE id = ? LIMIT 1', [input.id])
          : null;

      if (existing) {
        const existingId = String(existing.id);
        await tx.run(
          `UPDATE item_attachments
           SET item_id = ?, local_path = ?, saf_uri = ?, byte_size = ?, sha256 = ?,
               ocr_status = ?, synced_mask = ?, saf_last_modified = ?, watched_folder_id = ?
           WHERE id = ?`,
          [
            input.item_id,
            input.local_path ?? (existing.local_path as string | null) ?? null,
            input.saf_uri ?? (existing.saf_uri as string | null) ?? null,
            input.byte_size ?? Number(existing.byte_size ?? 0),
            input.sha256 ?? (existing.sha256 as string | null) ?? null,
            input.ocr_status ?? String(existing.ocr_status ?? 'none'),
            input.synced_mask ?? Number(existing.synced_mask ?? 0),
            input.saf_last_modified ?? (existing.saf_last_modified as number | null) ?? null,
            input.watched_folder_id ?? (existing.watched_folder_id as string | null) ?? null,
            existingId,
          ],
        );
        const updatedRow = await tx.getFirst('SELECT * FROM item_attachments WHERE id = ?', [
          existingId,
        ]);
        if (!updatedRow) {
          throw new Error(`Failed to read back updated attachment: ${existingId}`);
        }
        return mapItemAttachmentRow(updatedRow);
      }

      const id = input.id ?? ulid();
      await tx.run(
        `INSERT INTO item_attachments (
          id, item_id, local_path, saf_uri, byte_size, sha256,
          ocr_status, synced_mask, saf_last_modified, watched_folder_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.item_id,
          input.local_path ?? null,
          input.saf_uri ?? null,
          input.byte_size ?? 0,
          input.sha256 ?? null,
          input.ocr_status ?? 'none',
          input.synced_mask ?? 0,
          input.saf_last_modified ?? null,
          input.watched_folder_id ?? null,
          now,
        ],
      );

      const createdRow = await tx.getFirst('SELECT * FROM item_attachments WHERE id = ?', [id]);
      if (!createdRow) {
        throw new Error(`Failed to read back created attachment: ${id}`);
      }
      return mapItemAttachmentRow(createdRow);
    });
  }

  async getAttachmentsForItem(itemId: string): Promise<ItemAttachment[]> {
    const rows = await this.ctx.driver.getAll(
      'SELECT * FROM item_attachments WHERE item_id = ? ORDER BY created_at DESC',
      [itemId],
    );
    return rows.map(mapItemAttachmentRow);
  }

  async findBySafUri(
    safUri: string,
  ): Promise<{ item: Item; attachment: ItemAttachment } | null> {
    const attachmentRow = await this.ctx.driver.getFirst(
      'SELECT * FROM item_attachments WHERE saf_uri = ? LIMIT 1',
      [safUri],
    );
    if (!attachmentRow) return null;
    const attachment = mapItemAttachmentRow(attachmentRow);
    const item = await this.getById(attachment.item_id, false);
    if (!item) return null;
    return { item, attachment };
  }

  async listAttachmentsByWatchedFolder(watchedFolderId: string): Promise<ItemAttachment[]> {
    const rows = await this.ctx.driver.getAll(
      `SELECT a.*
       FROM item_attachments a
       INNER JOIN items i ON i.id = a.item_id AND i.deleted_at IS NULL
       WHERE a.watched_folder_id = ?`,
      [watchedFolderId],
    );
    return rows.map(mapItemAttachmentRow);
  }

  async updateExtractedText(itemId: string, extractedText: string): Promise<Item> {
    return this.update(itemId, { extracted_text: extractedText });
  }

  async count(includeDeleted: boolean = false): Promise<number> {
    const sql = includeDeleted
      ? 'SELECT COUNT(*) AS count FROM items'
      : 'SELECT COUNT(*) AS count FROM items WHERE deleted_at IS NULL';
    const row = await this.ctx.driver.getFirst<{ count: number }>(sql);
    return Number(row?.count ?? 0);
  }

  private async attachTagInTx(
    tx: NexusSqlDriver,
    itemId: string,
    rawTagName: string,
    origin: TagOrigin,
    now: string,
  ): Promise<Tag> {
    const normalized = normalizeTagName(rawTagName);
    let tagRow = await tx.getFirst('SELECT * FROM tags WHERE name = ?', [normalized]);
    if (!tagRow) {
      const tagId = ulid();
      await tx.run(
        'INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)',
        [tagId, normalized, now],
      );
      tagRow = await tx.getFirst('SELECT * FROM tags WHERE id = ?', [tagId]);
    }
    if (!tagRow) {
      throw new Error(`Failed to resolve tag: ${normalized}`);
    }
    const tag = mapTagRow(tagRow);

    await tx.run(
      `INSERT OR IGNORE INTO item_tags (item_id, tag_id, origin, created_at)
       VALUES (?, ?, ?, ?)`,
      [itemId, tag.id, origin, now],
    );

    return tag;
  }
}
