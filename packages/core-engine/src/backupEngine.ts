import {
  contextSchema,
  edgeSchema,
  itemAttachmentSchema,
  itemSchema,
  itemTagSchema,
  refreshItemFts,
  tagSchema,
  type Context,
  type Edge,
  type Item,
  type ItemAttachment,
  type ItemTag,
  type NexusRepositories,
  type NexusSqlDriver,
  type Tag,
} from '@nexus/core-schema';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import { slugifyContextName } from './commandParser';
import { sanitizeFileName } from './shareNormalizer';

export interface BackupManifest {
  formatVersion: 1;
  schemaVersion: number;
  exportedAt: string;
  deviceId: string;
  counts: {
    items: number;
    contexts: number;
    tags: number;
    edges: number;
    attachments: number;
    markdownFiles: number;
  };
  warnings: string[];
}

export interface BackupSnapshotData {
  contexts: Context[];
  tags: Tag[];
  items: Item[];
  item_tags: ItemTag[];
  edges: Edge[];
  item_attachments: ItemAttachment[];
}

export interface BackupArchiveInput {
  schemaVersion: number;
  deviceId: string;
  exportedAt?: string;
  warnings?: string[];
  data: BackupSnapshotData;
}

export interface BackupAttachmentBinary {
  id: string;
  fileName: string;
  bytes: Uint8Array;
}

export interface ValidatedBackupPayload {
  manifest: BackupManifest;
  data: BackupSnapshotData;
  attachmentBinaries: Record<string, Uint8Array>;
}

export interface RestoreSummary {
  mode: 'merge' | 'replace';
  restoredContexts: number;
  restoredTags: number;
  restoredItems: number;
  restoredItemTags: number;
  restoredEdges: number;
  restoredAttachments: number;
}

const backupManifestSchema = z.object({
  formatVersion: z.literal(1),
  schemaVersion: z.number().int().positive(),
  exportedAt: z.string().min(1),
  deviceId: z.string().min(1),
  counts: z.object({
    items: z.number().int().nonnegative(),
    contexts: z.number().int().nonnegative(),
    tags: z.number().int().nonnegative(),
    edges: z.number().int().nonnegative(),
    attachments: z.number().int().nonnegative(),
    markdownFiles: z.number().int().nonnegative(),
  }),
  warnings: z.array(z.string()),
});

const backupSnapshotDataSchema = z.object({
  contexts: z.array(contextSchema),
  tags: z.array(tagSchema),
  items: z.array(itemSchema),
  item_tags: z.array(itemTagSchema),
  edges: z.array(edgeSchema),
  item_attachments: z.array(itemAttachmentSchema),
});

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Serializes a NEXUS Item into human-readable Markdown with YAML frontmatter.
 */
