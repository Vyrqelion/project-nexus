import { emitMobileAutomationEvent } from './automationRuntime';
import {
  normalizeExtractedText,
  planSafDelta,
  type ExistingSafIndexRecord,
  type ScannedSafEntry,
} from '@nexus/core-engine';
import type { WatchedFolder } from '@nexus/core-schema';
import { NexusSaf } from '../../modules/nexus-saf/src';
import type { NexusEngine } from '../db/nexusClient';

export interface ScanProgressUpdate {
  folderId: string;
  folderName: string;
  phase: 'listing' | 'indexing' | 'done' | 'error';
  processed: number;
  total: number;
  currentFile?: string;
}

export interface FolderScanReport {
  folderId: string;
  folderName: string;
  inserted: number;
  reindexed: number;
  unchanged: number;
  missing: number;
  skipped: number;
  totalIndexed: number;
  error: string | null;
}

let activeScanMutex: Promise<FolderScanReport[]> | null = null;

export function isScanInProgress(): boolean {
  return activeScanMutex !== null;
}

/**
 * Prompts the user via Android Storage Access Framework to pick a folder,
 * persists read permission, registers it in `watched_folders`, and returns the record.
 */
export async function pickAndRegisterWatchedFolder(
  engine: NexusEngine,
): Promise<WatchedFolder | null> {
  const picked = await NexusSaf.pickDirectory();
  if (!picked) return null;

  const existing = await engine.repos.watchedFolders.getByTreeUri(picked.treeUri);
  if (existing) {
    if (!existing.enabled) {
      await engine.repos.watchedFolders.setEnabled(existing.id, true);
    }
    return (await engine.repos.watchedFolders.getById(existing.id)) ?? existing;
  }

  return engine.repos.watchedFolders.create({
    tree_uri: picked.treeUri,
    display_name: picked.displayName,
    enabled: true,
  });
}

/**
 * Releases persisted SAF permission (best-effort) and deletes the watched folder record.
 */
export async function removeWatchedFolder(
  engine: NexusEngine,
  folder: WatchedFolder,
): Promise<void> {
  if (NexusSaf.isNativeAvailable) {
    try {
      await NexusSaf.releaseDirectoryPermission(folder.tree_uri);
    } catch {
      // Ignore if permission was already revoked by the OS
    }
  }
  await engine.repos.watchedFolders.remove(folder.id);
}

/**
 * Scans a single watched folder using incremental SAF delta planning,
 * streaming SHA-256 hashing, PDF/text extraction, duplicate detection, and FTS5 indexing.
 */
