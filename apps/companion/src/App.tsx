import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Brain,
  FolderKanban,
  Home,
  Search,
  Settings,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { BROWSER_PREVIEW_NOTICE, isTauriRuntime } from './db/browserFallbackDriver';
import { useCompanionStore } from './db/bootstrap';
import { useCrossWindowSync, usePendingAutomationApprovals } from './hooks/useCompanionData';
import {
  bindCompanionAutomationRuntime,
  runDueCompanionSchedules,
} from './services/automationRuntime';
import { AutomationsView } from './views/AutomationsView';
import { ContextHubView } from './views/ContextHubView';
import { ItemEditorView } from './views/ItemEditorView';
import { MemoryView } from './views/MemoryView';
import { NowView } from './views/NowView';
import { SystemView } from './views/SystemView';
import { VaultView } from './views/VaultView';

type ActiveRoute =
  | { view: 'now' }
  | { view: 'vault' }
  | { view: 'memory' }
  | { view: 'automations' }
  | { view: 'system' }
  | { view: 'context'; contextId: string }
  | { view: 'item'; itemId: string };

export function App() {
  const status = useCompanionStore((s) => s.status);
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();
  const { data: pendingApprovals = [] } = usePendingAutomationApprovals();
  const error = useCompanionStore((s) => s.error);
  const bootstrap = useCompanionStore((s) => s.bootstrap);
  const [route, setRoute] = useState<ActiveRoute>({ view: 'now' });

  useCrossWindowSync();

  useEffect(() => {
    if (status === 'ready' && engine) {
      bindCompanionAutomationRuntime(engine, queryClient);
      void runDueCompanionSchedules(engine);
    }
  }, [status, engine, queryClient]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    void listen<{ view: string; itemId?: string; contextId?: string }>(
      'nexus://navigate',
      (event) => {
        const p = event.payload;
        if (p.view === 'item' && p.itemId) {
          setRoute({ view: 'item', itemId: p.itemId });
        } else if (p.view === 'context' && p.contextId) {
          setRoute({ view: 'context', contextId: p.contextId });
        } else if (p.view === 'vault') {
          setRoute({ view: 'vault' });
        } else if (p.view === 'memory') {
          setRoute({ view: 'memory' });
        } else if (p.view === 'automations') {
          setRoute({ view: 'automations' });
        } else if (p.view === 'system') {
          setRoute({ view: 'system' });
        } else {
          setRoute({ view: 'now' });
        }
      },
    ).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const navItems: { id: 'now' | 'vault' | 'memory' | 'automations' | 'system'; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'now', label: 'Now', icon: <Home size={16} /> },
    { id: 'vault', label: 'Vault', icon: <FolderKanban size={16} /> },
    { id: 'memory', label: 'Memory', icon: <Brain size={16} /> },
    { id: 'automations', label: 'Automations', icon: <Zap size={16} />, badge: pendingApprovals.length },
    { id: 'system', label: 'System', icon: <Settings size={16} /> },
  ];

  return (
    <div style={{ display: 'flex', height: '100vh', width: '100vw', background: 'var(--bg-canvas)' }}>
      {/* Slim Left Navigation Rail */}
      <aside
        style={{
          width: 204,
          borderRight: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface)',
          display: 'flex',
          flexDirection: 'column',
          padding: 14,
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px' }}>
          <span style={{ fontWeight: 800, letterSpacing: 1.2, fontSize: 14 }}>NEXUS</span>
          <span className="nexus-pill" style={{ fontSize: 10 }}>
            WIN
          </span>
        </div>

        <button
          className="nexus-btn"
          onClick={() => {
            if (isTauriRuntime()) {
              void invoke('nexus_toggle_command_window');
            }
          }}
          style={{ justifyContent: 'space-between', width: '100%', padding: '8px 10px' }}
          title="Open Floating Command Bar"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)' }}>
            <Search size={14} /> Command
          </span>
          <span className="nexus-mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            Alt+Space
          </span>
        </button>

        <nav style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
          {navItems.map((item) => {
            const active =
              route.view === item.id ||
              (item.id === 'vault' && (route.view === 'context' || route.view === 'item'));
            return (
              <button
                key={item.id}
                onClick={() => setRoute({ view: item.id })}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '9px 10px',
                  borderRadius: 8,
                  fontSize: 13.5,
                  fontWeight: active ? 600 : 500,
                  background: active ? 'var(--accent-dim)' : 'transparent',
                  color: active ? '#e0e7ff' : 'var(--text-secondary)',
                  textAlign: 'left',
                }}
              >
                {item.icon}
                <span style={{ flex: 1 }}>{item.label}</span>
                {item.badge != null && item.badge > 0 && (
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: 'rgba(245, 158, 11, 0.2)',
                      color: '#fcd34d',
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div style={{ marginTop: 'auto', fontSize: 11, color: 'var(--text-muted)', padding: '6px' }}>
          Local-first · SQLite WAL · Close hides to Tray
        </div>
      </aside>

      {/* Main Content Surface */}
      <main style={{ flex: 1, overflowY: 'auto', padding: 24 }}>
        {status === 'browser_preview' && (
          <div
            className="nexus-card"
            style={{
              maxWidth: 680,
              margin: '40px auto',
              borderColor: 'rgba(245, 158, 11, 0.4)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: '#fcd34d' }}>
              <ShieldAlert size={18} /> Tauri Desktop Runtime Required
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>{BROWSER_PREVIEW_NOTICE}</p>
          </div>
        )}

        {status === 'loading' && (
          <div style={{ color: 'var(--text-secondary)', padding: 24 }}>
            Bootstrapping local SQLite engine &amp; schema migrations…
          </div>
        )}

        {status === 'error' && (
          <div
            className="nexus-card"
            style={{
              maxWidth: 640,
              margin: '40px auto',
              borderColor: 'rgba(239, 68, 68, 0.45)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ fontWeight: 700, color: '#fca5a5' }}>Database Bootstrap Failed</div>
            <div className="nexus-mono" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {error}
            </div>
            <button className="nexus-btn nexus-btn-primary" onClick={() => void bootstrap()} style={{ width: 'fit-content' }}>
              Retry Initialization
            </button>
          </div>
        )}

        {status === 'ready' && (
          <>
            {route.view === 'now' && (
              <NowView
                onOpenItem={(itemId) => setRoute({ view: 'item', itemId })}
                onOpenContext={(contextId) => setRoute({ view: 'context', contextId })}
              />
            )}
            {route.view === 'vault' && (
              <VaultView
                onOpenItem={(itemId) => setRoute({ view: 'item', itemId })}
                onOpenContext={(contextId) => setRoute({ view: 'context', contextId })}
              />
            )}
            {route.view === 'context' && (
              <ContextHubView
                contextId={route.contextId}
                onBack={() => setRoute({ view: 'vault' })}
                onOpenItem={(itemId) => setRoute({ view: 'item', itemId })}
              />
            )}
            {route.view === 'item' && (
              <ItemEditorView
                itemId={route.itemId}
                onBack={() => setRoute({ view: 'vault' })}
                onOpenItem={(itemId) => setRoute({ view: 'item', itemId })}
              />
            )}
            {route.view === 'memory' && <MemoryView />}
            {route.view === 'automations' && <AutomationsView />}
            {route.view === 'system' && <SystemView />}
          </>
        )}
      </main>
    </div>
  );
}
