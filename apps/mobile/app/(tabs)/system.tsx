import type { SearchResult, WatchedFolder } from '@nexus/core-schema';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  FolderPlus,
  HardDriveDownload,
  HardDriveUpload,
  RefreshCw,
  Trash2,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { NexusSaf } from '../../modules/nexus-saf/src';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CommandBarPill } from '../../src/components/CommandBarPill';
import { IntelligenceSettingsCard } from '../../src/components/IntelligenceSettingsCard';
import { MobileAutomationsCard } from '../../src/components/MobileAutomationsCard';
import { MobileLanSyncCard } from '../../src/components/MobileLanSyncCard';
import { DIAGNOSTICS_QUERY_KEY, useDiagnostics } from '../../src/hooks/useDiagnostics';
import { nexusQueryKeys, useContexts } from '../../src/hooks/useNexusData';
import {
  applyBackupRestore,
  ATTACHMENT_WARNING_THRESHOLD_BYTES,
  estimateLocalAttachmentsBytes,
  exportPortableBackupZip,
  pickAndPreviewBackupZip,
  type BackupPreviewResult,
} from '../../src/services/backupService';
import {
  pickAndRegisterWatchedFolder,
  removeWatchedFolder,
  scanAllEnabledFolders,
  scanSingleWatchedFolder,
  type ScanProgressUpdate,
} from '../../src/services/safIndexingService';
import { useNexusStore } from '../../src/store/useNexusStore';
import { theme } from '../../src/theme';
import { COMMAND_BAR_CLEARANCE } from '../../src/theme/tokens';

const WATCHED_FOLDERS_QUERY_KEY = ['nexus', 'watched-folders'] as const;

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface LiveCheckResult {
  createdItemId: string;
  queryToken: string;
  matchedCount: number;
  topMatch: SearchResult | null;
  writeLatencyMs: number;
  searchLatencyMs: number;
  totalLatencyMs: number;
}

