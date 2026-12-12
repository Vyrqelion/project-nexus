import {
  buildNexusBackupArchive,
  exportDatabaseSnapshot,
  parseNexusBackupArchive,
  restoreBackupSnapshot,
  sanitizeFileName,
  type BackupAttachmentBinary,
  type BackupManifest,
  type RestoreSummary,
  type ValidatedBackupPayload,
} from '@nexus/core-engine';
import { getCurrentSchemaVersion } from '@nexus/core-schema';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { NexusEngine } from '../db/nexusClient';
import { ensureAttachmentsDirectory } from './shareIngestionService';

export const ATTACHMENT_WARNING_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MB

export interface BackupExportResult {
  fileUri: string;
  fileName: string;
  byteSize: number;
  manifest: BackupManifest;
  sharedViaSheet: boolean;
}

export interface BackupPreviewResult {
  fileName: string;
  byteSize: number;
  payload: ValidatedBackupPayload;
}

/**
 * Estimates the total size of local files stored in `nexus-attachments/`.
 */
export function estimateLocalAttachmentsBytes(): { totalBytes: number; fileCount: number } {
  try {
    const dir = ensureAttachmentsDirectory();
    const entries = dir.list();
    let totalBytes = 0;
    let fileCount = 0;
    for (const entry of entries) {
      if (entry instanceof File) {
        const info = entry.info();
        totalBytes += typeof info.size === 'number' ? info.size : 0;
        fileCount += 1;
      }
    }
    return { totalBytes, fileCount };
  } catch {
    return { totalBytes: 0, fileCount: 0 };
  }
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * Exports a portable, human-readable NEXUS `.zip` backup (Markdown + JSON + optional attachments)
 * without ever exporting SQLCipher encryption keys, then opens the Android Share Sheet.
 */
export async function exportPortableBackupZip(
  engine: NexusEngine,
  options: { includeAttachments: boolean },
): Promise<BackupExportResult> {
  const schemaVersion = await getCurrentSchemaVersion(engine.driver);
  const warnings: string[] = [];

  const snapshot = await exportDatabaseSnapshot(
    engine.driver,
    engine.deviceId,
    schemaVersion,
    warnings,
  );

  const attachmentBinaries: BackupAttachmentBinary[] = [];
  if (options.includeAttachments) {
    for (const att of snapshot.data.item_attachments) {
      if (!att.local_path) continue;
      try {
        const file = new File(att.local_path);
        if (!file.exists) {
          warnings.push(`Skipped missing attachment ${att.id}`);
          continue;
        }
        const bytes = await file.bytes();
        const rawName = att.local_path.split('/').pop() ?? `${att.id}.bin`;
        attachmentBinaries.push({
          id: att.id,
          fileName: sanitizeFileName(rawName, `${att.id}.bin`),
          bytes,
        });
      } catch {
        warnings.push(`Unable to read attachment ${att.id}`);
      }
    }
  }

  const zipBytes = buildNexusBackupArchive(snapshot, attachmentBinaries);
  const parsed = parseNexusBackupArchive(zipBytes);

  const fileName = `nexus-backup-${formatBackupTimestamp(new Date())}.zip`;
  const outFile = new File(Paths.cache, fileName);
  outFile.create({ intermediates: true, overwrite: true });
  await outFile.write(zipBytes);

  await engine.repos.activity.record({
    event_type: 'backup.exported',
    summary: `Exported portable backup (${parsed.manifest.counts.items} items, ${parsed.manifest.counts.markdownFiles} markdown files)`,
    metadata: {
      fileName,
      byteSize: zipBytes.byteLength,
      includeAttachments: options.includeAttachments,
      counts: parsed.manifest.counts,
    },
  });

  let sharedViaSheet = false;
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(outFile.uri, {
      mimeType: 'application/zip',
      dialogTitle: 'Export NEXUS Portable Backup',
    });
    sharedViaSheet = true;
  }

  return {
    fileUri: outFile.uri,
    fileName,
    byteSize: zipBytes.byteLength,
    manifest: parsed.manifest,
    sharedViaSheet,
  };
}

/**
 * Prompts the user to select a `.zip` backup file and validates its manifest and schema
 * before any database mutation occurs.
 */
export async function pickAndPreviewBackupZip(): Promise<BackupPreviewResult | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['application/zip', 'application/x-zip-compressed', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });

  if (result.canceled || !result.assets?.[0]) {
    return null;
  }

  const asset = result.assets[0];
  const file = new File(asset.uri);
  const zipBytes = await file.bytes();
  const payload = parseNexusBackupArchive(zipBytes);

  return {
    fileName: asset.name || 'nexus-backup.zip',
    byteSize: zipBytes.byteLength,
    payload,
  };
}

/**
 * Restores a validated backup payload (and any bundled attachments) atomically into SQLite.
 */
export async function applyBackupRestore(
  engine: NexusEngine,
  payload: ValidatedBackupPayload,
  mode: 'merge' | 'replace' = 'merge',
): Promise<RestoreSummary> {
  // Write bundled attachment binaries back into persistent local storage first
  const attachmentsDir = ensureAttachmentsDirectory();
  const restoredPathByAttId = new Map<string, string>();

  for (const [entryPath, bytes] of Object.entries(payload.attachmentBinaries)) {
    const baseName = entryPath.replace(/^attachments\//, '');
    const dashIndex = baseName.indexOf('-');
    const attId = dashIndex > 0 ? baseName.slice(0, dashIndex) : baseName;
    const safeName = sanitizeFileName(baseName, `${attId}.bin`);
    const dest = new File(attachmentsDir, safeName);
    dest.create({ intermediates: true, overwrite: true });
    await dest.write(bytes);
    restoredPathByAttId.set(attId, dest.uri);
  }

  // Update attachment local_path entries to point to restored local URIs on this device
  const adjustedPayload: ValidatedBackupPayload = {
    ...payload,
    data: {
      ...payload.data,
      item_attachments: payload.data.item_attachments.map((att) => ({
        ...att,
        local_path: restoredPathByAttId.get(att.id) ?? att.local_path,
      })),
    },
  };

  return restoreBackupSnapshot(engine.driver, engine.repos, adjustedPayload, mode);
}
