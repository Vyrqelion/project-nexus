import type { GroundedWorkflowResult } from '@nexus/ai-core';
import { computeWikiLinkDiff, extractWikiLinkTargets } from '@nexus/core-engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import {
  ArrowLeft,
  ExternalLink,
  Link2,
  ListChecks,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { GroundedResultPanel } from '../components/GroundedResultPanel';
import { broadcastDataChanged, useCompanionStore } from '../db/bootstrap';
import { COMPANION_KEYS } from '../hooks/useCompanionData';
import {
  runExtractTasksAndTags,
  runSummarizeItem,
} from '../services/companionAiService';

interface ItemEditorViewProps {
  itemId: string;
  onBack: () => void;
  onOpenItem: (itemId: string) => void;
}

export function ItemEditorView({ itemId, onBack, onOpenItem }: ItemEditorViewProps) {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();

  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<GroundedWorkflowResult | null>(null);
  const initializedRef = useRef<string | null>(null);

  const { data } = useQuery({
    queryKey: COMPANION_KEYS.item(itemId),
    enabled: Boolean(engine),
    queryFn: async () => {
      const [item, tags, connections, attachments] = await Promise.all([
        engine!.repos.items.getById(itemId),
        engine!.repos.items.getTagsForItem(itemId),
        engine!.repos.edges.getOneHopConnections(itemId),
        engine!.repos.items.getAttachmentsForItem(itemId),
      ]);
      return { item, tags, connections, attachments };
    },
  });

  useEffect(() => {
    if (data?.item && initializedRef.current !== itemId) {
      initializedRef.current = itemId;
      setTitle(data.item.title);
      setBodyMd(data.item.body_md);
      setTagsInput(data.tags.map((t) => t.name).join(', '));
      setAiResult(null);
    }
  }, [data?.item, data?.tags, itemId]);

  useEffect(() => {
    if (!engine || !data?.item || initializedRef.current !== itemId) return;
    const existingTagNames = data.tags.map((t) => t.name);
    const parsedTags = Array.from(
      new Set(
        tagsInput
          .split(',')
          .map((t) => t.trim().replace(/^#/, '').toLowerCase())
          .filter(Boolean),
      ),
    );

    const changed =
      title !== data.item.title ||
      bodyMd !== data.item.body_md ||
      parsedTags.join(',') !== existingTagNames.join(',');
    if (!changed) return;

    setSaveState('saving');
    const timer = setTimeout(() => {
      void (async () => {
        await engine.repos.items.update(itemId, {
          title: title.trim() || 'Untitled',
          body_md: bodyMd,
        });

        // Reconcile tags
        const existingSet = new Set(existingTagNames);
        const desiredSet = new Set(parsedTags);
        for (const t of parsedTags) {
          if (!existingSet.has(t)) {
            await engine.repos.items.addTag(itemId, t, 'user');
          }
        }
        for (const t of existingTagNames) {
          if (!desiredSet.has(t)) {
            await engine.repos.items.removeTag(itemId, t);
          }
        }

        // Sync outgoing [[Wiki-Links]] -> backlink edges
        const existingOut = (data.connections?.outgoing ?? [])
          .filter((e) => e.relation_type === 'backlink')
          .map((e) => e.to_id);
        const allItems = await engine.repos.items.list({ limit: 500 });
        const titleToId = new Map<string, string>();
        for (const it of allItems) {
          titleToId.set(it.title.toLowerCase(), it.id);
        }
        const rawTargets = extractWikiLinkTargets(bodyMd);
        const desiredTargetIds = rawTargets
          .map((t) => titleToId.get(t.toLowerCase()))
          .filter((id): id is string => Boolean(id) && id !== itemId);

        const diff = computeWikiLinkDiff(desiredTargetIds, existingOut);
        for (const targetId of diff.toAdd) {
          await engine.repos.edges.link({
            from_id: itemId,
            to_id: targetId,
            relation_type: 'backlink',
          });
        }
        for (const targetId of diff.toRemove) {
          await engine.repos.edges.unlink(itemId, targetId, 'backlink');
        }

        setSaveState('saved');
        await broadcastDataChanged('items');
        void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.item(itemId) });
        void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.items() });
      })();
    }, 550);

    return () => clearTimeout(timer);
  }, [engine, data?.item, data?.tags, data?.connections, itemId, title, bodyMd, tagsInput, queryClient]);

  const handleOpenOriginal = async () => {
    const uri = data?.item?.source_uri || data?.attachments?.[0]?.local_path;
    if (!uri) return;
    if (/^https?:\/\//i.test(uri)) {
      await openUrl(uri);
    } else {
      await openPath(uri);
    }
  };

  const handleWikiLinkClick = async (targetTitle: string) => {
    if (!engine) return;
    const found = await engine.repos.items.findByTitle(targetTitle);
    if (found) {
      onOpenItem(found.id);
      return;
    }
    const created = await engine.repos.items.create({
      type: 'note',
      title: targetTitle,
      body_md: '',
    });
    await broadcastDataChanged('items');
    onOpenItem(created.id);
  };

  const handleRunAi = async (mode: 'summarize' | 'extract') => {
    if (!engine || aiLoading) return;
    setAiLoading(true);
    try {
      const res =
        mode === 'summarize'
          ? await runSummarizeItem(engine.repos, itemId)
          : await runExtractTasksAndTags(engine.repos, itemId);
      setAiResult(res);
      await broadcastDataChanged('ai_audit');
    } finally {
      setAiLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!engine) return;
    await engine.repos.items.softDelete(itemId);
    await broadcastDataChanged('items');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    onBack();
  };

  const renderMarkdownPreview = (md: string) => {
    const lines = md.split('\n');
    return lines.map((line, idx) => {
      const segments = line.split(/(\[\[[^\]]+\]\])/g);
      return (
        <div
          key={idx}
          style={{
            minHeight: 18,
            fontSize: line.startsWith('# ') ? 18 : line.startsWith('## ') ? 15.5 : 13.5,
            fontWeight: line.startsWith('#') ? 700 : 400,
            marginBottom: 4,
          }}
        >
          {segments.map((seg, sIdx) => {
            const m = seg.match(/^\[\[([^\]]+)\]\]$/);
            if (m && m[1]) {
              const target = m[1].trim();
              return (
                <button
                  key={sIdx}
                  onClick={() => void handleWikiLinkClick(target)}
                  style={{
                    color: '#818CF8',
                    textDecoration: 'underline',
                    fontWeight: 500,
                    padding: '0 2px',
                  }}
                >
                  [[{target}]]
                </button>
              );
            }
            return <span key={sIdx}>{seg}</span>;
          })}
        </div>
      );
    });
  };

  const sourceUri = data?.item?.source_uri || data?.attachments?.[0]?.local_path;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className="nexus-btn" onClick={onBack}>
            <ArrowLeft size={14} /> Back
          </button>
          <span className="nexus-pill">{data?.item?.type ?? 'item'}</span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {saveState === 'saving' ? 'Saving…' : 'Saved'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {sourceUri && (
            <button className="nexus-btn" onClick={() => void handleOpenOriginal()}>
              <ExternalLink size={13} /> Open Original
            </button>
          )}
          <button className="nexus-btn" disabled={aiLoading} onClick={() => void handleRunAi('summarize')}>
            <Sparkles size={13} color="#818CF8" /> Summarize
          </button>
          <button className="nexus-btn" disabled={aiLoading} onClick={() => void handleRunAi('extract')}>
            <ListChecks size={13} color="#22C55E" /> Extract Tasks &amp; Tags
          </button>
          <button className="nexus-btn nexus-btn-danger" onClick={() => void handleDelete()}>
            <Trash2 size={13} /> Delete
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <input
          className="nexus-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Item title…"
          style={{ flex: 2, fontSize: 16, fontWeight: 600 }}
        />
        <input
          className="nexus-input"
          value={tagsInput}
          onChange={(e) => setTagsInput(e.target.value)}
          placeholder="Tags (comma-separated, e.g. project, private)"
          style={{ flex: 1, minWidth: 220 }}
        />
      </div>

      {aiResult && (
        <GroundedResultPanel
          result={aiResult}
          targetItemId={itemId}
          onOpenItem={onOpenItem}
          onDismiss={() => setAiResult(null)}
        />
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, minHeight: 340, flex: 1 }}>
        <div className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)' }}>MARKDOWN EDIT</div>
          <textarea
            className="nexus-mono"
            value={bodyMd}
            onChange={(e) => setBodyMd(e.target.value)}
            placeholder="Write Markdown… Link notes with [[Note Title]]"
            style={{
              flex: 1,
              width: '100%',
              background: 'transparent',
              border: 'none',
              resize: 'none',
              fontSize: 13,
              lineHeight: 1.6,
            }}
          />
        </div>
        <div className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)' }}>
            LIVE PREVIEW (CLICKABLE [[WIKI-LINKS]])
          </div>
          <div>{renderMarkdownPreview(bodyMd || '_Start typing to preview…_')}</div>
        </div>
      </div>

      <div className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
          <Link2 size={14} color="#818CF8" /> 1-Hop Connections (
          {(data?.connections?.outgoing.length ?? 0) + (data?.connections?.incoming.length ?? 0)})
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {data?.connections?.outgoing.map((edge) => (
            <button
              key={`out-${edge.id}`}
              className="nexus-btn"
              onClick={() => onOpenItem(edge.to_id)}
              style={{ fontSize: 12 }}
            >
              → {edge.to_id.slice(0, 10)} ({edge.relation_type})
            </button>
          ))}
          {data?.connections?.incoming.map((edge) => (
            <button
              key={`in-${edge.id}`}
              className="nexus-btn"
              onClick={() => onOpenItem(edge.from_id)}
              style={{ fontSize: 12 }}
            >
              ← {edge.from_id.slice(0, 10)} ({edge.relation_type})
            </button>
          ))}
          {!data?.connections?.outgoing.length && !data?.connections?.incoming.length && (
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              No links yet. Reference another item using <code>[[Title]]</code>.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