export function serializeItemToMarkdown(
  item: Item,
  contextSlugs: readonly string[],
  tags: readonly string[],
): string {
  const lines: string[] = [
    '---',
    `id: ${yamlQuote(item.id)}`,
    `type: ${yamlQuote(item.type)}`,
    `title: ${yamlQuote(item.title)}`,
    `status: ${yamlQuote(item.status)}`,
    `contexts: [${contextSlugs.map(yamlQuote).join(', ')}]`,
    `tags: [${tags.map(yamlQuote).join(', ')}]`,
    `source_uri: ${item.source_uri ? yamlQuote(item.source_uri) : 'null'}`,
    `created_at: ${yamlQuote(item.created_at)}`,
    `updated_at: ${yamlQuote(item.updated_at)}`,
    '---',
    '',
  ];

  if (item.body_md.trim().length > 0) {
    lines.push(item.body_md);
  } else if (item.extracted_text.trim().length > 0) {
    lines.push(item.extracted_text);
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

function assertSafeZipEntryPath(entryPath: string): void {
  if (
    !entryPath ||
    entryPath.startsWith('/') ||
    entryPath.includes('\\') ||
    entryPath.includes('\0')
  ) {
    throw new Error(`Unsafe ZIP entry path rejected: ${entryPath}`);
  }
  const segments = entryPath.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.')) {
    throw new Error(`Zip-slip traversal path rejected: ${entryPath}`);
  }
}

const MARKDOWN_EXPORT_TYPES = new Set<Item['type']>(['note', 'bookmark', 'snippet', 'task']);

/**
 * Builds a portable, human-readable NEXUS `.zip` backup archive using synchronous `fflate`.
 * Never includes encryption keys or device secrets.
 */
export function buildNexusBackupArchive(
  snapshot: BackupArchiveInput,
  attachments: readonly BackupAttachmentBinary[] = [],
): Uint8Array {
  const { data } = snapshot;
  const files: Record<string, Uint8Array> = {};

  // Build lookup maps for YAML frontmatter
  const contextById = new Map<string, Context>(data.contexts.map((c) => [c.id, c]));
  const tagById = new Map<string, Tag>(data.tags.map((t) => [t.id, t]));

  const itemContextSlugs = new Map<string, string[]>();
  for (const edge of data.edges) {
    if (edge.relation_type === 'in_context' && edge.deleted_at === null) {
      const ctx = contextById.get(edge.to_id);
      if (ctx) {
        const list = itemContextSlugs.get(edge.from_id) ?? [];
        list.push(ctx.slug);
        itemContextSlugs.set(edge.from_id, list);
      }
    }
  }

  const itemTagNames = new Map<string, string[]>();
  for (const it of data.item_tags) {
    const tag = tagById.get(it.tag_id);
    if (tag) {
      const list = itemTagNames.get(it.item_id) ?? [];
      list.push(tag.name);
      itemTagNames.set(it.item_id, list);
    }
  }

  // Export Markdown copies of active Note, Bookmark, Snippet, Task items
  let markdownFiles = 0;
  for (const item of data.items) {
    if (item.deleted_at !== null || !MARKDOWN_EXPORT_TYPES.has(item.type)) {
      continue;
    }
    const slug = slugifyContextName(item.title).slice(0, 48) || item.type;
    const shortId = item.id.slice(-8).toLowerCase();
    const mdPath = `markdown/${slug}-${shortId}.md`;
    const mdContent = serializeItemToMarkdown(
      item,
      itemContextSlugs.get(item.id) ?? [],
      itemTagNames.get(item.id) ?? [],
    );
    files[mdPath] = strToU8(mdContent);
    markdownFiles += 1;
  }

  // Include optional attachment binaries
  for (const att of attachments) {
    const safeName = sanitizeFileName(att.fileName, 'attachment');
    const attPath = `attachments/${att.id}-${safeName}`;
    assertSafeZipEntryPath(attPath);
    files[attPath] = att.bytes;
  }

  const manifest: BackupManifest = {
    formatVersion: 1,
    schemaVersion: snapshot.schemaVersion,
    exportedAt: snapshot.exportedAt ?? new Date().toISOString(),
    deviceId: snapshot.deviceId,
    counts: {
      items: data.items.length,
      contexts: data.contexts.length,
      tags: data.tags.length,
      edges: data.edges.length,
      attachments: data.item_attachments.length,
      markdownFiles,
    },
    warnings: snapshot.warnings ?? [],
  };

  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  files['nexus-backup.json'] = strToU8(JSON.stringify(data, null, 2));

  return zipSync(files, { level: 6 });
}

/**
 * Validates and parses a NEXUS `.zip` backup archive, rejecting zip-slip traversal paths
 * and malformed JSON/manifest schemas.
 */
export function parseNexusBackupArchive(zipBytes: Uint8Array): ValidatedBackupPayload {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zipBytes);
  } catch (err) {
    throw new Error(
      `Invalid or corrupted ZIP archive: ${err instanceof Error ? err.message : 'unzip failed'}`,
    );
  }

  const entryPaths = Object.keys(entries);
  if (entryPaths.length === 0) {
    throw new Error('ZIP archive is empty');
  }

  for (const path of entryPaths) {
    assertSafeZipEntryPath(path);
  }

  const manifestBytes = entries['manifest.json'];
  if (!manifestBytes) {
    throw new Error('Backup archive missing required manifest.json');
  }

  const dataBytes = entries['nexus-backup.json'];
  if (!dataBytes) {
    throw new Error('Backup archive missing required nexus-backup.json');
  }

  let rawManifest: unknown;
  let rawData: unknown;
  try {
    rawManifest = JSON.parse(strFromU8(manifestBytes));
    rawData = JSON.parse(strFromU8(dataBytes));
  } catch {
    throw new Error('Backup archive contains invalid JSON');
  }

  const manifest = backupManifestSchema.parse(rawManifest);
  const data = backupSnapshotDataSchema.parse(rawData);

  const attachmentBinaries: Record<string, Uint8Array> = {};
  for (const [path, bytes] of Object.entries(entries)) {
    if (path.startsWith('attachments/') && bytes.length > 0) {
      attachmentBinaries[path] = bytes;
    }
  }

  return {
    manifest,
    data,
    attachmentBinaries,
  };
}

/**
 * Exports a full structured snapshot directly from a SQLite driver.
 */
