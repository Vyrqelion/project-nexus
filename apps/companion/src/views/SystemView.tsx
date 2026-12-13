import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_PRESET_MODELS,
  type ProviderConnectionResult,
} from '@nexus/ai-core';
import type { ValidatedBackupPayload } from '@nexus/core-engine';
import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import {
  Archive,
  CheckCircle2,
  Cpu,
  FolderPlus,
  KeyRound,
  Keyboard,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { broadcastDataChanged, useCompanionStore } from '../db/bootstrap';
import {
  COMPANION_KEYS,
  useAiAuditLog,
  useSystemStats,
  useWatchedFolders,
} from '../hooks/useCompanionData';
import {
  clearCompanionApiKey,
  getCompanionApiKey,
  loadCompanionAiConfig,
  saveCompanionAiConfig,
  setCompanionApiKey,
  testCompanionProviderConnection,
  type CompanionAiConfig,
} from '../services/companionAiService';
import {
  applyCompanionBackupRestore,
  exportCompanionBackupZip,
  pickAndValidateBackupZip,
} from '../services/companionBackupService';
import {
  pickAndAddWatchedFolder,
  scanWatchedWindowsFolder,
} from '../services/windowsFolderService';

interface ShortcutStatus {
  activeShortcut: string | null;
  fallbackUsed: boolean;
  message: string;
}

export function SystemView() {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();
  const { data: stats } = useSystemStats();
  const { data: folders = [] } = useWatchedFolders();
  const { data: auditLog = [] } = useAiAuditLog(20);

  const [ftsStatus, setFtsStatus] = useState<string | null>(null);

  const [shortcutStatus, setShortcutStatus] = useState<ShortcutStatus | null>(null);
  const [shortcutInput, setShortcutInput] = useState('Alt+Space');
  const [shortcutMsg, setShortcutMsg] = useState<string | null>(null);

  const [folderMsg, setFolderMsg] = useState<string | null>(null);
  const [scanningId, setScanningId] = useState<string | null>(null);

  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    path: string;
    payload: ValidatedBackupPayload;
  } | null>(null);

  const [aiConfig, setAiConfig] = useState<CompanionAiConfig>(() => loadCompanionAiConfig());
  const [hasKey, setHasKey] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [aiMsg, setAiMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ProviderConnectionResult | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const s = await invoke<ShortcutStatus>('nexus_get_shortcut_status');
        setShortcutStatus(s);
        if (s.activeShortcut) setShortcutInput(s.activeShortcut);
      } catch {
        // ignore
      }
      try {
        const k = await getCompanionApiKey(aiConfig.provider);
        setHasKey(Boolean(k));
      } catch {
        // ignore
      }
    })();
  }, [aiConfig.provider]);

  const runLiveFtsVerification = async () => {
    if (!engine) return;
    const token = `nexus_verify_${Date.now()}`;
    const item = await engine.repos.items.create({
      type: 'note',
      title: `Diagnostics Verification ${token}`,
      body_md: `Live Windows SQLite FTS5 probe token: ${token}`,
    });
    const hits = await engine.repos.search.search(token, { limit: 5 });
    await engine.repos.items.softDelete(item.id);
    await broadcastDataChanged('items');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.stats() });
    setFtsStatus(
      hits.some((h) => h.item.id === item.id)
        ? `PASS — Wrote, FTS5-matched (${hits.length} hit), and cleaned up in rusqlite WAL.`
        : 'FAIL — Probe token not found in items_fts.',
    );
  };

  const handleSaveShortcut = async () => {
    try {
      const updated = await invoke<ShortcutStatus>('nexus_set_global_shortcut', {
        shortcut: shortcutInput.trim(),
      });
      setShortcutStatus(updated);
      setShortcutMsg(updated.message);
    } catch (err) {
      setShortcutMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddFolder = async () => {
    if (!engine) return;
    const added = await pickAndAddWatchedFolder(engine);
    if (added) {
      setFolderMsg(`Added watched folder: ${added.display_name}`);
      void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.folders() });
    }
  };

  const handleScanFolder = async (folderId: string) => {
    if (!engine) return;
    const folder = folders.find((f) => f.id === folderId);
    if (!folder) return;
    setScanningId(folderId);
    try {
      const summary = await scanWatchedWindowsFolder(engine, folder);
      setFolderMsg(
        `Scanned ${summary.displayName}: ${summary.scannedCount} files (+${summary.addedCount} added, ~${summary.updatedCount} updated, -${summary.removedCount} removed).`,
      );
      void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    } catch (err) {
      setFolderMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningId(null);
    }
  };

  const handleExportZip = async () => {
    if (!engine) return;
    try {
      const res = await exportCompanionBackupZip(engine);
      if (res) {
        setBackupMsg(
          `Exported ${res.itemCount} items & ${res.contextCount} contexts (${(res.sizeBytes / 1024).toFixed(1)} KB) to ${res.savedPath}`,
        );
      }
    } catch (err) {
      setBackupMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickRestoreZip = async () => {
    try {
      const picked = await pickAndValidateBackupZip();
      if (picked) {
        setPendingRestore(picked);
        setBackupMsg(
          `Validated ${picked.payload.manifest.counts.items} items & ${picked.payload.manifest.counts.contexts} contexts from ${picked.path}`,
        );
      }
    } catch (err) {
      setBackupMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApplyRestore = async (mode: 'merge' | 'replace') => {
    if (!engine || !pendingRestore) return;
    const summary = await applyCompanionBackupRestore(engine, pendingRestore.payload, mode);
    setPendingRestore(null);
    setBackupMsg(
      `Restore (${mode}) complete: +${summary.restoredItems} items, +${summary.restoredContexts} contexts, +${summary.restoredEdges} edges.`,
    );
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
  };

  const updateAiConfig = (patch: Partial<CompanionAiConfig>) => {
    const next = { ...aiConfig, ...patch };
    setAiConfig(next);
    saveCompanionAiConfig(next);
  };

  const handleSaveApiKey = async () => {
    if (!apiKeyInput.trim()) return;
    await setCompanionApiKey(aiConfig.provider, apiKeyInput.trim());
    setApiKeyInput('');
    setHasKey(true);
    setAiMsg('API key saved to isolated local secret store (never in SQLite or ZIP backups).');
  };

  const handleClearApiKey = async () => {
    await clearCompanionApiKey(aiConfig.provider);
    setHasKey(false);
    setAiMsg('Stored API key removed.');
  };

  const handleTestAi = async () => {
    setTestResult(null);
    const res = await testCompanionProviderConnection(aiConfig);
    setTestResult(res);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 700 }}>System</h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          SQLite engine diagnostics, global shortcut, Windows watched folders, portable ZIP backups, and AI settings.
        </p>
      </div>

      {/* 1. Diagnostics */}
      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <Cpu size={16} color="#6366F1" /> Companion Diagnostics
          </div>
          <button className="nexus-btn" onClick={() => void runLiveFtsVerification()}>
            <CheckCircle2 size={14} color="#22C55E" /> Live Write + FTS5 Check
          </button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8, fontSize: 12.5 }}>
          <div>SQLite: <strong className="nexus-mono">{stats?.diagnostics.sqliteVersion ?? '—'}</strong></div>
          <div>FTS5: <strong style={{ color: '#22C55E' }}>{stats?.diagnostics.fts5Enabled ? 'ENABLED (porter unicode61)' : 'DISABLED'}</strong></div>
          <div>Schema Version: <strong className="nexus-mono">v{engine?.schemaVersion ?? '—'}</strong></div>
          <div>Active Items: <strong className="nexus-mono">{stats?.itemCount ?? 0}</strong></div>
          <div>HLC Change Journal: <strong className="nexus-mono">{stats?.journalCount ?? 0}</strong></div>
          <div>DB Size: <strong className="nexus-mono">{((stats?.diagnostics.dbSizeBytes ?? 0) / 1024).toFixed(1)} KB</strong></div>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }} className="nexus-mono">
          Device ID: {engine?.deviceId ?? '—'} · Path: {stats?.diagnostics.dbPath ?? '—'}
        </div>
        {ftsStatus && <div style={{ fontSize: 12.5, color: '#86efac' }}>{ftsStatus}</div>}
      </section>

      {/* 2. Global Shortcut & Tray */}
      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Keyboard size={16} color="#38BDF8" /> Global Shortcut &amp; System Tray
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
          Active Hotkey:{' '}
          <strong className="nexus-mono" style={{ color: 'var(--text-primary)' }}>
            {shortcutStatus?.activeShortcut ?? 'None'}
          </strong>{' '}
          {shortcutStatus?.fallbackUsed ? '(Fallback active)' : ''} — {shortcutStatus?.message}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            className="nexus-input nexus-mono"
            value={shortcutInput}
            onChange={(e) => setShortcutInput(e.target.value)}
            style={{ width: 220 }}
            placeholder="Alt+Space or Ctrl+Shift+Space"
          />
          <button className="nexus-btn nexus-btn-primary" onClick={() => void handleSaveShortcut()}>
            Update Shortcut
          </button>
          <button
            className="nexus-btn"
            onClick={() => void invoke('nexus_toggle_command_window')}
          >
            Test Command Overlay
          </button>
        </div>
        {shortcutMsg && <div style={{ fontSize: 12.5, color: '#c7d2fe' }}>{shortcutMsg}</div>}
      </section>

      {/* 3. Watched Windows Folders */}
      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <FolderPlus size={16} color="#F59E0B" /> Watched Windows Folders ({folders.length})
          </div>
          <button className="nexus-btn nexus-btn-primary" onClick={() => void handleAddFolder()}>
            <FolderPlus size={14} /> Add Folder
          </button>
        </div>
        {folders.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            No Windows folders watched yet. Add a folder to index Markdown, code, JSON, and text files locally.
          </div>
        ) : (
          folders.map((folder) => (
            <div
              key={folder.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{folder.display_name}</div>
                <div className="nexus-mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {folder.tree_uri} · {folder.file_count} files
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="nexus-btn"
                  disabled={scanningId === folder.id}
                  onClick={() => void handleScanFolder(folder.id)}
                >
                  <RefreshCw size={13} /> {scanningId === folder.id ? 'Scanning…' : 'Scan Now'}
                </button>
                <button
                  className="nexus-btn nexus-btn-danger"
                  onClick={async () => {
                    if (!engine) return;
                    await engine.repos.watchedFolders.remove(folder.id);
                    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.folders() });
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))
        )}
        {folderMsg && <div style={{ fontSize: 12.5, color: '#fcd34d' }}>{folderMsg}</div>}
      </section>

      {/* 4. Portable Backup Interop */}
      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Archive size={16} color="#22C55E" /> Portable Backup (.zip) — Android &amp; Windows Interop
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="nexus-btn nexus-btn-primary" onClick={() => void handleExportZip()}>
            <Archive size={14} /> Export .zip Backup
          </button>
          <button className="nexus-btn" onClick={() => void handlePickRestoreZip()}>
            <Upload size={14} /> Import / Restore .zip
          </button>
        </div>
        {pendingRestore && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5 }}>
              Ready to restore {pendingRestore.payload.manifest.counts.items} items:
            </span>
            <button
              className="nexus-btn nexus-btn-primary"
              onClick={() => void handleApplyRestore('merge')}
            >
              Merge into Vault
            </button>
            <button
              className="nexus-btn nexus-btn-danger"
              onClick={() => void handleApplyRestore('replace')}
            >
              Replace Local Vault
            </button>
          </div>
        )}
        {backupMsg && <div style={{ fontSize: 12.5, color: '#86efac' }}>{backupMsg}</div>}
      </section>

      {/* 5. Intelligence & Outbound Audit */}
      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Sparkles size={16} color="#818CF8" /> Intelligence &amp; Outbound AI Audit
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className={`nexus-btn ${aiConfig.mode === 'offline' ? 'nexus-btn-primary' : ''}`}
            onClick={() => updateAiConfig({ mode: 'offline' })}
          >
            Offline Deterministic
          </button>
          <button
            className={`nexus-btn ${aiConfig.mode === 'connected' ? 'nexus-btn-primary' : ''}`}
            onClick={() => updateAiConfig({ mode: 'connected' })}
          >
            Connected (BYOK)
          </button>
        </div>

        {aiConfig.mode === 'connected' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className={`nexus-btn ${aiConfig.provider === 'gemini' ? 'nexus-btn-primary' : ''}`}
                onClick={() => updateAiConfig({ provider: 'gemini' })}
              >
                Gemini API
              </button>
              <button
                className={`nexus-btn ${aiConfig.provider === 'openai_compatible' ? 'nexus-btn-primary' : ''}`}
                onClick={() => updateAiConfig({ provider: 'openai_compatible' })}
              >
                OpenAI-Compatible / Ollama
              </button>
            </div>

            {aiConfig.provider === 'gemini' ? (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {GEMINI_PRESET_MODELS.map((m) => (
                  <button
                    key={m}
                    className={`nexus-btn ${aiConfig.geminiModel === m ? 'nexus-btn-primary' : ''}`}
                    onClick={() => updateAiConfig({ geminiModel: m })}
                    style={{ fontSize: 12 }}
                  >
                    {m}
                  </button>
                ))}
                <input
                  className="nexus-input nexus-mono"
                  value={aiConfig.geminiModel}
                  onChange={(e) => updateAiConfig({ geminiModel: e.target.value || DEFAULT_GEMINI_MODEL })}
                  style={{ width: 220 }}
                />
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="nexus-input nexus-mono"
                  value={aiConfig.openAiBaseUrl}
                  onChange={(e) => updateAiConfig({ openAiBaseUrl: e.target.value })}
                  placeholder="http://127.0.0.1:11434"
                  style={{ flex: 1, minWidth: 220 }}
                />
                <input
                  className="nexus-input nexus-mono"
                  value={aiConfig.openAiModel}
                  onChange={(e) => updateAiConfig({ openAiModel: e.target.value })}
                  placeholder="llama3.2"
                  style={{ width: 180 }}
                />
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <KeyRound size={14} color="#8B92A5" />
              <input
                type="password"
                className="nexus-input"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={hasKey ? 'Key saved in local secret store (enter new to replace)' : 'Paste API key…'}
                style={{ flex: 1, minWidth: 240 }}
              />
              <button className="nexus-btn nexus-btn-primary" onClick={() => void handleSaveApiKey()}>
                Save Key
              </button>
              {hasKey && (
                <button className="nexus-btn nexus-btn-danger" onClick={() => void handleClearApiKey()}>
                  Clear Key
                </button>
              )}
              <button className="nexus-btn" onClick={() => void handleTestAi()}>
                Test Connection
              </button>
            </div>
            {aiMsg && <div style={{ fontSize: 12, color: '#86efac' }}>{aiMsg}</div>}
            {testResult && (
              <div style={{ fontSize: 12.5, color: testResult.ok ? '#86efac' : '#fca5a5' }}>
                {testResult.ok ? 'OK' : 'Error'} ({testResult.latencyMs} ms): {testResult.message}
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            <ShieldCheck size={14} color="#22C55E" /> Recent AI Audit Log ({auditLog.length})
          </div>
          {auditLog.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No AI requests logged yet.</div>
          ) : (
            auditLog.slice(0, 8).map((entry) => (
              <div
                key={entry.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  padding: '5px 0',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <span>
                  <strong>{entry.provider}</strong> ({entry.task_type}) — {entry.sent_char_count} chars
                </span>
                <span className="nexus-mono" style={{ color: 'var(--text-muted)' }}>
                  {entry.status} · {entry.latency_ms} ms
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 6. LAN Sync Phase 2B Honest Status */}
      <section className="nexus-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Wifi size={16} color="#8B92A5" />
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>LAN Sync with Galaxy A56</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Scheduled for Phase 2B — use Portable Backup ZIP above for manual transfer today.
            </div>
          </div>
        </div>
        <span className="nexus-pill">Phase 2B</span>
      </section>
    </div>
  );
}
