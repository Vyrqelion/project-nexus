import type { GroundedWorkflowResult } from '@nexus/ai-core';
import { useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus, Check, CheckSquare, FileText, Sparkles, Tag } from 'lucide-react';
import { useState } from 'react';
import { broadcastDataChanged, useCompanionStore } from '../db/bootstrap';
import { COMPANION_KEYS } from '../hooks/useCompanionData';

interface GroundedResultPanelProps {
  result: GroundedWorkflowResult;
  targetItemId?: string;
  onOpenItem: (itemId: string) => void;
  onDismiss?: () => void;
}

export function GroundedResultPanel({
  result,
  targetItemId,
  onOpenItem,
  onDismiss,
}: GroundedResultPanelProps) {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();
  const [appliedKeys, setAppliedKeys] = useState<Record<string, boolean>>({});
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const markApplied = (key: string, msg: string) => {
    setAppliedKeys((prev) => ({ ...prev, [key]: true }));
    setStatusMsg(msg);
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    void broadcastDataChanged('ai_action');
  };

  const handleApproveAction = async (idx: number) => {
    if (!engine) return;
    const action = result.response.proposedActions[idx];
    if (!action) return;
    if (action.type === 'create_task') {
      await engine.repos.items.create({
        type: 'task',
        title: action.label,
        body_md: targetItemId ? `Extracted from item ${targetItemId}` : 'Extracted by NEXUS AI',
        tags: ['ai-extracted'],
      });
      markApplied(`action-${idx}`, `Task created: "${action.label}"`);
    } else if (action.type === 'add_tag' && targetItemId) {
      const rawTag =
        typeof action.payload.tag === 'string' ? action.payload.tag : action.label;
      const tagName = rawTag.replace(/^#/, '').trim();
      if (tagName) {
        await engine.repos.items.addTag(targetItemId, tagName, 'ai');
        markApplied(`action-${idx}`, `Tag #${tagName} added`);
      }
    }
  };

  const handleSaveMemory = async (idx?: number) => {
    if (!engine) return;
    const fact =
      idx !== undefined
        ? result.response.proposedMemories[idx]?.factText
        : result.response.answer.slice(0, 280);
    if (!fact) return;
    await engine.repos.memories.create({
      content: fact,
      tier: 'derived',
      approvalStatus: 'pending',
      sourceItemIds: result.response.citedFacts.map((c) => c.itemId),
      confidence: 0.75,
    });
    markApplied(
      idx !== undefined ? `mem-${idx}` : 'mem-answer',
      'Queued in Personal Memory (Pending Approval)',
    );
  };

  const handleSaveAsNote = async () => {
    if (!engine) return;
    await engine.repos.items.create({
      type: 'note',
      title: `AI Note — ${new Date().toLocaleDateString()}`,
      body_md: result.response.answer,
      tags: ['ai-summary'],
    });
    markApplied('save-note', 'Saved as new Note in Vault');
  };

  const modeLabel =
    result.provider === 'offline'
      ? 'Offline Local'
      : result.provider === 'gemini'
        ? `Gemini (${result.modelId})`
        : `Connected (${result.modelId})`;

  return (
    <div
      className="nexus-card"
      style={{
        borderColor: 'rgba(99, 102, 241, 0.35)',
        background: 'rgba(17, 19, 25, 0.96)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            className="nexus-pill"
            style={{
              background: 'var(--accent-dim)',
              borderColor: 'rgba(99,102,241,0.4)',
              color: '#c7d2fe',
            }}
          >
            <Sparkles size={12} /> {modeLabel}
          </span>
          <span className="nexus-pill">{result.latencyMs} ms</span>
          <span className="nexus-pill">{result.response.citedFacts.length} citations</span>
          {result.fallbackNotice && (
            <span
              className="nexus-pill"
              style={{ background: 'var(--warning-dim)', color: '#fcd34d' }}
            >
              Fallback: {result.fallbackNotice}
            </span>
          )}
        </div>
        {onDismiss && (
          <button className="nexus-btn" onClick={onDismiss} style={{ padding: '3px 8px', fontSize: 12 }}>
            Close
          </button>
        )}
      </div>

      <div style={{ whiteSpace: 'pre-wrap', fontSize: 13.5, color: 'var(--text-primary)' }}>
        {result.response.answer}
      </div>

      {result.response.citedFacts.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>SOURCES:</span>
          {result.response.citedFacts.map((c, idx) => (
            <button
              key={`${c.itemId}-${idx}`}
              className="nexus-btn"
              onClick={() => onOpenItem(c.itemId)}
              style={{ padding: '4px 8px', fontSize: 12 }}
              title={c.fact}
            >
              <FileText size={12} /> {c.itemTitle || c.itemId.slice(0, 8)}
            </button>
          ))}
        </div>
      )}

      {result.response.proposedActions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>
            PROPOSED ACTIONS (1-TAP APPROVAL):
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {result.response.proposedActions.map((act, idx) => {
              const done = Boolean(appliedKeys[`action-${idx}`]);
              const tagLabel =
                typeof act.payload.tag === 'string' ? act.payload.tag : act.label;
              return (
                <button
                  key={`${act.type}-${idx}`}
                  className="nexus-btn"
                  disabled={done}
                  onClick={() => void handleApproveAction(idx)}
                  style={{ fontSize: 12, padding: '5px 9px' }}
                >
                  {done ? (
                    <Check size={12} color="#22C55E" />
                  ) : act.type === 'create_task' ? (
                    <CheckSquare size={12} />
                  ) : (
                    <Tag size={12} />
                  )}
                  {act.type === 'create_task'
                    ? `Add Task: ${act.label}`
                    : `Add Tag: #${tagLabel.replace(/^#/, '')}`}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
        <button
          className="nexus-btn"
          disabled={Boolean(appliedKeys['mem-answer'])}
          onClick={() => void handleSaveMemory()}
          style={{ fontSize: 12 }}
        >
          <BookmarkPlus size={13} /> Save to Memory Queue
        </button>
        <button
          className="nexus-btn"
          disabled={Boolean(appliedKeys['save-note'])}
          onClick={() => void handleSaveAsNote()}
          style={{ fontSize: 12 }}
        >
          <FileText size={13} /> Save as Note
        </button>
        {statusMsg && (
          <span style={{ fontSize: 12, color: 'var(--success)', alignSelf: 'center' }}>
            {statusMsg}
          </span>
        )}
      </div>
    </div>
  );
}