export async function scanSingleWatchedFolder(
  engine: NexusEngine,
  folder: WatchedFolder,
  onProgress?: (update: ScanProgressUpdate) => void,
): Promise<FolderScanReport> {
  onProgress?.({
    folderId: folder.id,
    folderName: folder.display_name,
    phase: 'listing',
    processed: 0,
    total: 0,
  });

  try {
    const rawEntries = await NexusSaf.scanDirectory(folder.tree_uri, 8);

    const scannedEntries: ScannedSafEntry[] = rawEntries.map((entry) => ({
      uri: entry.documentUri,
      name: entry.displayName,
      mimeType: entry.mimeType,
      sizeBytes: entry.sizeBytes,
      lastModifiedMs: entry.lastModified,
      relativePath: entry.relativePath,
    }));

    const existingAttachments = await engine.repos.items.listAttachmentsByWatchedFolder(folder.id);
    const existingMap = new Map<string, ExistingSafIndexRecord>();
    for (const att of existingAttachments) {
      if (att.saf_uri) {
        existingMap.set(att.saf_uri, {
          itemId: att.item_id,
          safUri: att.saf_uri,
          byteSize: att.byte_size,
          lastModifiedMs: att.saf_last_modified,
        });
      }
    }

    const plan = planSafDelta(scannedEntries, existingMap);
    const workQueue = [
      ...plan.toInsert.map((file) => ({ kind: 'insert' as const, file })),
      ...plan.toReindex.map((file) => ({ kind: 'reindex' as const, file })),
    ];

    let inserted = 0;
    let reindexed = 0;

    for (let i = 0; i < workQueue.length; i += 1) {
      const work = workQueue[i];
      if (!work) continue;

      onProgress?.({
        folderId: folder.id,
        folderName: folder.display_name,
        phase: 'indexing',
        processed: i,
        total: workQueue.length,
        currentFile: work.file.name,
      });

      let sha256: string | null = null;
      try {
        sha256 = await NexusSaf.computeUriSha256(work.file.uri);
      } catch {
        sha256 = null;
      }

      let extractedText = '';
      let ocrStatus: 'none' | 'done' | 'failed' = 'none';
      if (work.file.shouldExtractText) {
        try {
          const extraction = await NexusSaf.extractTextFromUri(
            work.file.uri,
            work.file.mimeType,
            100_000,
          );
          if (extraction.status === 'ok') {
            extractedText = normalizeExtractedText(extraction.text, 100_000);
            ocrStatus = 'done';
          } else if (extraction.status === 'encrypted_pdf' || extraction.status === 'error') {
            ocrStatus = 'failed';
          }
        } catch {
          ocrStatus = 'failed';
        }
      }

      let targetItemId: string;

      if (work.kind === 'insert') {
        const duplicate = sha256 ? await engine.repos.items.findByContentHash(sha256) : null;
        const created = await engine.repos.items.create({
          type: 'file',
          title: work.file.name,
          body_md: `Indexed from **${folder.display_name}** (\`${work.file.relativePath}\`)`,
          extracted_text: extractedText,
          source_uri: work.file.uri,
          source_app: 'android_saf',
          mime_type: work.file.mimeType,
          content_hash: sha256,
          status: 'active',
        });
        targetItemId = created.id;

        if (duplicate && duplicate.id !== created.id && duplicate.source_uri !== work.file.uri) {
          await engine.repos.edges.link({
            from_id: created.id,
            to_id: duplicate.id,
            relation_type: 'duplicate_of',
            created_by: 'system',
          });
        }

        if (folder.auto_context_id) {
          await engine.repos.edges.link({ from_id: created.id, to_id: folder.auto_context_id, relation_type: 'in_context', created_by: 'rule' });
        }
        inserted += 1;
        emitMobileAutomationEvent({
          type: 'file.indexed',
          itemId: created.id,
          itemType: 'file',
          meta: { origin: 'system', depth: 0 },
        });
      } else {
        const existingRec = existingMap.get(work.file.uri);
        const existingItem = existingRec
          ? await engine.repos.items.getById(existingRec.itemId, false)
          : (await engine.repos.items.findBySafUri(work.file.uri))?.item ?? null;

        if (existingItem) {
          targetItemId = existingItem.id;
          await engine.repos.items.update(existingItem.id, {
            extracted_text: extractedText,
            content_hash: sha256,
          });
          if (folder.auto_context_id) {
            await engine.repos.edges.link({
              from_id: existingItem.id,
              to_id: folder.auto_context_id,
              relation_type: 'in_context',
              created_by: 'rule',
            });
          }
          reindexed += 1;
        } else {
          const created = await engine.repos.items.create({
            type: 'file',
            title: work.file.name,
            body_md: `Indexed from **${folder.display_name}** (\`${work.file.relativePath}\`)`,
            extracted_text: extractedText,
            source_uri: work.file.uri,
            source_app: 'android_saf',
            mime_type: work.file.mimeType,
            content_hash: sha256,
            status: 'active',
          });
          targetItemId = created.id;
          inserted += 1;
        }
      }

      await engine.repos.items.upsertAttachment({
        item_id: targetItemId,
        local_path: null,
        saf_uri: work.file.uri,
        byte_size: work.file.sizeBytes,
        sha256,
        ocr_status: ocrStatus,
        saf_last_modified: work.file.lastModifiedMs,
        watched_folder_id: folder.id,
      });
    }

    const totalIndexed = plan.unchangedCount + inserted + reindexed;
    const nowIso = new Date().toISOString();

    await engine.repos.watchedFolders.updateScanStats(folder.id, {
      last_scanned_at: nowIso,
      file_count: totalIndexed,
      last_error: null,
    });

    await engine.repos.activity.record({
      event_type: 'saf.scan_completed',
      summary: `Scanned ${folder.display_name}: +${inserted} new, ${reindexed} updated, ${plan.unchangedCount} unchanged`,
      metadata: {
        folderId: folder.id,
        inserted,
        reindexed,
        unchanged: plan.unchangedCount,
        missing: plan.missingUris.length,
        skipped: plan.skippedCount,
      },
    });

    onProgress?.({
      folderId: folder.id,
      folderName: folder.display_name,
      phase: 'done',
      processed: workQueue.length,
      total: workQueue.length,
    });

    return {
      folderId: folder.id,
      folderName: folder.display_name,
      inserted,
      reindexed,
      unchanged: plan.unchangedCount,
      missing: plan.missingUris.length,
      skipped: plan.skippedCount,
      totalIndexed,
      error: null,
    };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : 'Folder scan failed';
    const friendlyMessage = /SecurityException|permission/i.test(rawMessage)
      ? 'Folder permission was revoked by Android. Remove and re-add this folder to restore access.'
      : rawMessage;

    await engine.repos.watchedFolders.updateScanStats(folder.id, {
      last_scanned_at: new Date().toISOString(),
      file_count: folder.file_count,
      last_error: friendlyMessage,
    });

    onProgress?.({
      folderId: folder.id,
      folderName: folder.display_name,
      phase: 'error',
      processed: 0,
      total: 0,
    });

    return {
      folderId: folder.id,
      folderName: folder.display_name,
      inserted: 0,
      reindexed: 0,
      unchanged: 0,
      missing: 0,
      skipped: 0,
      totalIndexed: folder.file_count,
      error: friendlyMessage,
    };
  }
}

/**
 * Scans all enabled watched folders sequentially under an in-memory lock
 * so foreground and WorkManager background scans never overlap.
 */
export async function scanAllEnabledFolders(
  engine: NexusEngine,
  onProgress?: (update: ScanProgressUpdate) => void,
): Promise<FolderScanReport[]> {
  if (!NexusSaf.isNativeAvailable) {
    return [];
  }
  if (activeScanMutex) {
    return activeScanMutex;
  }

  const run = (async (): Promise<FolderScanReport[]> => {
    const folders = await engine.repos.watchedFolders.list(true);
    const reports: FolderScanReport[] = [];
    for (const folder of folders) {
      const report = await scanSingleWatchedFolder(engine, folder, onProgress);
      reports.push(report);
    }
    return reports;
  })();

  activeScanMutex = run;
  try {
    return await run;
  } finally {
    activeScanMutex = null;
  }
}
