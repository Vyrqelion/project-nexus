import { keyFingerprint } from '@nexus/core-engine';
import type { Item, SyncPeerDevice, SyncRunEntry } from '@nexus/core-schema';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertTriangle,
  CheckCircle2,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { broadcastDataChanged, useCompanionStore } from '../db/bootstrap';
import { COMPANION_KEYS } from '../hooks/useCompanionData';

export interface SyncServerStatus {
  running: boolean;
  enabled: boolean;
  port: number;
  ip: string;
  deviceId: string;
  deviceName: string;
  ed25519PubB64: string;
  x25519PubB64: string;
  pairingActive: boolean;
  pairingToken: string | null;
  pairingExpiresAtMs: number | null;
  pairingUri: string | null;
}

export function LanSyncPanel() {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();

  const [status, setStatus] = useState<SyncServerStatus | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [countdownSec, setCountdownSec] = useState<number>(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const { data: peers = [] } = useQuery<SyncPeerDevice[]>({
    queryKey: [...COMPANION_KEYS.all, 'sync-peers'],
    enabled: Boolean(engine),
    queryFn: () => engine!.repos.devices.listActivePeers(),
  });

  const { data: syncRuns = [] } = useQuery<SyncRunEntry[]>({
    queryKey: [...COMPANION_KEYS.all, 'sync-runs'],
    enabled: Boolean(engine),
    queryFn: () => engine!.repos.syncRuns.listRecent(10),
  });

  const { data: conflictItems = [] } = useQuery<Item[]>({
    queryKey: [...COMPANION_KEYS.all, 'sync-conflicts'],
    enabled: Boolean(engine),
    queryFn: async () => {
      if (!engine) return [];
      const rows = (await engine.driver.getAll(
        `SELECT i.* FROM items i
         INNER JOIN item_tags it ON it.item_id = i.id
         INNER JOIN tags t ON t.id = it.tag_id
         WHERE t.name = 'sync-conflict' AND i.deleted_at IS NULL
         ORDER BY i.updated_at DESC`)) as unknown as Item[];
      return rows;
    },
  });

  const refreshStatus = async () => {
    try {
      const s = await invoke<SyncServerStatus>('nexus_sync_server_status');
      setStatus(s);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refreshStatus();
  }, []);

  useEffect(() => {
    if (!status?.pairingUri) {
      setQrSvg(null);
      return;
    }
    let cancelled = false;
    void QRCode.toString(status.pairingUri, {
      type: 'svg',
      margin: 2,
      width: 210,
      color: { dark: '#0B0D14', light: '#FFFFFF' },
    })
      .then((svg) => {
        if (!cancelled) setQrSvg(svg);
      })
      .catch(() => {
        if (!cancelled) setQrSvg(null);
      });
    return () => {
      cancelled = true;
    };
  }, [status?.pairingUri]);

  useEffect(() => {
    if (!status?.pairingActive || !status.pairingExpiresAtMs) {
      setCountdownSec(0);
      return;
    }
    const update = () => {
      const remaining = Math.max(
        0,
        Math.ceil((status.pairingExpiresAtMs! - Date.now()) / 1000),
      );
      setCountdownSec(remaining);
      if (remaining === 0) {
        void refreshStatus();
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [status?.pairingActive, status?.pairingExpiresAtMs]);

  const handleStartPairing = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const s = await invoke<SyncServerStatus>('nexus_sync_start_pairing');
      setStatus(s);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStopPairing = async () => {
    setBusy(true);
    try {
      const s = await invoke<SyncServerStatus>('nexus_sync_stop_pairing');
      setStatus(s);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleServer = async () => {
    if (!status) return;
    setBusy(true);
    try {
      const s = await invoke<SyncServerStatus>('nexus_sync_toggle_server', {
        enabled: !status.enabled,
      });
      setStatus(s);
    } finally {
      setBusy(false);
    }
  };

  const handleRevokePeer = async (peer: SyncPeerDevice) => {
    if (!engine) return;
    await engine.repos.devices.revokePeer(peer.id);
    await broadcastDataChanged('devices');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    setMsg(`Revoked ${peer.name}. Re-pair to resume sync.`);
  };

  const handleDismissConflict = async (item: Item) => {
    if (!engine) return;
    await engine.repos.items.softDelete(item.id);
    await broadcastDataChanged('items');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
  };

  const formatCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {status?.running && status?.enabled ? (
            <Wifi size={18} color="#22C55E" />
          ) : (
            <WifiOff size={18} color="#8B92A5" />
          )}
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>Devices & Encrypted LAN Sync</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Zero-cloud Wi-Fi sync · X25519 + ChaCha20-Poly1305 + Ed25519 · Android Primary
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            className="nexus-pill"
            style={{
              color: status?.running && status?.enabled ? '#86efac' : '#fca5a5',
              fontFamily: 'monospace',
            }}
          >
            {status ? `${status.ip}:${status.port}` : 'Starting…'}
          </span>
          <button
            className="nexus-btn"
            disabled={busy || !status}
            onClick={() => void handleToggleServer()}
            style={{ fontSize: 12 }}
          >
            {status?.enabled ? 'Pause Server' : 'Resume Server'}
          </button>
          <button
            className="nexus-btn"
            onClick={() => void refreshStatus()}
            title="Refresh LAN IP & status"
            style={{ padding: '6px 8px' }}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {/* Pairing Controls & QR Code */}
      <div
        style={{
          padding: 12,
          borderRadius: 10,
          background: 'var(--bg-canvas)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>Pair Galaxy A56 (or Android Device)</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Scan the QR code with Samsung Camera to open NEXUS directly, or enter the IP:Port + 6-digit PIN manually.
            </div>
          </div>
          {status?.pairingActive ? (
            <button className="nexus-btn nexus-btn-danger" disabled={busy} onClick={() => void handleStopPairing()}>
              Cancel Pairing
            </button>
          ) : (
            <button
              className="nexus-btn nexus-btn-primary"
              disabled={busy || !status?.enabled}
              onClick={() => void handleStartPairing()}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <QrCode size={14} /> Pair New Device
            </button>
          )}
        </div>

        {status?.pairingActive && status.pairingToken && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 18, paddingTop: 6 }}>
            {qrSvg && (
              <div
                style={{
                  background: '#FFFFFF',
                  padding: 8,
                  borderRadius: 10,
                  width: 226,
                  height: 226,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: 0.8 }}>
                6-DIGIT PAIRING PIN (EXPIRES IN {formatCountdown(countdownSec)})
              </div>
              <div
                className="nexus-mono"
                style={{
                  fontSize: 30,
                  fontWeight: 800,
                  letterSpacing: 6,
                  color: '#818CF8',
                }}
              >
                {status.pairingToken}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                LAN Address: <strong className="nexus-mono">{status.ip}:{status.port}</strong>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Fingerprint: <span className="nexus-mono">{keyFingerprint(status.ed25519PubB64)}</span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                If Windows Defender Firewall prompts, allow Private networks so your phone can reach port {status.port}.
              </div>
            </div>
          </div>
        )}
      </div>

      {msg && <div style={{ fontSize: 12.5, color: '#86efac' }}>{msg}</div>}

      {/* Paired Devices */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Paired Devices ({peers.length})
        </div>
        {peers.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            No devices paired yet. Click <strong>Pair New Device</strong> above to connect your Galaxy A56.
          </div>
        ) : (
          peers.map((peer) => (
            <div
              key={peer.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Smartphone size={16} color="#818CF8" />
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                    {peer.name}{' '}
                    {peer.is_primary && (
                      <span className="nexus-pill" style={{ color: '#86efac', marginLeft: 6 }}>
                        Primary
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {peer.ed25519_pub_b64 ? `Key ${keyFingerprint(peer.ed25519_pub_b64)}` : peer.platform}
                    {' · '}
                    {peer.last_sync_at
                      ? `Last sync ${new Date(peer.last_sync_at).toLocaleString()}`
                      : 'Paired, awaiting first sync'}
                  </div>
                </div>
              </div>
              <button
                className="nexus-btn nexus-btn-danger"
                onClick={() => void handleRevokePeer(peer)}
                style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}
              >
                <Trash2 size={12} /> Revoke
              </button>
            </div>
          ))
        )}
      </div>

      {/* Sync Conflict Copies */}
      {conflictItems.length > 0 && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            background: 'rgba(245, 158, 11, 0.08)',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13, color: '#FBBF24' }}>
            <AlertTriangle size={15} /> Sync Conflict Copies ({conflictItems.length})
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Android kept the primary version on the original note. Your concurrent Windows edits are safely preserved below:
          </div>
          {conflictItems.map((item) => (
            <div
              key={item.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'var(--bg-canvas)',
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{item.title}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {(item.body_md || '').slice(0, 90)}
                </div>
              </div>
              <button
                className="nexus-btn"
                onClick={() => void handleDismissConflict(item)}
                style={{ fontSize: 11.5 }}
              >
                Discard Copy
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Recent Sync History */}
      {syncRuns.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Recent Sync History ({syncRuns.length})
          </div>
          {syncRuns.slice(0, 5).map((run) => (
            <div
              key={run.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 12,
                padding: '5px 0',
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {run.status === 'success' ? (
                  <CheckCircle2 size={13} color="#22C55E" />
                ) : (
                  <ShieldAlert size={13} color="#EF4444" />
                )}
                Pulled {run.pulled_count} · Pushed {run.pushed_count}
                {run.conflicts_count > 0 ? ` · ${run.conflicts_count} conflict` : ''}
              </span>
              <span className="nexus-mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                {new Date(run.started_at).toLocaleTimeString()}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
