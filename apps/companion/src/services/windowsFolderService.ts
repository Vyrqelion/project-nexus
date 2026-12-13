import { emitCompanionAutomationEvent } from './automationRuntime';
import {
  normalizeExtractedText,
  planSafDelta,
  type ExistingSafIndexRecord,
  type ScannedSafEntry,
} from '@nexus/core-engine';
import type { WatchedFolder } from '@nexus/core-schema';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { broadcastDataChanged, type CompanionEngine } from '../db/bootstrap';

export interface ScannedLocalFile {
  path: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  lastModifiedMs: number;
  relativePath: string;
}

export interface ExtractedLocalFile {
  path: string;
  sha256: string;
  sizeBytes: number;
  extractedText: string | null;
  strategy: string;
}

export interface FolderScanSummary {
  folderId: string;
  displayName: string;
  scannedCount: number;
  addedCount: number;
  updatedCount: number;
  removedCount: number;
}

function folderDisplayName(folderPath: string): string {
  const normalized = folderPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized;
}

export async function pickAndAddWatchedFolder(
  engine: CompanionEngine,
  autoContextId: string | null = null,
): Promise<WatchedFolder | null> {
  const selected = await open({
    title: 'Select Windows Folder to Watch & Index',
    directory: true,
    multiple: false,
  });
  if (!selected || Array.isArray(selected)) return null;

  const existing = await engine.repos.watchedFolders.getByTreeUri(selected);
  if (existing) return existing;

  const created = await engine.repos.watchedFolders.create({
    tree_uri: selected,
    display_name: folderDisplayName(selected),
    auto_context_id: autoContextId,
  });
  await broadcastDataChanged('watched_folders');
  return created;
}

export async function scanWatchedWindowsFolder(
  engine: CompanionEngine,
  folder: WatchedFolder,
): Promise<FolderScanSummary> {
  try {
    const rawFiles = await invoke<ScannedLocalFile[]>('nexus_scan_folder', {
      path: folder.tree_uri,
      maxDepth: 8,
    });

    const scannedEntries: ScannedSafEntry[] = rawFiles.map((f) => ({
      uri: f.path,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      lastModifiedMs: f.lastModifiedMs,
      relativePath: f.relativePath,
    }));

    const existingRows = await engine.repos.items.listAttachmentsByWatchedFolder(folder.id);
    const existingMap = new Map<string, ExistingSafIndexRecord>();
    for (const r of existingRows) {
      if (!r.saf_uri) continue;
      existingMap.set(r.saf_uri, {
        itemId: r.item_id,
        safUri: r.saf_uri,
        byteSize: r.byte_size,
        lastModifiedMs: r.saf_last_modified,
      });
    }

    const delta = planSafDelta(scannedEntries, existingMap);
    let addedCount = 0;
    let updatedCount = 0;

    for (const file of delta.toInsert) {
      const extracted = await invoke<ExtractedLocalFile>('nexus_extract_local_file', {
        path: file.uri,
        maxChars: 40_000,
      });
      const cleanText = extracted.extractedText
        ? normalizeExtractedText(extracted.extractedText)
        : '';

      const createdItem = await engine.repos.items.create({
        type: 'file',
        title: file.name,
        body_md: cleanText
          ? `Indexed local file: \`${file.relativePath}\`\n\n${cleanText.slice(0, 600)}`
          : `Indexed local file: \`${file.relativePath}\``,
        extracted_text: cleanText,
        source_uri: file.uri,
        mime_type: file.mimeType,
        content_hash: extracted.sha256,
        tags: ['indexed-file', 'windows'],
      });

      if (folder.auto_context_id) {
        await engine.repos.edges.link({
          from_id: createdItem.id,
          to_id: folder.auto_context_id,
          relation_type: 'in_context',
        });
      }

      await engine.repos.items.upsertAttachment({
        item_id: createdItem.id,
        local_path: file.uri,
        saf_uri: file.uri,
        byte_size: file.sizeBytes,
        sha256: extracted.sha256,
        saf_last_modified: file.lastModifiedMs,
        watched_folder_id: folder.id,
      });
      addedCount += 1;
      emitCompanionAutomationEvent({
        type: 'file.indexed',
        itemId: createdItem.id,
        itemType: 'file',
        meta: { origin: 'system', depth: 0 },
      });
    }

    for (const file of delta.toReindex) {
      const existing = existingMap.get(file.uri);
      if (!existing) continue;
      const extracted = await invoke<ExtractedLocalFile>('nexus_extract_local_file', {
        path: file.uri,
        maxChars: 40_000,
      });
      const cleanText = extracted.extractedText
        ? normalizeExtractedText(extracted.extractedText)
        : '';

      await engine.repos.items.updateExtractedText(existing.itemId, cleanText);
      await engine.repos.items.upsertAttachment({
        item_id: existing.itemId,
        local_path: file.uri,
        saf_uri: file.uri,
        byte_size: file.sizeBytes,
        sha256: extracted.sha256,
        saf_last_modified: file.lastModifiedMs,
        watched_folder_id: folder.id,
      });
      updatedCount += 1;
    }

    let removedCount = 0;
    for (const missingUri of delta.missingUris) {
      const existing = existingMap.get(missingUri);
      if (existing) {
        await engine.repos.items.softDelete(existing.itemId);
        removedCount += 1;
      }
    }

    await engine.repos.watchedFolders.updateScanStats(folder.id, {
      file_count: scannedEntries.length,
      last_scanned_at: new Date().toISOString(),
      last_error: null,
    });
    await broadcastDataChanged('watched_folders');

    return {
      folderId: folder.id,
      displayName: folder.display_name,
      scannedCount: scannedEntries.length,
      addedCount,
      updatedCount,
      removedCount,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await engine.repos.watchedFolders.updateScanStats(folder.id, {
      file_count: folder.file_count,
      last_scanned_at: new Date().toISOString(),
      last_error: msg,
    });
    throw err;
  }
}