export async function exportDatabaseSnapshot(
  driver: NexusSqlDriver,
  deviceId: string,
  schemaVersion: number,
  warnings: string[] = [],
): Promise<BackupArchiveInput> {
  const [contextRows, tagRows, itemRows, itemTagRows, edgeRows, attachmentRows] =
    await Promise.all([
      driver.getAll('SELECT * FROM contexts'),
      driver.getAll('SELECT * FROM tags'),
      driver.getAll('SELECT * FROM items'),
      driver.getAll('SELECT * FROM item_tags'),
      driver.getAll('SELECT * FROM edges'),
      driver.getAll('SELECT * FROM item_attachments'),
    ]);

  const contexts: Context[] = contextRows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    slug: String(r.slug),
    description: String(r.description ?? ''),
    color_token: String(r.color_token ?? '#6366F1'),
    icon: r.icon == null ? null : String(r.icon),
    status: String(r.status) as Context['status'],
    last_opened_at: r.last_opened_at == null ? null : String(r.last_opened_at),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    deleted_at: r.deleted_at == null ? null : String(r.deleted_at),
  }));

  const tags: Tag[] = tagRows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    created_at: String(r.created_at),
  }));

  const items: Item[] = itemRows.map((r) => ({
    id: String(r.id),
    type: String(r.type) as Item['type'],
    title: String(r.title),
    body_md: String(r.body_md ?? ''),
    extracted_text: String(r.extracted_text ?? ''),
    source_uri: r.source_uri == null ? null : String(r.source_uri),
    source_app: r.source_app == null ? null : String(r.source_app),
    mime_type: r.mime_type == null ? null : String(r.mime_type),
    content_hash: r.content_hash == null ? null : String(r.content_hash),
    status: String(r.status) as Item['status'],
    pinned: Boolean(Number(r.pinned)),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    deleted_at: r.deleted_at == null ? null : String(r.deleted_at),
  }));

  const item_tags: ItemTag[] = itemTagRows.map((r) => ({
    item_id: String(r.item_id),
    tag_id: String(r.tag_id),
    origin: String(r.origin) as ItemTag['origin'],
    created_at: String(r.created_at),
  }));

  const edges: Edge[] = edgeRows.map((r) => ({
    id: String(r.id),
    from_id: String(r.from_id),
    to_id: String(r.to_id),
    relation_type: String(r.relation_type) as Edge['relation_type'],
    weight: Number(r.weight ?? 1.0),
    created_by: String(r.created_by ?? 'user'),
    created_at: String(r.created_at),
    deleted_at: r.deleted_at == null ? null : String(r.deleted_at),
  }));

  const item_attachments: ItemAttachment[] = attachmentRows.map((r) => ({
    id: String(r.id),
    item_id: String(r.item_id),
    local_path: r.local_path == null ? null : String(r.local_path),
    saf_uri: r.saf_uri == null ? null : String(r.saf_uri),
    byte_size: Number(r.byte_size ?? 0),
    sha256: r.sha256 == null ? null : String(r.sha256),
    ocr_status: String(r.ocr_status ?? 'none') as ItemAttachment['ocr_status'],
    synced_mask: Number(r.synced_mask ?? 0),
    saf_last_modified: r.saf_last_modified == null ? null : Number(r.saf_last_modified),
    watched_folder_id: r.watched_folder_id == null ? null : String(r.watched_folder_id),
    created_at: String(r.created_at),
  }));

  return {
    schemaVersion,
    deviceId,
    warnings,
    data: { contexts, tags, items, item_tags, edges, item_attachments },
  };
}

/**
 * Atomically restores a validated backup payload inside a single SQLite transaction,
 * rebuilding `items_fts` for all restored items and recording one `activity_log` summary row.
 */
