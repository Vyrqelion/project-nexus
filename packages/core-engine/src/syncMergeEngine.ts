import {
  refreshItemFts,
  ulid,
  type ChangeJournalEntry,
  type DevicePlatform,
  type NexusRepositories,
  type NexusSqlDriver,
  type SyncPeerDevice,
} from '@nexus/core-schema';

export interface LocalSyncDeviceInfo {
  id: string;
  name: string;
  platform: DevicePlatform;
}

export interface IncomingSyncChange {
  hlc: string;
  device_id: string;
  entity_table: string;
  entity_id: string;
  op: 'upsert' | 'delete';
  payload_json: string;
  created_at?: string;
}

export interface ApplySyncMergeResult {
  appliedCount: number;
  skippedCount: number;
  conflictsCount: number;
  conflictItemIds: string[];
  highestRemoteHlc: string | null;
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asNullableString(val: unknown): string | null {
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function asNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function asIntBool(val: unknown): number {
  return val === true || val === 1 || val === '1' ? 1 : 0;
}

async function ensureConflictTag(tx: NexusSqlDriver, itemId: string, now: string): Promise<void> {
  const existing = await tx.getFirst<{ id: string }>(
    'SELECT id FROM tags WHERE name = ?',
    ['sync-conflict'],
  );
  let tagId = existing?.id;
  if (!tagId) {
    tagId = ulid();
    await tx.run(
      'INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)',
      [tagId, 'sync-conflict', now],
    );
    const reread = await tx.getFirst<{ id: string }>(
      'SELECT id FROM tags WHERE name = ?',
      ['sync-conflict'],
    );
    tagId = reread?.id ?? tagId;
  }
  await tx.run(
    `INSERT OR IGNORE INTO item_tags (item_id, tag_id, origin, created_at)
     VALUES (?, ?, 'rule', ?)`,
    [itemId, tagId, now],
  );
}

/**
 * Deterministic HLC Delta Merge Engine enforcing Android = Primary Source of Truth.
 * - Executes inside a single SQLite transaction.
 * - Deduplicates idempotently via `(hlc, device_id, entity_id)` in `change_journal`.
 * - Never overwrites divergent concurrent `body_md` edits; creates a linked `[Conflict Copy]` item.
 * - Rebuilds `items_fts` for every touched item and advances the local HLC clock.
 */
export async function applyIncomingChanges(
  driver: NexusSqlDriver,
  repos: NexusRepositories,
  localDevice: LocalSyncDeviceInfo,
  peerDevice: SyncPeerDevice,
  incomingChanges: readonly (IncomingSyncChange | ChangeJournalEntry)[],
): Promise<ApplySyncMergeResult> {
  const sorted = [...incomingChanges].sort((a, b) =>
    a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0,
  );

  let appliedCount = 0;
  let skippedCount = 0;
  let conflictsCount = 0;
  const conflictItemIds: string[] = [];
  let highestRemoteHlc: string | null = null;
  const touchedItemIds = new Set<string>();

  await driver.withTransaction(async (tx) => {
    for (const change of sorted) {
      if (!highestRemoteHlc || change.hlc > highestRemoteHlc) {
        highestRemoteHlc = change.hlc;
      }

      // Skip echo of our own changes or already-applied entries
      if (change.device_id === localDevice.id) {
        skippedCount += 1;
        continue;
      }
      const alreadyApplied = await repos.journal.hasEntry(
        change.hlc,
        change.device_id,
        change.entity_id,
        tx,
      );
      if (alreadyApplied) {
        skippedCount += 1;
        continue;
      }

      try {
        repos.clock.receive(change.hlc, Date.now(), 5 * 60 * 1000);
      } catch {
        // Advance clock safely even if remote clock had minor drift
        repos.clock.seedFrom(change.hlc);
      }

      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(change.payload_json) as Record<string, unknown>;
      } catch {
        skippedCount += 1;
        continue;
      }

      const now = new Date().toISOString();

      switch (change.entity_table) {
        case 'contexts': {
          const id = asString(payload.id, change.entity_id);
          await tx.run(
            `INSERT INTO contexts (
              id, name, slug, description, color_token, icon, status,
              last_opened_at, created_at, updated_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              slug = excluded.slug,
              description = excluded.description,
              color_token = excluded.color_token,
              icon = excluded.icon,
              status = excluded.status,
              last_opened_at = COALESCE(excluded.last_opened_at, contexts.last_opened_at),
              updated_at = excluded.updated_at,
              deleted_at = excluded.deleted_at`,
            [
              id,
              asString(payload.name, 'Synced Context'),
              asString(payload.slug, `ctx-${id.slice(0, 8).toLowerCase()}`),
              asString(payload.description, ''),
              asString(payload.color_token, '#6366F1'),
              asNullableString(payload.icon),
              asString(payload.status, 'active'),
              asNullableString(payload.last_opened_at),
              asString(payload.created_at, now),
              asString(payload.updated_at, now),
              change.op === 'delete'
                ? asNullableString(payload.deleted_at) ?? now
                : asNullableString(payload.deleted_at),
            ],
          );
          break;
        }

        case 'tags': {
          const id = asString(payload.id, change.entity_id);
          const name = asString(payload.name);
          if (name) {
            await tx.run(
              `INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)`,
              [id, name, asString(payload.created_at, now)],
            );
          }
          break;
        }

        case 'items': {
          const id = asString(payload.id, change.entity_id);
          const existing = await tx.getFirst<{
            id: string;
            title: string;
            body_md: string;
            type: string;
            updated_at: string;
            deleted_at: string | null;
          }>('SELECT id, title, body_md, type, updated_at, deleted_at FROM items WHERE id = ?', [
            id,
          ]);

          const incomingBody = asString(payload.body_md, '');
          const incomingTitle = asString(payload.title, existing?.title ?? 'Untitled');
          const incomingDeletedAt =
            change.op === 'delete'
              ? asNullableString(payload.deleted_at) ?? now
              : asNullableString(payload.deleted_at);

          // Check for concurrent divergent body_md edit since last_sent_hlc
          let hasDivergentLocalEdit = false;
          if (existing && change.op === 'upsert' && incomingDeletedAt === null) {
            if (existing.body_md !== incomingBody) {
              const localJournalRow = await tx.getFirst<{ hlc: string }>(
                `SELECT hlc FROM change_journal
                 WHERE entity_table = 'items' AND entity_id = ? AND device_id = ?
                 ORDER BY hlc DESC, seq DESC LIMIT 1`,
                [id, localDevice.id],
              );
              if (
                localJournalRow &&
                (!peerDevice.last_sent_hlc || localJournalRow.hlc > peerDevice.last_sent_hlc)
              ) {
                hasDivergentLocalEdit = true;
              }
            }
          }

          if (hasDivergentLocalEdit && existing) {
            conflictsCount += 1;
            const conflictId = ulid();
            conflictItemIds.push(conflictId);

            const localIsPrimaryAndroid = localDevice.platform === 'android';
            const conflictTitle = `[Conflict Copy] ${incomingTitle}`;
            const conflictBody = localIsPrimaryAndroid ? incomingBody : existing.body_md;

            if (!localIsPrimaryAndroid) {
              // Windows adopts Android primary body_md on original item
              await tx.run(
                `UPDATE items
                 SET title = ?, body_md = ?, extracted_text = ?, status = ?,
                     pinned = ?, updated_at = ?, deleted_at = NULL
                 WHERE id = ?`,
                [
                  incomingTitle,
                  incomingBody,
                  asString(payload.extracted_text, ''),
                  asString(payload.status, 'active'),
                  asIntBool(payload.pinned),
                  asString(payload.updated_at, now),
                  id,
                ],
              );
            }

            // Preserve the losing/secondary copy as a linked [Conflict Copy] item in Inbox
            await tx.run(
              `INSERT INTO items (
                id, type, title, body_md, extracted_text, source_uri, source_app,
                mime_type, content_hash, status, pinned, created_at, updated_at, deleted_at
              ) VALUES (?, ?, ?, ?, '', NULL, ?, NULL, NULL, 'inbox', 0, ?, ?, NULL)`,
              [
                conflictId,
                existing.type || 'note',
                conflictTitle,
                conflictBody,
                `sync-conflict:${peerDevice.name}`,
                now,
                now,
              ],
            );
            await ensureConflictTag(tx, conflictId, now);

            // Link [Conflict Copy] -> original item via derived_from edge
            const edgeId = ulid();
            await tx.run(
              `INSERT INTO edges (
                id, from_id, to_id, relation_type, weight, created_by, created_at, deleted_at
              ) VALUES (?, ?, ?, 'derived_from', 1.0, 'sync', ?, NULL)`,
              [edgeId, conflictId, id, now],
            );

            touchedItemIds.add(id);
            touchedItemIds.add(conflictId);
          } else {
            await tx.run(
              `INSERT INTO items (
                id, type, title, body_md, extracted_text, source_uri, source_app,
                mime_type, content_hash, status, pinned, created_at, updated_at, deleted_at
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
                id,
                asString(payload.type, 'note'),
                incomingTitle,
                incomingBody,
                asString(payload.extracted_text, ''),
                asNullableString(payload.source_uri),
                asNullableString(payload.source_app),
                asNullableString(payload.mime_type),
                asNullableString(payload.content_hash),
                asString(payload.status, 'active'),
                asIntBool(payload.pinned),
                asString(payload.created_at, now),
                asString(payload.updated_at, now),
                incomingDeletedAt,
              ],
            );
            touchedItemIds.add(id);
          }
          break;
        }

        case 'item_tags': {
          const itemId = asString(payload.item_id);
          const tagId = asString(payload.tag_id);
          const tagName = asNullableString(payload.tag_name);
          if (itemId && tagId) {
            if (tagName) {
              await tx.run(
                'INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)',
                [tagId, tagName, now],
              );
            }
            if (change.op === 'delete') {
              await tx.run('DELETE FROM item_tags WHERE item_id = ? AND tag_id = ?', [
                itemId,
                tagId,
              ]);
            } else {
              await tx.run(
                `INSERT OR IGNORE INTO item_tags (item_id, tag_id, origin, created_at)
                 VALUES (?, ?, ?, ?)`,
                [itemId, tagId, asString(payload.origin, 'user'), asString(payload.created_at, now)],
              );
            }
            touchedItemIds.add(itemId);
          }
          break;
        }

        case 'edges': {
          const id = asString(payload.id, change.entity_id);
          const fromId = asString(payload.from_id);
          const toId = asString(payload.to_id);
          if (fromId && toId) {
            await tx.run(
              `INSERT INTO edges (
                id, from_id, to_id, relation_type, weight, created_by, created_at, deleted_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                weight = excluded.weight,
                deleted_at = excluded.deleted_at`,
              [
                id,
                fromId,
                toId,
                asString(payload.relation_type, 'references'),
                asNumber(payload.weight, 1.0),
                asString(payload.created_by, 'sync'),
                asString(payload.created_at, now),
                change.op === 'delete'
                  ? asNullableString(payload.deleted_at) ?? now
                  : asNullableString(payload.deleted_at),
              ],
            );
          }
          break;
        }

        case 'ai_memories': {
          const id = asString(payload.id, change.entity_id);
          await tx.run(
            `INSERT INTO ai_memories (
              id, category, content, tier, approval_status, confidence,
              source_item_ids_json, pinned, created_at, updated_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              category = excluded.category,
              content = excluded.content,
              tier = excluded.tier,
              approval_status = excluded.approval_status,
              confidence = excluded.confidence,
              source_item_ids_json = excluded.source_item_ids_json,
              pinned = excluded.pinned,
              updated_at = excluded.updated_at,
              deleted_at = excluded.deleted_at`,
            [
              id,
              asString(payload.category, 'general'),
              asString(payload.content, ''),
              asString(payload.tier, 'explicit'),
              asString(payload.approval_status, 'approved'),
              asNumber(payload.confidence, 1.0),
              asString(payload.source_item_ids_json, '[]'),
              asIntBool(payload.pinned),
              asString(payload.created_at, now),
              asString(payload.updated_at, now),
              change.op === 'delete'
                ? asNullableString(payload.deleted_at) ?? now
                : asNullableString(payload.deleted_at),
            ],
          );
          break;
        }

        case 'item_attachments': {
          const id = asString(payload.id, change.entity_id);
          const itemId = asString(payload.item_id);
          if (itemId) {
            await tx.run(
              `INSERT INTO item_attachments (
                id, item_id, local_path, saf_uri, byte_size, sha256,
                ocr_status, synced_mask, saf_last_modified, watched_folder_id, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
              ON CONFLICT(id) DO UPDATE SET
                byte_size = excluded.byte_size,
                sha256 = COALESCE(excluded.sha256, item_attachments.sha256),
                ocr_status = excluded.ocr_status`,
              [
                id,
                itemId,
                asNullableString(payload.local_path),
                asNullableString(payload.saf_uri),
                asNumber(payload.byte_size, 0),
                asNullableString(payload.sha256),
                asString(payload.ocr_status, 'none'),
                asNumber(payload.synced_mask, 0),
                payload.saf_last_modified != null ? asNumber(payload.saf_last_modified, 0) : null,
                asString(payload.created_at, now),
              ],
            );
          }
          break;
        }

        case 'automations': {
          const id = asString(payload.id, change.entity_id);
          const triggerJson = asString(
            payload.trigger_json ?? payload.trigger_config_json,
            '{}',
          );
          await tx.run(
            `INSERT INTO automations (
              id, name, description, enabled, trigger_type, trigger_config_json, trigger_json,
              conditions_json, actions_json, requires_approval, last_run_at, next_run_at,
              run_count, created_at, updated_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              description = excluded.description,
              enabled = excluded.enabled,
              trigger_type = excluded.trigger_type,
              trigger_config_json = excluded.trigger_config_json,
              trigger_json = excluded.trigger_json,
              conditions_json = excluded.conditions_json,
              actions_json = excluded.actions_json,
              requires_approval = excluded.requires_approval,
              next_run_at = excluded.next_run_at,
              updated_at = excluded.updated_at,
              deleted_at = excluded.deleted_at`,
            [
              id,
              asString(payload.name, 'Synced Rule'),
              asString(payload.description, ''),
              asIntBool(payload.enabled),
              asString(payload.trigger_type, 'manual.command'),
              triggerJson,
              triggerJson,
              asString(payload.conditions_json, '{"match":"all","rules":[]}'),
              asString(payload.actions_json, '[]'),
              asIntBool(payload.requires_approval),
              asNullableString(payload.last_run_at),
              asNullableString(payload.next_run_at),
              asNumber(payload.run_count, 0),
              asString(payload.created_at, now),
              asString(payload.updated_at, now),
              change.op === 'delete'
                ? asNullableString(payload.deleted_at) ?? now
                : asNullableString(payload.deleted_at),
            ],
          );
          break;
        }

        default:
          skippedCount += 1;
          continue;
      }

      // Record remote entry in local change_journal preserving remote device_id so it is never echoed back
      await repos.journal.append(
        {
          entity_table: change.entity_table,
          entity_id: change.entity_id,
          op: change.op,
          payload: change.payload_json,
          hlc: change.hlc,
          device_id: change.device_id,
        },
        tx,
      );

      appliedCount += 1;
    }

    for (const itemId of touchedItemIds) {
      await refreshItemFts(tx, itemId);
    }

    if (appliedCount > 0) {
      await repos.activity.record(
        {
          event_type: 'sync.applied',
          summary: `Synced ${appliedCount} change${appliedCount === 1 ? '' : 's'} from ${peerDevice.name}${conflictsCount > 0 ? ` (${conflictsCount} conflict copy)` : ''}`,
          metadata: {
            peerDeviceId: peerDevice.id,
            appliedCount,
            conflictsCount,
          },
        },
        tx,
      );
    }
  });

  return {
    appliedCount,
    skippedCount,
    conflictsCount,
    conflictItemIds,
    highestRemoteHlc,
  };
}
