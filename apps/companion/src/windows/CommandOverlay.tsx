import type { GroundedWorkflowResult } from '@nexus/ai-core';
import {
  COMMAND_REGISTRY,
  parseCommandInput,
  type NexusCommandDefinition,
} from '@nexus/core-engine';
import type { Context, SearchResult } from '@nexus/core-schema';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import {
  Bookmark,
  CheckSquare,
  Code2,
  CornerDownLeft,
  FileText,
  Folder,
  Hash,
  Plus,
  Search,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GroundedResultPanel } from '../components/GroundedResultPanel';
import { broadcastDataChanged, toContextSlug, useCompanionStore } from '../db/bootstrap';
import { isTauriRuntime } from '../db/browserFallbackDriver';
import { runAskNexus } from '../services/companionAiService';

function renderSafeSnippet(snippet: string) {
  const parts = snippet.split(/(<<|>>)/g);
  let highlighted = false;
  return parts.map((part, idx) => {
    if (part === '<<') {
      highlighted = true;
      return null;
    }
    if (part === '>>') {
      highlighted = false;
      return null;
    }
    return highlighted ? (
      <span key={idx} className="nexus-highlight">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    );
  });
}

function ItemIcon({ type }: { type: string }) {
  switch (type) {
    case 'task':
      return <CheckSquare size={14} color="#22C55E" />;
    case 'bookmark':
      return <Bookmark size={14} color="#38BDF8" />;
    case 'snippet':
      return <Code2 size={14} color="#A855F7" />;
    case 'file':
      return <Folder size={14} color="#F59E0B" />;
    default:
      return <FileText size={14} color="#8B92A5" />;
  }
}

