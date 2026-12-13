import {
  buildNexusBackupArchive,
  exportDatabaseSnapshot,
  parseNexusBackupArchive,
  restoreBackupSnapshot,
  type RestoreSummary,
  type ValidatedBackupPayload,
} from '@nexus/core-engine';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeFile } from '@tauri-apps/plugin-fs';
import { broadcastDataChanged, type CompanionEngine } from '../db/bootstrap';

export interface ExportBackupResult {
  savedPath: string;
  sizeBytes: number;
  itemCount: number;
  contextCount: number;
}

export async function exportCompanionBackupZip(
  engine: CompanionEngine,
): Promise<ExportBackupResult | null> {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const destination = await save({
    title: 'Export NEXUS Portable Backup (.zip)',
    defaultPath: `nexus-backup-${dateStamp}.zip`,
    filters: [{ name: 'NEXUS Backup Archive', extensions: ['zip'] }],
  });

  if (!destination) return null;

  const snapshot = await exportDatabaseSnapshot(
    engine.driver,
    engine.deviceId,
    engine.schemaVersion,
  );
  const zipBytes = buildNexusBackupArchive(snapshot);
  await writeFile(destination, zipBytes);

  return {
    savedPath: destination,
    sizeBytes: zipBytes.byteLength,
    itemCount: snapshot.data.items.length,
    contextCount: snapshot.data.contexts.length,
  };
}

export async function pickAndValidateBackupZip(): Promise<{
  path: string;
  payload: ValidatedBackupPayload;
} | null> {
  const selected = await open({
    title: 'Select NEXUS Backup (.zip) from Android or Windows',
    multiple: false,
    directory: false,
    filters: [{ name: 'NEXUS Backup Archive', extensions: ['zip'] }],
  });

  if (!selected || Array.isArray(selected)) return null;

  const bytes = await readFile(selected);
  const payload = parseNexusBackupArchive(bytes);
  return { path: selected, payload };
}

export async function applyCompanionBackupRestore(
  engine: CompanionEngine,
  payload: ValidatedBackupPayload,
  mode: 'merge' | 'replace' = 'merge',
): Promise<RestoreSummary> {
  const summary = await restoreBackupSnapshot(engine.driver, engine.repos, payload, mode);
  await broadcastDataChanged('backup_restore');
  return summary;
}
