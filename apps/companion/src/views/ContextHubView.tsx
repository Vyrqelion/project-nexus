import type { GroundedWorkflowResult } from '@nexus/ai-core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckSquare, Plus, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { GroundedResultPanel } from '../components/GroundedResultPanel';
import { broadcastDataChanged, useCompanionStore } from '../db/bootstrap';
import { COMPANION_KEYS } from '../hooks/useCompanionData';
import { runSummarizeContext } from '../services/companionAiService';

interface ContextHubViewProps {
  contextId: string;
  onBack: () => void;
  onOpenItem: (itemId: string) => void;
}

export function ContextHubView({ contextId, onBack, onOpenItem }: ContextHubViewProps) {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<GroundedWorkflowResult | null>(null);

  const { data } = useQuery({
    queryKey: COMPANION_KEYS.contextItems(contextId),
    enabled: Boolean(engine),
    queryFn: async () => {
      const [ctx, items] = await Promise.all([
        engine!.repos.contexts.getById(contextId),
        engine!.repos.contexts.getItemsInContext(contextId),
      ]);
      if (ctx) {
        await engine!.repos.contexts.markOpened(ctx.id);
      }
      return { ctx, items };
    },
  });

  const handleCreate = async (type: 'note' | 'task') => {
    if (!engine) return;
    const item = await engine.repos.items.create({
      type,
      title: type === 'note' ? 'Context Note' : 'Context Task',
      body_md: '',
    });
    await engine.repos.edges.link({
      from_id: item.id,
      to_id: contextId,
      relation_type: 'in_context',
    });
    await broadcastDataChanged('items');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    onOpenItem(item.id);
  };

  const handleSummarize = async () => {
    if (!engine || aiLoading) return;
    setAiLoading(true);
    try {
      const res = await runSummarizeContext(engine.repos, contextId);
      setAiResult(res);
      await broadcastDataChanged('ai_audit');
    } finally {
      setAiLoading(false);
    }
  };

  const ctx = data?.ctx;
  const items = data?.items ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button className="nexus-btn" onClick={onBack}>
            <ArrowLeft size={14} /> Back
          </button>
          <div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{ctx?.name ?? 'Context'}</div>
            {ctx && (
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>@{ctx.slug}</div>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="nexus-btn nexus-btn-primary" onClick={() => void handleCreate('note')}>
            <Plus size={14} /> Add Note
          </button>
          <button className="nexus-btn" onClick={() => void handleCreate('task')}>
            <CheckSquare size={14} /> Add Task
          </button>
          <button className="nexus-btn" disabled={aiLoading} onClick={() => void handleSummarize()}>
            <Sparkles size={14} color="#818CF8" /> {aiLoading ? 'Summarizing…' : 'Summarize Context'}
          </button>
        </div>
      </div>

      {aiResult && (
        <GroundedResultPanel
          result={aiResult}
          onOpenItem={onOpenItem}
          onDismiss={() => setAiResult(null)}
        />
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
        {items.length === 0 ? (
          <div className="nexus-card" style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            No items in this Context yet.
          </div>
        ) : (
          items.map((item) => (
            <button
              key={item.id}
              className="nexus-card"
              onClick={() => onOpenItem(item.id)}
              style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 6 }}
            >
              <span className="nexus-pill" style={{ width: 'fit-content' }}>
                {item.type}
              </span>
              <div style={{ fontWeight: 600 }}>{item.title}</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {(item.body_md || item.extracted_text || '').slice(0, 100) || 'Empty'}
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
