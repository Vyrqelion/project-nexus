import { keyFingerprint } from '@nexus/core-engine';
import type { SyncPeerDevice, SyncRunEntry } from '@nexus/core-schema';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Laptop,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wifi,
} from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { nexusQueryKeys } from '../hooks/useNexusData';
import {
  getLastSyncTelemetry,
  getOfflinePendingCount,
  syncAllPairedPeers,
  type SyncPerformanceTelemetry,
} from '../services/lanSyncService';
import { useNexusStore } from '../store/useNexusStore';
import { theme } from '../theme';
import { formatRelativeTime } from '../utils/formatters';

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function MobileLanSyncCard() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);

  const [syncing, setSyncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<SyncPerformanceTelemetry | null>(() =>
    getLastSyncTelemetry(),
  );

  const { data: peers = [] } = useQuery<SyncPeerDevice[]>({
    queryKey: [...nexusQueryKeys.all, 'sync-peers'],
    enabled: Boolean(engine),
    queryFn: () => engine!.repos.devices.listActivePeers(),
  });

  const { data: pendingCount = 0 } = useQuery<number>({
    queryKey: [...nexusQueryKeys.all, 'sync-pending'],
    enabled: Boolean(engine),
    queryFn: () => getOfflinePendingCount(engine!),
  });

  const { data: syncRuns = [] } = useQuery<SyncRunEntry[]>({
    queryKey: [...nexusQueryKeys.all, 'sync-runs'],
    enabled: Boolean(engine),
    queryFn: () => engine!.repos.syncRuns.listRecent(6),
  });

  const { data: conflictCount = 0 } = useQuery<number>({
    queryKey: [...nexusQueryKeys.all, 'sync-conflict-count'],
    enabled: Boolean(engine),
    queryFn: async () => {
      if (!engine) return 0;
      const row = await engine.driver.getFirst<{ count: number }>(
        `SELECT COUNT(*) AS count FROM items i
         INNER JOIN item_tags it ON it.item_id = i.id
         INNER JOIN tags t ON t.id = it.tag_id
         WHERE t.name = 'sync-conflict' AND i.deleted_at IS NULL`,
      );
      return Number(row?.count ?? 0);
    },
  });

  const handleSyncNow = async () => {
    if (!engine) return;
    setSyncing(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const results = await syncAllPairedPeers(engine);
      setTelemetry(getLastSyncTelemetry());
      await queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all });
      if (results.length === 0) {
        setStatusMsg('No paired desktop yet. Tap Pair Device to connect.');
      } else {
        const pushed = results.reduce((sum, r) => sum + r.pushedCount, 0);
        const pulled = results.reduce((sum, r) => sum + r.pulledCount, 0);
        const conflicts = results.reduce((sum, r) => sum + r.conflictsCount, 0);
        setStatusMsg(
          `Synced with ${results.length} device${results.length === 1 ? '' : 's'}: pushed ${pushed}, pulled ${pulled}${conflicts > 0 ? `, ${conflicts} conflict copy` : ''}.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleRevoke = async (peer: SyncPeerDevice) => {
    if (!engine) return;
    await engine.repos.devices.revokePeer(peer.id);
    await queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all });
    setStatusMsg(`Revoked ${peer.name}.`);
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.titleGroup}>
          <Wifi size={16} color={peers.length > 0 ? '#22C55E' : theme.accent} />
          <Text style={styles.sectionTitle}>Devices &amp; LAN Sync</Text>
        </View>
        {peers.length > 0 && (
          <View style={styles.queueBadge}>
            <Text style={styles.queueBadgeText}>
              {pendingCount} pending
            </Text>
          </View>
        )}
      </View>

      <Text style={styles.desc}>
        Encrypted local Wi-Fi sync with Windows Companion · Android is Primary Source of Truth · Auto-syncs attachments ≤ 2 MB.
      </Text>

      <View style={styles.actionRow}>
        <Pressable
          style={[styles.primaryBtn, (syncing || peers.length === 0) && styles.btnDisabled]}
          disabled={syncing || peers.length === 0}
          onPress={() => void handleSyncNow()}
        >
          {syncing ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <>
              <RefreshCw size={14} color="#FFFFFF" />
              <Text style={styles.primaryBtnText}>Sync Now</Text>
            </>
          )}
        </Pressable>

        <Pressable style={styles.secondaryBtn} onPress={() => router.push('/pair')}>
          <QrCode size={14} color={theme.textPrimary} />
          <Text style={styles.secondaryBtnText}>Pair Device</Text>
        </Pressable>
      </View>

      {conflictCount > 0 && (
        <Pressable style={styles.conflictBanner} onPress={() => router.push('/conflicts')}>
          <AlertTriangle size={16} color="#FBBF24" />
          <Text style={styles.conflictBannerText}>
            {conflictCount} Sync Conflict {conflictCount === 1 ? 'Copy' : 'Copies'} — Tap to Resolve
          </Text>
        </Pressable>
      )}

      {statusMsg && <Text style={styles.successText}>{statusMsg}</Text>}
      {errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}

      {telemetry && (
        <View style={styles.telemetryBox}>
          <View style={styles.titleGroup}>
            <Activity size={12} color="#818CF8" />
            <Text style={styles.telemetryTitle}>
              LAST SYNC TELEMETRY ({formatBytesCompact(telemetry.payloadBytes)})
            </Text>
          </View>
          <Text style={styles.telemetryMono}>
            encrypt {telemetry.encryptMs}ms · net {telemetry.networkMs}ms · decrypt {telemetry.decryptMs}ms · db {telemetry.dbMergeMs}ms · att {telemetry.attachmentMs}ms
          </Text>
        </View>
      )}

      {peers.length === 0 ? (
        <Text style={styles.mutedText}>
          No Windows Companion paired yet. Open NEXUS on Windows → System → Pair New Device, then scan the QR with Samsung Camera or tap Pair Device above.
        </Text>
      ) : (
        <View style={styles.peerList}>
          {peers.map((peer) => (
            <View key={peer.id} style={styles.peerRow}>
              <Laptop size={16} color={theme.accent} />
              <View style={{ flex: 1 }}>
                <Text style={styles.peerName}>{peer.name}</Text>
                <Text style={styles.peerMeta}>
                  {peer.last_seen_ip}:{peer.last_seen_port}
                  {peer.ed25519_pub_b64 ? ` · ${keyFingerprint(peer.ed25519_pub_b64).slice(0, 9)}` : ''}
                </Text>
                <Text style={styles.peerMeta}>
                  {peer.last_sync_at
                    ? `Last sync ${formatRelativeTime(peer.last_sync_at)}`
                    : 'Paired · awaiting first sync'}
                </Text>
              </View>
              <Pressable style={styles.revokeBtn} onPress={() => void handleRevoke(peer)}>
                <Trash2 size={13} color={theme.danger} />
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {syncRuns.length > 0 && (
        <View style={styles.historyBlock}>
          <Text style={styles.historyLabel}>RECENT SYNC HISTORY</Text>
          {syncRuns.slice(0, 4).map((run) => (
            <View key={run.id} style={styles.historyRow}>
              <View style={styles.titleGroup}>
                {run.status === 'success' ? (
                  <CheckCircle2 size={12} color="#22C55E" />
                ) : (
                  <ShieldAlert size={12} color={theme.danger} />
                )}
                <Text style={styles.historyText} numberOfLines={1}>
                  {run.status === 'success'
                    ? `Pushed ${run.pushed_count} · Pulled ${run.pulled_count}${run.conflicts_count > 0 ? ` · ${run.conflicts_count} conflict` : ''}`
                    : run.error_text || 'Sync failed'}
                </Text>
              </View>
              <Text style={styles.historyTime}>{formatRelativeTime(run.started_at)}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    padding: 14,
    gap: 10,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  titleGroup: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  sectionTitle: { color: theme.textPrimary, fontSize: 15, fontWeight: '700' },
  queueBadge: {
    backgroundColor: 'rgba(99, 102, 241, 0.16)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  queueBadgeText: {
    color: '#A5B4FC',
    fontFamily: theme.monoFont,
    fontSize: 10.5,
    fontWeight: '600',
  },
  desc: { color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 },
  actionRow: { flexDirection: 'row', gap: 10 },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: theme.accent,
    borderRadius: 9,
    paddingVertical: 11,
  },
  btnDisabled: { opacity: 0.5 },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13.5 },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 9,
    paddingVertical: 11,
  },
  secondaryBtnText: { color: theme.textPrimary, fontWeight: '600', fontSize: 13.5 },
  conflictBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.4)',
    borderRadius: 8,
    padding: 10,
  },
  conflictBannerText: { color: '#FBBF24', fontWeight: '600', fontSize: 12.5, flex: 1 },
  successText: { color: '#86EFAC', fontSize: 12.5, lineHeight: 18 },
  errorText: { color: theme.danger, fontSize: 12.5, lineHeight: 18 },
  telemetryBox: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    padding: 9,
    gap: 4,
  },
  telemetryTitle: {
    color: '#A5B4FC',
    fontFamily: theme.monoFont,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  telemetryMono: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
    lineHeight: 16,
  },
  mutedText: { color: theme.textSecondary, fontSize: 12, lineHeight: 17 },
  peerList: { gap: 8 },
  peerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 9,
    padding: 10,
  },
  peerName: { color: theme.textPrimary, fontWeight: '600', fontSize: 13.5 },
  peerMeta: { color: theme.textSecondary, fontFamily: theme.monoFont, fontSize: 11 },
  revokeBtn: {
    padding: 8,
    borderRadius: 8,
    backgroundColor: theme.dangerDim,
  },
  historyBlock: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.border,
    gap: 6,
  },
  historyLabel: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 10,
    letterSpacing: 0.8,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  historyText: { color: theme.textPrimary, fontSize: 12, flexShrink: 1 },
  historyTime: { color: theme.textSecondary, fontFamily: theme.monoFont, fontSize: 10.5 },
});