export function CommandOverlay() {
  const engine = useCompanionStore((s) => s.engine);
  const status = useCompanionStore((s) => s.status);
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [hits, setHits] = useState<SearchResult[]>([]);
  const [contexts, setContexts] = useState<Context[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<GroundedWorkflowResult | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const parsed = useMemo(() => parseCommandInput(query), [query]);

  const hideOverlay = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().hide();
    } catch {
      // Ignore if already hidden
    }
  }, []);

  const navigateMain = useCallback(
    async (payload: { view: string; itemId?: string; contextId?: string }) => {
      if (isTauriRuntime()) {
        await invoke('nexus_show_main_window');
        await emit('nexus://navigate', payload);
        await hideOverlay();
      }
    },
    [hideOverlay],
  );

  useEffect(() => {
    inputRef.current?.focus();
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    void listen('nexus://command-opened', () => {
      setQuery('');
      setAiResult(null);
      setToast(null);
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    if (!engine) return;
    let cancelled = false;
    void (async () => {
      if (parsed.mode === 'context') {
        const allCtx = await engine.repos.contexts.list();
        const needle = parsed.contextQuery.toLowerCase();
        const filtered = needle
          ? allCtx.filter(
              (c) =>
                c.name.toLowerCase().includes(needle) || c.slug.toLowerCase().includes(needle),
            )
          : allCtx;
        if (!cancelled) {
          setContexts(filtered);
          setSelectedIndex(0);
        }
        return;
      }

      if (parsed.mode === 'search') {
        const raw = parsed.searchQuery.trim();
        if (!raw) {
          const recent = await engine.repos.items.list({ limit: 8 });
          if (!cancelled) {
            setHits(
              recent.map((item) => ({
                item,
                rank: 0,
                snippet: (item.body_md || item.extracted_text || '').slice(0, 120),
                tags: [],
              })),
            );
            setSelectedIndex(0);
          }
          return;
        }
        const results = await engine.repos.search.search(raw, {
          type: parsed.typeFilter ?? undefined,
          status: parsed.statusFilter ?? undefined,
          tag: parsed.tagFilter ?? undefined,
          limit: 12,
        });
        if (!cancelled) {
          setHits(results);
          setSelectedIndex(0);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [engine, parsed]);

  const matchingCommands = useMemo<NexusCommandDefinition[]>(() => {
    if (parsed.mode !== 'command') return [];
    const needle = parsed.commandName.toLowerCase();
    return COMMAND_REGISTRY.filter(
      (cmd) =>
        cmd.id.includes(needle) ||
        cmd.label.toLowerCase().includes(needle) ||
        cmd.keywords.some((k) => k.toLowerCase().includes(needle)),
    );
  }, [parsed]);

  const activeListLength =
    parsed.mode === 'search'
      ? hits.length
      : parsed.mode === 'context'
        ? contexts.length
        : parsed.mode === 'command'
          ? matchingCommands.length
          : 0;

  const executeSelection = async (openOriginal = false) => {
    if (!engine) return;

    if (parsed.mode === 'capture') {
      const title = parsed.title.trim();
      if (!title) return;
      const created = await engine.repos.items.create({
        type: parsed.itemType,
        title,
        body_md: parsed.body ?? '',
        tags: parsed.tags,
        status: 'inbox',
      });
      for (const slug of parsed.contexts) {
        const ctx = await engine.repos.contexts.getBySlug(slug);
        if (ctx) {
          await engine.repos.edges.link({
            from_id: created.id,
            to_id: ctx.id,
            relation_type: 'in_context',
          });
        }
      }
      await broadcastDataChanged('items');
      setToast(`Captured ${parsed.itemType}: "${title}"`);
      setQuery('');
      return;
    }

    if (parsed.mode === 'ai_query') {
      const question = parsed.question.trim();
      if (!question || aiLoading) return;
      setAiLoading(true);
      setAiResult(null);
      try {
        const res = await runAskNexus(engine.repos, question);
        setAiResult(res);
        await broadcastDataChanged('ai_audit');
      } catch (err) {
        setToast(err instanceof Error ? err.message : 'AI query failed');
      } finally {
        setAiLoading(false);
      }
      return;
    }

    if (parsed.mode === 'context') {
      const ctx = contexts[selectedIndex];
      if (ctx) {
        await navigateMain({ view: 'context', contextId: ctx.id });
      }
      return;
    }

    if (parsed.mode === 'command') {
      const cmd = matchingCommands[selectedIndex];
      if (!cmd) return;
      switch (cmd.id) {
        case 'memory':
          await navigateMain({ view: 'memory' });
          break;
        case 'automations':
          await navigateMain({ view: 'automations' });
          break;
        case 'ai':
        case 'diagnostics':
        case 'export':
        case 'scan':
          await navigateMain({ view: 'system' });
          break;
        case 'vault':
          await navigateMain({ view: 'vault' });
          break;
        case 'inbox':
          await navigateMain({ view: 'now' });
          break;
        case 'new-note': {
          const item = await engine.repos.items.create({
            type: 'note',
            title: parsed.args.trim() || 'Untitled Note',
            body_md: '',
          });
          await broadcastDataChanged('items');
          await navigateMain({ view: 'item', itemId: item.id });
          break;
        }
        case 'new-task': {
          const item = await engine.repos.items.create({
            type: 'task',
            title: parsed.args.trim() || 'New Task',
            body_md: '',
          });
          await broadcastDataChanged('items');
          await navigateMain({ view: 'item', itemId: item.id });
          break;
        }
        case 'new-context': {
          const name = parsed.args.trim() || 'New Context';
          const ctx = await engine.repos.contexts.create({
            name,
            slug: toContextSlug(name),
          });
          await broadcastDataChanged('contexts');
          await navigateMain({ view: 'context', contextId: ctx.id });
          break;
        }
      }
      return;
    }

    if (parsed.mode === 'search') {
      const hit = hits[selectedIndex];
      if (!hit) return;
      if (openOriginal && hit.item.source_uri) {
        if (/^https?:\/\//i.test(hit.item.source_uri)) {
          await openUrl(hit.item.source_uri);
        } else {
          await openPath(hit.item.source_uri);
        }
        await hideOverlay();
        return;
      }
      await navigateMain({ view: 'item', itemId: hit.item.id });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (query.length > 0 || aiResult) {
        setQuery('');
        setAiResult(null);
      } else {
        void hideOverlay();
      }
      return;
    }
    if (e.key === 'ArrowDown' && activeListLength > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % activeListLength);
      return;
    }
    if (e.key === 'ArrowUp' && activeListLength > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + activeListLength) % activeListLength);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      void executeSelection(e.ctrlKey || e.metaKey);
    }
  };

  const modeBadgeMap = {
    search: { label: 'Search', icon: <Search size={12} />, color: '#8B92A5' },
    capture: { label: '+ Capture', icon: <Plus size={12} />, color: '#22C55E' },
    context: { label: '@ Context', icon: <Hash size={12} />, color: '#38BDF8' },
    command: { label: '/ Command', icon: <Terminal size={12} />, color: '#F59E0B' },
    ai_query: { label: '? Ask AI', icon: <Sparkles size={12} />, color: '#818CF8' },
  };
  const modeBadge = modeBadgeMap[parsed.mode];

  return (
    <div
      style={{
        height: '100vh',
        width: '100vw',
        background: 'var(--bg-overlay)',
        border: '1px solid var(--border-strong)',
        borderRadius: 12,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '12px 14px',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <span
          className="nexus-pill"
          style={{ color: modeBadge.color, borderColor: 'var(--border-strong)' }}
        >
          {modeBadge.icon} {modeBadge.label}
        </span>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setToast(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Search Vault, + capture, @ context, / command, or ? ask NEXUS..."
          style={{
            flex: 1,
            background: 'transparent',
            border: 'none',
            fontSize: 15,
            color: 'var(--text-primary)',
          }}
        />
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {status !== 'ready' && (
          <div style={{ padding: 16, color: 'var(--text-secondary)', fontSize: 13 }}>
            {status === 'loading' ? 'Initializing local SQLite engine...' : 'Waiting for Tauri runtime.'}
          </div>
        )}

        {toast && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'var(--success-dim)',
              color: '#86efac',
              fontSize: 12.5,
            }}
          >
            {toast}
          </div>
        )}

        {parsed.mode === 'capture' && (
          <div className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              Press Enter to save {parsed.itemType} to Inbox
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Title: <strong style={{ color: 'var(--text-primary)' }}>{parsed.title || '…'}</strong>
              {parsed.contexts.length > 0 ? ` · ${parsed.contexts.map((c) => `@${c}`).join(' ')}` : ''}
              {parsed.tags.length > 0 ? ` · ${parsed.tags.map((t) => `#${t}`).join(' ')}` : ''}
            </div>
          </div>
        )}

        {parsed.mode === 'ai_query' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {!aiResult && !aiLoading && (
              <div className="nexus-card" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Press <strong style={{ color: 'var(--text-primary)' }}>Enter</strong> to run a
                grounded AI search over your local Vault &amp; Approved Memories (#private and
                #secret excluded).
              </div>
            )}
            {aiLoading && (
              <div className="nexus-card" style={{ fontSize: 13, color: '#c7d2fe' }}>
                Searching Vault &amp; generating grounded answer...
              </div>
            )}
            {aiResult && (
              <GroundedResultPanel
                result={aiResult}
                onOpenItem={(itemId) => void navigateMain({ view: 'item', itemId })}
              />
            )}
          </div>
        )}

        {parsed.mode === 'context' &&
          contexts.map((ctx, idx) => (
            <button
              key={ctx.id}
              onClick={() => void navigateMain({ view: 'context', contextId: ctx.id })}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '9px 11px',
                borderRadius: 8,
                background: idx === selectedIndex ? 'var(--accent-dim)' : 'transparent',
                border:
                  idx === selectedIndex
                    ? '1px solid rgba(99,102,241,0.4)'
                    : '1px solid transparent',
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    background: ctx.color_token || '#6366F1',
                  }}
                />
                <span style={{ fontWeight: 500 }}>@{ctx.slug}</span>
                <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{ctx.name}</span>
              </div>
            </button>
          ))}

        {parsed.mode === 'command' &&
          matchingCommands.map((cmd, idx) => (
            <button
              key={cmd.id}
              onClick={() => {
                setSelectedIndex(idx);
                void executeSelection();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '9px 11px',
                borderRadius: 8,
                background: idx === selectedIndex ? 'var(--accent-dim)' : 'transparent',
                border:
                  idx === selectedIndex
                    ? '1px solid rgba(99,102,241,0.4)'
                    : '1px solid transparent',
                textAlign: 'left',
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>/{cmd.id}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {cmd.description}
                </div>
              </div>
              <span className="nexus-pill">{cmd.label}</span>
            </button>
          ))}

        {parsed.mode === 'search' &&
          hits.map((hit, idx) => (
            <button
              key={hit.item.id}
              onClick={() => void navigateMain({ view: 'item', itemId: hit.item.id })}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                padding: '9px 11px',
                borderRadius: 8,
                background: idx === selectedIndex ? 'var(--accent-dim)' : 'transparent',
                border:
                  idx === selectedIndex
                    ? '1px solid rgba(99,102,241,0.4)'
                    : '1px solid transparent',
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <ItemIcon type={hit.item.type} />
                <span style={{ fontWeight: 600, fontSize: 13.5 }}>{hit.item.title}</span>
                <span className="nexus-pill" style={{ marginLeft: 'auto' }}>
                  {hit.item.type}
                </span>
              </div>
              {hit.snippet && (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {renderSafeSnippet(hit.snippet)}
                </div>
              )}
            </button>
          ))}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 14px',
          borderTop: '1px solid var(--border-subtle)',
          fontSize: 11.5,
          color: 'var(--text-muted)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <CornerDownLeft size={11} /> Open / Run
          </span>
          <span>Ctrl+↵ Open Original</span>
          <span>↑↓ Navigate</span>
          <span>Esc Close</span>
        </div>
        <span className="nexus-mono">NEXUS v3</span>
      </div>
    </div>
  );
}
