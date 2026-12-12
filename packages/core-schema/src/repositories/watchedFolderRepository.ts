import type { NexusSqlDriver } from '../driver';
import type {
  CreateWatchedFolderInput,
  UpdateWatchedFolderScanStatsInput,
  WatchedFolder,
} from '../types';
import { ulid } from '../ulid';
import { createWatchedFolderInputSchema } from '../validators';
import type { ActivityRepository } from './activityRepository';
import { mapWatchedFolderRow, type RepositoryContext } from './base';

export class WatchedFolderRepository {
  constructor(
    private readonly ctx: RepositoryContext,
    private readonly activity: ActivityRepository,
  ) {}

  async create(rawInput: CreateWatchedFolderInput): Promise<WatchedFolder> {
    const input = createWatchedFolderInputSchema.parse(rawInput);
    const id = input.id ?? ulid();
    const now = new Date().toISOString();

    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByTreeUriInTx(tx, input.tree_uri);
      if (existing) {
        return existing;
      }

      await tx.run(
        `INSERT INTO watched_folders (
          id, tree_uri, display_name, auto_context_id, enabled,
          file_count, last_scanned_at, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
        [
          id,
          input.tree_uri,
          input.display_name,
          input.auto_context_id,
          input.enabled ? 1 : 0,
          now,
          now,
        ],
      );

      const created = await this.getByIdInTx(tx, id);
      if (!created) {
        throw new Error(`Failed to read back created watched_folder: ${id}`);
      }

      await this.activity.record(
        {
          event_type: 'watched_folder.added',
          context_id: created.auto_context_id,
          summary: `Added watched folder: ${created.display_name}`,
          metadata: { watched_folder_id: id, tree_uri: created.tree_uri },
        },
        tx,
      );

      return created;
    });
  }

  async list(onlyEnabled: boolean = false): Promise<WatchedFolder[]> {
    const sql = onlyEnabled
      ? 'SELECT * FROM watched_folders WHERE enabled = 1 ORDER BY created_at DESC'
      : 'SELECT * FROM watched_folders ORDER BY created_at DESC';
    const rows = await this.ctx.driver.getAll(sql);
    return rows.map(mapWatchedFolderRow);
  }

  async getById(id: string): Promise<WatchedFolder | null> {
    return this.getByIdInTx(this.ctx.driver, id);
  }

  async getByTreeUri(treeUri: string): Promise<WatchedFolder | null> {
    return this.getByTreeUriInTx(this.ctx.driver, treeUri);
  }

  async updateScanStats(
    id: string,
    stats: UpdateWatchedFolderScanStatsInput,
  ): Promise<WatchedFolder> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id);
      if (!existing) {
        throw new Error(`Watched folder not found: ${id}`);
      }
      const now = new Date().toISOString();
      await tx.run(
        `UPDATE watched_folders
         SET file_count = ?, last_scanned_at = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [
          stats.file_count,
          stats.last_scanned_at ?? now,
          stats.last_error ?? null,
          now,
          id,
        ],
      );
      const updated = await this.getByIdInTx(tx, id);
      if (!updated) {
        throw new Error(`Failed to read back watched_folder: ${id}`);
      }
      return updated;
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<WatchedFolder> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id);
      if (!existing) {
        throw new Error(`Watched folder not found: ${id}`);
      }
      const now = new Date().toISOString();
      await tx.run(
        'UPDATE watched_folders SET enabled = ?, updated_at = ? WHERE id = ?',
        [enabled ? 1 : 0, now, id],
      );
      const updated = await this.getByIdInTx(tx, id);
      if (!updated) {
        throw new Error(`Failed to read back watched_folder: ${id}`);
      }
      return updated;
    });
  }

  async setAutoContext(id: string, contextId: string | null): Promise<WatchedFolder> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id);
      if (!existing) {
        throw new Error(`Watched folder not found: ${id}`);
      }
      const now = new Date().toISOString();
      await tx.run(
        'UPDATE watched_folders SET auto_context_id = ?, updated_at = ? WHERE id = ?',
        [contextId, now, id],
      );
      const updated = await this.getByIdInTx(tx, id);
      if (!updated) {
        throw new Error(`Failed to read back watched_folder: ${id}`);
      }
      return updated;
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.ctx.driver.withTransaction(async (tx) => {
      const existing = await this.getByIdInTx(tx, id);
      if (!existing) return false;

      const res = await tx.run('DELETE FROM watched_folders WHERE id = ?', [id]);
      if (res.changes > 0) {
        await this.activity.record(
          {
            event_type: 'watched_folder.removed',
            summary: `Removed watched folder: ${existing.display_name}`,
            metadata: { watched_folder_id: id, tree_uri: existing.tree_uri },
          },
          tx,
        );
      }
      return res.changes > 0;
    });
  }

  private async getByIdInTx(
    tx: NexusSqlDriver,
    id: string,
  ): Promise<WatchedFolder | null> {
    const row = await tx.getFirst('SELECT * FROM watched_folders WHERE id = ?', [id]);
    return row ? mapWatchedFolderRow(row) : null;
  }

  private async getByTreeUriInTx(
    tx: NexusSqlDriver,
    treeUri: string,
  ): Promise<WatchedFolder | null> {
    const row = await tx.getFirst('SELECT * FROM watched_folders WHERE tree_uri = ?', [
      treeUri,
    ]);
    return row ? mapWatchedFolderRow(row) : null;
  }
}