function TelemetryRow({
  label,
  value,
  tone = 'default',
}: {
  label: string;
  value: string;
  tone?: 'default' | 'success' | 'warning';
}) {
  const valueColor =
    tone === 'success'
      ? theme.success
      : tone === 'warning'
        ? theme.warning
        : theme.textPrimary;

  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, { color: valueColor }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

export default function SystemScreen() {
  const insets = useSafeAreaInsets();
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();
  const { data, isLoading, refetch } = useDiagnostics();
  const { data: contexts = [] } = useContexts();

  const watchedFoldersQuery = useQuery<WatchedFolder[]>({
    queryKey: WATCHED_FOLDERS_QUERY_KEY,
    queryFn: async () => {
      if (!engine) return [];
      return engine.repos.watchedFolders.list(false);
    },
    enabled: Boolean(engine),
  });
  const watchedFolders = watchedFoldersQuery.data ?? [];

  // Diagnostics state
  const [busy, setBusy] = useState(false);
  const [checkResult, setCheckResult] = useState<LiveCheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  // Backup state
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<BackupPreviewResult | null>(null);

  // Watched Folders state
  const [folderBusy, setFolderBusy] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgressUpdate | null>(null);
  const [folderNotice, setFolderNotice] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);

  const attachmentEstimate = useMemo(() => estimateLocalAttachmentsBytes(), [data?.itemCount]);
  const showLargeAttachmentsWarning =
    includeAttachments && attachmentEstimate.totalBytes > ATTACHMENT_WARNING_THRESHOLD_BYTES;

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
      queryClient.invalidateQueries({ queryKey: WATCHED_FOLDERS_QUERY_KEY }),
    ]);
  };

  // --- Phase 1A Live Write + FTS5 Check ---
  const handleRunLiveCheck = async () => {
    if (!engine || busy) return;
    setBusy(true);
    setCheckError(null);

    try {
      const token = `nexusprobe${Date.now().toString(36)}`;
      const t0 = nowMs();

      const created = await engine.repos.items.create({
        type: 'note',
        title: `Engine Diagnostic Probe ${token}`,
        body_md: `Automated Phase 1A write + FTS5 BM25 verification payload (${token}).`,
        status: 'active',
        tags: ['diagnostic', 'fts5'],
      });

      const t1 = nowMs();
      const results = await engine.repos.search.search(token);
      const t2 = nowMs();

      setCheckResult({
        createdItemId: created.id,
        queryToken: token,
        matchedCount: results.length,
        topMatch: results[0] ?? null,
        writeLatencyMs: Number((t1 - t0).toFixed(2)),
        searchLatencyMs: Number((t2 - t1).toFixed(2)),
        totalLatencyMs: Number((t2 - t0).toFixed(2)),
      });

      await invalidateAll();
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'Live check failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCleanupTestItem = async () => {
    if (!engine || !checkResult || busy) return;
    setBusy(true);
    setCheckError(null);

    try {
      await engine.repos.items.softDelete(checkResult.createdItemId);
      setCheckResult(null);
      await invalidateAll();
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'Cleanup failed');
    } finally {
      setBusy(false);
    }
  };

  // --- Phase 1B-2 Portable Backup Export & Restore ---
  const handleExportBackup = async () => {
    if (!engine || backupBusy) return;
    setBackupBusy(true);
    setBackupError(null);
    setBackupMessage(null);

    try {
      const result = await exportPortableBackupZip(engine, { includeAttachments });
      setBackupMessage(
        `Exported ${result.fileName} (${formatBytes(result.byteSize)}, ${result.manifest.counts.items} items, ${result.manifest.counts.markdownFiles} Markdown files).`,
      );
      await invalidateAll();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Backup export failed');
    } finally {
      setBackupBusy(false);
    }
  };

  const handlePickBackup = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupError(null);
    setBackupMessage(null);

    try {
      const preview = await pickAndPreviewBackupZip();
      if (preview) {
        setPendingRestore(preview);
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Invalid backup archive');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleConfirmRestore = async (mode: 'merge' | 'replace') => {
    if (!engine || !pendingRestore || backupBusy) return;
    setBackupBusy(true);
    setBackupError(null);

    try {
      const summary = await applyBackupRestore(engine, pendingRestore.payload, mode);
      setPendingRestore(null);
      setBackupMessage(
        `Restored (${summary.mode}): ${summary.restoredItems} items, ${summary.restoredContexts} contexts, ${summary.restoredAttachments} attachments.`,
      );
      await invalidateAll();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Backup restore failed');
    } finally {
      setBackupBusy(false);
    }
  };

  // --- Phase 1C Watched Folders & SAF Indexing ---
  const handleAddWatchedFolder = async () => {
    if (!engine || folderBusy) return;
    setFolderBusy(true);
    setFolderError(null);
    setFolderNotice(null);

    try {
      const created = await pickAndRegisterWatchedFolder(engine);
      if (!created) return;
      await invalidateAll();
      const report = await scanSingleWatchedFolder(engine, created, setScanProgress);
      setScanProgress(null);
      if (report.error) {
        setFolderError(report.error);
      } else {
        setFolderNotice(
          `Added & scanned ${report.folderName}: +${report.inserted} new, ${report.reindexed} updated.`,
        );
      }
      await invalidateAll();
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'Unable to add watched folder');
    } finally {
      setScanProgress(null);
      setFolderBusy(false);
    }
  };

  const handleScanAllFolders = async () => {
    if (!engine || folderBusy) return;
    setFolderBusy(true);
    setFolderError(null);
    setFolderNotice(null);

    try {
      const reports = await scanAllEnabledFolders(engine, setScanProgress);
      const inserted = reports.reduce((acc, r) => acc + r.inserted, 0);
      const reindexed = reports.reduce((acc, r) => acc + r.reindexed, 0);
      const errors = reports.filter((r) => r.error);
      if (errors.length > 0) {
        setFolderError(errors.map((e) => `${e.folderName}: ${e.error}`).join('\n'));
      } else {
        setFolderNotice(
          `Scanned ${reports.length} folder(s): +${inserted} new, ${reindexed} updated.`,
        );
      }
      await invalidateAll();
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'Folder scan failed');
    } finally {
      setScanProgress(null);
      setFolderBusy(false);
    }
  };

  const handleScanSingle = async (folder: WatchedFolder) => {
    if (!engine || folderBusy) return;
    setFolderBusy(true);
    setFolderError(null);
    setFolderNotice(null);

    try {
      const report = await scanSingleWatchedFolder(engine, folder, setScanProgress);
      if (report.error) {
        setFolderError(report.error);
      } else {
        setFolderNotice(
          `Scanned ${report.folderName}: +${report.inserted} new, ${report.reindexed} updated, ${report.unchanged} unchanged.`,
        );
      }
      await invalidateAll();
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'Folder scan failed');
    } finally {
      setScanProgress(null);
      setFolderBusy(false);
    }
  };

  const handleToggleFolderEnabled = async (folder: WatchedFolder, enabled: boolean) => {
    if (!engine) return;
    await engine.repos.watchedFolders.setEnabled(folder.id, enabled);
    await invalidateAll();
  };

  const handleCycleAutoContext = async (folder: WatchedFolder) => {
    if (!engine || contexts.length === 0) return;
    const currentIdx = folder.auto_context_id
      ? contexts.findIndex((c) => c.id === folder.auto_context_id)
      : -1;
    const nextCtx =
      currentIdx === -1
        ? contexts[0]
        : currentIdx + 1 < contexts.length
          ? contexts[currentIdx + 1]
          : null;
    await engine.repos.watchedFolders.setAutoContext(folder.id, nextCtx ? nextCtx.id : null);
    await invalidateAll();
  };

  const handleRemoveFolder = (folder: WatchedFolder) => {
    if (!engine) return;
    Alert.alert(
      'Remove Watched Folder',
      `Stop watching "${folder.display_name}"? Already-indexed items remain in your Vault.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            void removeWatchedFolder(engine, folder).then(() => invalidateAll());
          },
        },
      ],
    );
  };

  return (
    <View style={styles.screen}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.content, { paddingBottom: COMMAND_BAR_CLEARANCE + insets.bottom }]}
        showsVerticalScrollIndicator={false}
      >
        {/* 1. Core Engine Diagnostics (Phase 1A preserved) */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.eyebrow}>CORE ENGINE DIAGNOSTICS</Text>
            <Pressable
              style={styles.refreshChip}
              onPress={() => void refetch()}
              disabled={isLoading}
            >
              <Text style={styles.refreshChipText}>Refresh</Text>
            </Pressable>
          </View>

          {isLoading || !data ? (
            <ActivityIndicator size="small" color={theme.accent} style={{ marginVertical: 16 }} />
          ) : (
            <View style={styles.telemetryList}>
              <TelemetryRow label="SQLite Version" value={data.sqliteVersion} />
              <TelemetryRow
                label="SQLCipher"
                value={
                  data.sqlCipherActive
                    ? `ACTIVE (${data.sqlCipherVersion ?? 'enabled'})`
                    : 'INACTIVE (Dev Build required)'
                }
                tone={data.sqlCipherActive ? 'success' : 'warning'}
              />
              <TelemetryRow
                label="FTS5 Engine"
                value={data.fts5Active ? 'ENABLED (porter unicode61)' : 'DISABLED'}
                tone={data.fts5Active ? 'success' : 'warning'}
              />
              <TelemetryRow label="Schema Version" value={`v${data.schemaVersion}`} />
              <TelemetryRow label="Device ID" value={data.deviceId} />
              <TelemetryRow label="Total Active Items" value={String(data.itemCount)} />
              <TelemetryRow label="Change Journal Rows" value={String(data.journalCount)} />
              <TelemetryRow label="Latest HLC" value={data.latestHlc ?? 'none'} />
            </View>
          )}
        </View>

        {/* 1B. Intelligence, Personal Memory & Outbound Audit (Phase 3A) */}
        <MobileAutomationsCard />

        <MobileLanSyncCard />

        <IntelligenceSettingsCard />

        {/* 2. Watched Folders & SAF File Indexing (Phase 1C) */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.eyebrow}>WATCHED FOLDERS &amp; FILE INDEXING</Text>
            {NexusSaf.isNativeAvailable && watchedFolders.length > 0 ? (
              <Pressable
                style={[styles.refreshChip, folderBusy && styles.buttonDisabled]}
                onPress={() => void handleScanAllFolders()}
                disabled={folderBusy}
              >
                <Text style={styles.refreshChipText}>
                  {folderBusy ? 'Scanning...' : 'Scan All'}
                </Text>
              </Pressable>
            ) : null}
          </View>

          <Text style={styles.description}>
            Index Android folders via Storage Access Framework. PDFs and text files are extracted
            locally into FTS5 without copying or uploading originals.
          </Text>

          {!NexusSaf.isNativeAvailable ? (
            <View style={styles.warningBox}>
              <AlertTriangle size={15} color={theme.warning} />
              <Text style={styles.warningText}>
                The installed APK predates or lacks the compiled NexusSaf module. One Dev Client APK rebuild unlocks Android SAF folder access, PDFBox extraction, and the Quick Settings capture tile.
              </Text>
            </View>
          ) : null}

          <Pressable
            style={[
              styles.primaryButton,
              styles.iconButtonRow,
              (!NexusSaf.isNativeAvailable || folderBusy) && styles.buttonDisabled,
            ]}
            onPress={() => void handleAddWatchedFolder()}
            disabled={!NexusSaf.isNativeAvailable || folderBusy}
          >
            <FolderPlus size={16} color={theme.textPrimary} />
            <Text style={styles.primaryButtonText}>Add Android Folder (SAF)</Text>
          </Pressable>

          {scanProgress ? (
            <View style={styles.progressBox}>
              <ActivityIndicator size="small" color={theme.accent} />
              <View style={{ flex: 1 }}>
                <Text style={styles.progressTitle}>
                  {scanProgress.phase === 'listing'
                    ? `Scanning ${scanProgress.folderName}...`
                    : `Indexing ${scanProgress.folderName} (${scanProgress.processed}/${scanProgress.total})`}
                </Text>
                {scanProgress.currentFile ? (
                  <Text style={styles.progressSub} numberOfLines={1}>
                    {scanProgress.currentFile}
                  </Text>
                ) : null}
              </View>
            </View>
          ) : null}

          {folderNotice ? (
            <View style={styles.successBox}>
              <Text style={styles.successText}>{folderNotice}</Text>
            </View>
          ) : null}

          {folderError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{folderError}</Text>
            </View>
          ) : null}

          {watchedFolders.length === 0 ? (
            <Text style={styles.emptyHint}>No watched folders configured yet.</Text>
          ) : (
            <View style={styles.folderList}>
              {watchedFolders.map((folder) => {
                const autoCtx = folder.auto_context_id
                  ? contexts.find((c) => c.id === folder.auto_context_id)
                  : null;
                return (
                  <View key={folder.id} style={styles.folderItem}>
                    <View style={styles.folderTopRow}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.folderName} numberOfLines={1}>
                          {folder.display_name}
                        </Text>
                        <Text style={styles.folderMeta}>
                          {folder.file_count} indexed • Last scan:{' '}
                          {formatShortDate(folder.last_scanned_at)}
                        </Text>
                      </View>
                      <Switch
                        value={folder.enabled}
                        onValueChange={(val) => void handleToggleFolderEnabled(folder, val)}
                        trackColor={{ false: theme.border, true: theme.accent }}
                        thumbColor={theme.textPrimary}
                      />
                    </View>

                    {folder.last_error ? (
                      <Text style={styles.folderErrorText}>{folder.last_error}</Text>
                    ) : null}

                    <View style={styles.folderActions}>
                      {contexts.length > 0 ? (
                        <Pressable
                          style={styles.smallChip}
                          onPress={() => void handleCycleAutoContext(folder)}
                        >
                          <Text style={styles.smallChipText}>
                            {autoCtx ? `Auto: @${autoCtx.slug}` : 'Auto-Context: None'}
                          </Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        style={[
                          styles.smallChip,
                          (!NexusSaf.isNativeAvailable || folderBusy) && styles.buttonDisabled,
                        ]}
                        onPress={() => void handleScanSingle(folder)}
                        disabled={!NexusSaf.isNativeAvailable || folderBusy}
                      >
                        <RefreshCw size={12} color={theme.textSecondary} />
                        <Text style={styles.smallChipText}>Scan Now</Text>
                      </Pressable>
                      <Pressable
                        style={styles.smallChipDanger}
                        onPress={() => handleRemoveFolder(folder)}
                      >
                        <Trash2 size={12} color={theme.danger} />
                        <Text style={styles.smallChipDangerText}>Remove</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* 3. Data Ownership & Portable Backup (Phase 1B-2) */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.eyebrow}>DATA OWNERSHIP &amp; PORTABLE BACKUP</Text>
            <Archive size={15} color={theme.accent} />
          </View>
          <Text style={styles.description}>
            Export a human-readable ZIP containing Markdown files (with YAML frontmatter), full
            SQLite JSON state, and optional attachments. Encryption keys are never exported.
          </Text>

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleLabel}>Include local attachments</Text>
              <Text style={styles.toggleSub}>
                {attachmentEstimate.fileCount} local file(s) •{' '}
                {formatBytes(attachmentEstimate.totalBytes)}
              </Text>
            </View>
            <Switch
              value={includeAttachments}
              onValueChange={setIncludeAttachments}
              trackColor={{ false: theme.border, true: theme.accent }}
              thumbColor={theme.textPrimary}
            />
          </View>

          {showLargeAttachmentsWarning ? (
            <View style={styles.warningBox}>
              <AlertTriangle size={15} color={theme.warning} />
              <Text style={styles.warningText}>
                Local attachments exceed 50 MB ({formatBytes(attachmentEstimate.totalBytes)}).
                Exporting may take longer and use additional temporary storage.
              </Text>
            </View>
          ) : null}

          <View style={styles.buttonGroup}>
            <Pressable
              style={[styles.primaryButton, styles.iconButtonRow, backupBusy && styles.buttonDisabled]}
              onPress={() => void handleExportBackup()}
              disabled={backupBusy}
            >
              <HardDriveUpload size={16} color={theme.textPrimary} />
              <Text style={styles.primaryButtonText}>
                {backupBusy ? 'Working...' : 'Export Portable Backup (.zip)'}
              </Text>
            </Pressable>

            <Pressable
              style={[
                styles.secondaryButton,
                styles.iconButtonRow,
                backupBusy && styles.buttonDisabled,
              ]}
              onPress={() => void handlePickBackup()}
              disabled={backupBusy}
            >
              <HardDriveDownload size={16} color={theme.textPrimary} />
              <Text style={styles.secondaryButtonText}>Restore from Backup (.zip)</Text>
            </Pressable>
          </View>

          {pendingRestore ? (
            <View style={styles.restorePreviewBox}>
              <Text style={styles.eyebrow}>BACKUP MANIFEST PREVIEW</Text>
              <TelemetryRow label="Archive" value={pendingRestore.fileName} />
              <TelemetryRow label="Archive Size" value={formatBytes(pendingRestore.byteSize)} />
              <TelemetryRow
                label="Schema"
                value={`v${pendingRestore.payload.manifest.schemaVersion}`}
              />
              <TelemetryRow
                label="Exported"
                value={formatShortDate(pendingRestore.payload.manifest.exportedAt)}
              />
              <TelemetryRow
                label="Contents"
                value={`${pendingRestore.payload.manifest.counts.items} items · ${pendingRestore.payload.manifest.counts.contexts} contexts`}
              />
              <View style={styles.restoreActionRow}>
                <Pressable
                  style={[styles.primaryButton, { flex: 1 }]}
                  onPress={() => void handleConfirmRestore('merge')}
                  disabled={backupBusy}
                >
                  <Text style={styles.primaryButtonText}>Merge Restore</Text>
                </Pressable>
                <Pressable
                  style={[styles.secondaryButton, { flex: 1 }]}
                  onPress={() => setPendingRestore(null)}
                  disabled={backupBusy}
                >
                  <Text style={styles.secondaryButtonText}>Cancel</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {backupMessage ? (
            <View style={styles.successBox}>
              <Text style={styles.successText}>{backupMessage}</Text>
            </View>
          ) : null}

          {backupError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{backupError}</Text>
            </View>
          ) : null}
        </View>

        {/* 4. Live Write + FTS5 Verification (Phase 1A preserved) */}
        <View style={styles.card}>
          <Text style={styles.eyebrow}>LIVE WRITE + FTS5 VERIFICATION</Text>
          <Text style={styles.description}>
            Inserts a real polymorphic Item inside a transaction, updates items_fts + change_journal
            + activity_log, and queries it via BM25 SearchRepository.
          </Text>

          <View style={styles.buttonGroup}>
            <Pressable
              style={[styles.primaryButton, busy && styles.buttonDisabled]}
              onPress={() => void handleRunLiveCheck()}
              disabled={busy}
            >
              <Text style={styles.primaryButtonText}>
                {busy ? 'Running Check...' : 'Run Live Write + FTS5 Search Check'}
              </Text>
            </Pressable>

            {checkResult ? (
              <Pressable
                style={[styles.secondaryButton, busy && styles.buttonDisabled]}
                onPress={() => void handleCleanupTestItem()}
                disabled={busy}
              >
                <Text style={styles.secondaryButtonText}>Clean Up Test Item</Text>
              </Pressable>
            ) : null}
          </View>

          {checkError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{checkError}</Text>
            </View>
          ) : null}

          {checkResult ? (
            <View style={styles.resultBox}>
              <TelemetryRow label="Item ULID" value={checkResult.createdItemId} />
              <TelemetryRow
                label="Matched Rows"
                value={String(checkResult.matchedCount)}
                tone="success"
              />
              <TelemetryRow label="Write Latency" value={`${checkResult.writeLatencyMs} ms`} />
              <TelemetryRow label="FTS5 Search Latency" value={`${checkResult.searchLatencyMs} ms`} />
              <TelemetryRow label="Total Round-Trip" value={`${checkResult.totalLatencyMs} ms`} />
              {checkResult.topMatch ? (
                <View style={styles.snippetBox}>
                  <Text style={styles.snippetLabel}>
                    TOP BM25 MATCH (RANK {checkResult.topMatch.rank.toFixed(3)})
                  </Text>
                  <Text style={styles.snippetTitle}>{checkResult.topMatch.item.title}</Text>
                  <Text style={styles.snippetText}>{checkResult.topMatch.snippet}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <CommandBarPill />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.bg,
  },
  container: {
    flex: 1,
    backgroundColor: theme.bg,
  },
  content: {
    padding: 16,
    gap: 16,
    paddingBottom: COMMAND_BAR_CLEARANCE,
  },
  card: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 18,
    gap: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  eyebrow: {
    color: theme.accent,
    fontFamily: theme.monoFont,
    fontSize: 11,
    letterSpacing: 1.2,
  },
  refreshChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.bg,
  },
  refreshChipText: {
    color: theme.textSecondary,
    fontSize: 12,
    fontWeight: '500',
  },
  telemetryList: {
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 4,
    borderBottomColor: theme.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLabel: {
    color: theme.textSecondary,
    fontSize: 13,
  },
  rowValue: {
    flexShrink: 1,
    textAlign: 'right',
    fontFamily: theme.monoFont,
    fontSize: 12,
  },
  description: {
    color: theme.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  buttonGroup: {
    gap: 10,
  },
  iconButtonRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  primaryButton: {
    backgroundColor: theme.accent,
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  primaryButtonText: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  secondaryButton: {
    backgroundColor: theme.bg,
    borderColor: theme.borderStrong,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 11,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  secondaryButtonText: {
    color: theme.textPrimary,
    fontSize: 13,
    fontWeight: '500',
  },
  buttonDisabled: {
    opacity: 0.55,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 6,
  },
  toggleLabel: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '500',
  },
  toggleSub: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
    marginTop: 2,
  },
  warningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderColor: theme.warning,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  warningText: {
    flex: 1,
    color: theme.warning,
    fontSize: 12,
    lineHeight: 17,
  },
  successBox: {
    backgroundColor: 'rgba(34, 197, 94, 0.12)',
    borderColor: theme.success,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  successText: {
    color: theme.success,
    fontFamily: theme.monoFont,
    fontSize: 12,
    lineHeight: 17,
  },
  errorBox: {
    backgroundColor: theme.dangerDim,
    borderRadius: 8,
    padding: 12,
  },
  errorText: {
    color: theme.danger,
    fontFamily: theme.monoFont,
    fontSize: 12,
  },
  progressBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: theme.bg,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  progressTitle: {
    color: theme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  progressSub: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
    marginTop: 2,
  },
  emptyHint: {
    color: theme.textSecondary,
    fontSize: 12,
    fontStyle: 'italic',
  },
  folderList: {
    gap: 10,
  },
  folderItem: {
    backgroundColor: theme.bg,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 10,
  },
  folderTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  folderName: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  folderMeta: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
  },
  folderErrorText: {
    color: theme.danger,
    fontFamily: theme.monoFont,
    fontSize: 11,
    lineHeight: 16,
  },
  folderActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  smallChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
  },
  smallChipText: {
    color: theme.textSecondary,
    fontSize: 12,
    fontWeight: '500',
  },
  smallChipDanger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: theme.dangerDim,
  },
  smallChipDangerText: {
    color: theme.danger,
    fontSize: 12,
    fontWeight: '500',
  },
  restorePreviewBox: {
    backgroundColor: theme.bg,
    borderColor: theme.accent,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  restoreActionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  resultBox: {
    backgroundColor: theme.bg,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    gap: 8,
  },
  snippetBox: {
    marginTop: 6,
    paddingTop: 8,
    borderTopColor: theme.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  snippetLabel: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 10,
    letterSpacing: 0.8,
  },
  snippetTitle: {
    color: theme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  snippetText: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 12,
    lineHeight: 17,
  },
});