export async function restoreBackupSnapshot(
  driver: NexusSqlDriver,
  repos: NexusRepositories,
  payload: ValidatedBackupPayload,
  mode: 'merge' | 'replace' = 'merge',
): Promise<RestoreSummary> {
  const { data } = payload;

  return driver.withTransaction(async (tx) => {
    if (mode === 'replace') {
      await tx.run('DELETE FROM item_tags');
      await tx.run('DELETE FROM item_attachments');
      await tx.run('DELETE FROM edges');
      await tx.run('DELETE FROM items_fts');
      await tx.run('DELETE FROM items');
      await tx.run('DELETE FROM contexts');
      await tx.run('DELETE FROM tags');
    }

    // 1. Contexts (resolve slug collisions gracefully on merge)
    const contextIdRemap = new Map<string, string>();
    for (const ctx of data.contexts) {
      const existingBySlug = await tx.getFirst<{ id: string }>(
        'SELECT id FROM contexts WHERE slug = ? LIMIT 1',
        [ctx.slug],
      );
      if (existingBySlug && existingBySlug.id !== ctx.id) {
        contextIdRemap.set(ctx.id, existingBySlug.id);
        continue;
      }
      await tx.run(
        `INSERT INTO contexts (
          id, name, slug, description, color_token, icon,
          status, last_opened_at, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          color_token = excluded.color_token,
          icon = excluded.icon,
          status = excluded.status,
          last_opened_at = excluded.last_opened_at,
          updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at`,
        [
          ctx.id,
          ctx.name,
          ctx.slug,
          ctx.description,
          ctx.color_token,
          ctx.icon,
          ctx.status,
          ctx.last_opened_at,
          ctx.created_at,
          ctx.updated_at,
          ctx.deleted_at,
        ],
      );
    }

    // 2. Tags (resolve name collisions cleanly on merge)
    const tagIdRemap = new Map<string, string>();
    for (const tag of data.tags) {
      const existingByName = await tx.getFirst<{ id: string }>(
        'SELECT id FROM tags WHERE name = ? LIMIT 1',
        [tag.name],
      );
      if (existingByName && existingByName.id !== tag.id) {
        tagIdRemap.set(tag.id, existingByName.id);
        continue;
      }
      await tx.run(
        `INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)`,
        [tag.id, tag.name, tag.created_at],
      );
    }

    // 3. Items
    for (const item of data.items) {
      await tx.run(
        `INSERT INTO items (
          id, type, title, body_md, extracted_text,
          source_uri, source_app, mime_type, content_hash,
          status, pinned, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          type = excluded.type,
          title = excluded.title,
          body_md = excluded.body_md,
          extracted_text = excluded.extracted_text,
          source_uri = excluded.source_uri,
          source_app = excluded.source_app,
          mime_type = excluded.mime_type,
          content_hash = excluded.content_hash,
          status = excluded.status,
          pinned = excluded.pinned,
          updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at`,
        [
          item.id,
          item.type,
          item.title,
          item.body_md,
          item.extracted_text,
          item.source_uri,
          item.source_app,
          item.mime_type,
          item.content_hash,
          item.status,
          item.pinned ? 1 : 0,
          item.created_at,
          item.updated_at,
          item.deleted_at,
        ],
      );
    }

    // 4. Item Tags
    for (const it of data.item_tags) {
      const mappedTagId = tagIdRemap.get(it.tag_id) ?? it.tag_id;
      await tx.run(
        `INSERT OR IGNORE INTO item_tags (item_id, tag_id, origin, created_at)
         VALUES (?, ?, ?, ?)`,
        [it.item_id, mappedTagId, it.origin, it.created_at],
      );
    }

    // 5. Edges
    for (const edge of data.edges) {
      const toId =
        edge.relation_type === 'in_context'
          ? (contextIdRemap.get(edge.to_id) ?? edge.to_id)
          : edge.to_id;
      await tx.run(
        `INSERT OR IGNORE INTO edges (
          id, from_id, to_id, relation_type, weight, created_by, created_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          edge.id,
          edge.from_id,
          toId,
          edge.relation_type,
          edge.weight,
          edge.created_by,
          edge.created_at,
          edge.deleted_at,
        ],
      );
    }

    // 6. Item Attachments (preserve null watched_folder_id if folder doesn't exist locally)
    for (const att of data.item_attachments) {
      let watchedFolderId: string | null = att.watched_folder_id ?? null;
      if (watchedFolderId) {
        const exists = await tx.getFirst<{ id: string }>(
          'SELECT id FROM watched_folders WHERE id = ? LIMIT 1',
          [watchedFolderId],
        );
        if (!exists) watchedFolderId = null;
      }
      await tx.run(
        `INSERT OR REPLACE INTO item_attachments (
          id, item_id, local_path, saf_uri, byte_size, sha256,
          ocr_status, synced_mask, saf_last_modified, watched_folder_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          att.id,
          att.item_id,
          att.local_path,
          att.saf_uri,
          att.byte_size,
          att.sha256,
          att.ocr_status,
          att.synced_mask,
          att.saf_last_modified ?? null,
          watchedFolderId,
          att.created_at,
        ],
      );
    }

    // 7. Rebuild FTS5 entries for every restored item
    for (const item of data.items) {
      await refreshItemFts(tx, item.id);
    }

    // 8. Record a single summary activity_log row
    await repos.activity.record(
      {
        event_type: 'backup.restored',
        summary: `Restored backup (${mode}): ${data.items.length} items, ${data.contexts.length} contexts`,
        metadata: {
          mode,
          exportedAt: payload.manifest.exportedAt,
          sourceDeviceId: payload.manifest.deviceId,
          counts: payload.manifest.counts,
        },
      },
      tx,
    );

    return {
      mode,
      restoredContexts: data.contexts.length,
      restoredTags: data.tags.length,
      restoredItems: data.items.length,
      restoredItemTags: data.item_tags.length,
      restoredEdges: data.edges.length,
      restoredAttachments: data.item_attachments.length,
    };
  });
}
