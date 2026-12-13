import {
  AUTOMATION_STARTER_TEMPLATES,
  ActionStepSpecSchema,
  AutomationDraftSchema,
  buildAutomationDraftOffline,
  buildAutomationDraftWithAi,
  createDefaultActionRegistry,
  type ActionStepSpec,
  type AutomationDraft,
  type AutomationTriggerType,
} from '@nexus/core-engine';
import type { Automation, AutomationRun } from '@nexus/core-schema';
import { useQueryClient } from '@tanstack/react-query';
import { emit } from '@tauri-apps/api/event';
import {
  Check,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import { useCompanionStore } from '../db/bootstrap';
import { isTauriRuntime } from '../db/browserFallbackDriver';
import {
  COMPANION_KEYS,
  useAutomationRuns,
  useAutomations,
  useContexts,
  usePendingAutomationApprovals,
} from '../hooks/useCompanionData';
import { getCompanionAutomationRunner } from '../services/automationRuntime';
import { buildCompanionProvider, loadCompanionAiConfig } from '../services/companionAiService';

type TabKey = 'rules' | 'approvals' | 'runs';

const ACTION_REGISTRY = createDefaultActionRegistry();

const TRIGGER_OPTIONS: { value: AutomationTriggerType; label: string }[] = [
  { value: 'item.created', label: 'Item Created' },
  { value: 'item.updated', label: 'Item Updated' },
  { value: 'file.indexed', label: 'File Indexed' },
  { value: 'share.received', label: 'Share Received' },
  { value: 'sync.completed', label: 'Sync Completed' },
  { value: 'schedule.tick', label: 'Schedule Tick' },
  { value: 'manual.command', label: 'Manual Command' },
];

function formatAction(step: ActionStepSpec): string {
  switch (step.type) {
    case 'add_tag':
      return `Tag #${step.tag}`;
    case 'link_context':
      return `Link @${step.contextSlug}`;
    case 'set_status':
      return `Status -> ${step.status}`;
    case 'create_task':
      return `Task "${step.titleTemplate}"`;
    case 'create_note':
      return `Note "${step.titleTemplate}"`;
    case 'append_to_note':
      return `Append "${step.textTemplate.slice(0, 32)}"`;
    case 'propose_memory':
      return `Propose Memory`;
    case 'soft_delete_item':
      return `Soft-Delete Item`;
    case 'summarize_with_ai':
      return `AI Summary`;
    case 'trigger_lan_sync':
      return `LAN Sync`;
  }
}

function parseRuleToDraft(rule: Automation): AutomationDraft {
  try {
    return AutomationDraftSchema.parse({
      name: rule.name,
      description: rule.description,
      enabled: rule.enabled,
      trigger: JSON.parse(rule.trigger_json || '{}'),
      conditions: JSON.parse(rule.conditions_json || '{"match":"all","rules":[]}'),
      actions: JSON.parse(rule.actions_json || '[]'),
      requiresApproval: rule.requires_approval,
    });
  } catch {
    return {
      name: rule.name,
      description: rule.description,
      enabled: rule.enabled,
      trigger: { type: 'item.created' },
      conditions: { match: 'all', rules: [] },
      actions: [{ type: 'add_tag', tag: 'automated' }],
      requiresApproval: rule.requires_approval,
    };
  }
}

export function AutomationsView() {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();

  const { data: rules = [] } = useAutomations();
  const { data: approvals = [] } = usePendingAutomationApprovals();
  const { data: runs = [] } = useAutomationRuns(60);
  const { data: contexts = [] } = useContexts();

  const [tab, setTab] = useState<TabKey>('rules');
  const [nlPrompt, setNlPrompt] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AutomationDraft | null>(null);
  const [draftWarnings, setDraftWarnings] = useState<string[]>([]);

  const broadcastChange = async () => {
    await queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    if (isTauriRuntime()) {
      await emit('nexus://data-changed', { source: 'automations-view' });
    }
  };

  const handleDraftNl = async () => {
    if (!nlPrompt.trim()) return;
    setDrafting(true);
    try {
      const cfg = loadCompanionAiConfig();
      const slugs = contexts.map((c) => c.slug);
      const res =
        cfg.mode === 'connected'
          ? await buildAutomationDraftWithAi(
              nlPrompt,
              await buildCompanionProvider(cfg),
              slugs,
              ACTION_REGISTRY,
            )
          : buildAutomationDraftOffline(nlPrompt, ACTION_REGISTRY);
      setEditingRuleId(null);
      setDraft(res.draft);
      setDraftWarnings(res.warnings);
    } finally {
      setDrafting(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!engine || !draft) return;
    const validated = AutomationDraftSchema.parse({
      ...draft,
      requiresApproval: draft.requiresApproval || ACTION_REGISTRY.hasGatedAction(draft.actions),
    });
    const nextRunAt =
      validated.trigger.type === 'schedule.tick'
        ? new Date(Date.now() + validated.trigger.intervalMinutes * 60_000).toISOString()
        : null;

    if (editingRuleId) {
      await engine.repos.automations.update(editingRuleId, {
        name: validated.name,
        description: validated.description,
        enabled: validated.enabled,
        trigger_type: validated.trigger.type,
        trigger_json: JSON.stringify(validated.trigger),
        conditions_json: JSON.stringify(validated.conditions),
        actions_json: JSON.stringify(validated.actions),
        requires_approval: validated.requiresApproval,
        next_run_at: nextRunAt,
      });
      setNotice(`Updated rule "${validated.name}"`);
    } else {
      await engine.repos.automations.create({
        name: validated.name,
        description: validated.description,
        enabled: validated.enabled,
        trigger_type: validated.trigger.type,
        trigger_json: JSON.stringify(validated.trigger),
        conditions_json: JSON.stringify(validated.conditions),
        actions_json: JSON.stringify(validated.actions),
        requires_approval: validated.requiresApproval,
        next_run_at: nextRunAt,
      });
      setNotice(`Saved rule "${validated.name}"`);
      setNlPrompt('');
    }
    setDraft(null);
    setEditingRuleId(null);
    await broadcastChange();
  };

  const handleRunNow = async (rule: Automation) => {
    if (!engine) return;
    setBusyId(rule.id);
    try {
      const runner = getCompanionAutomationRunner(engine);
      const run = await runner.runManual(rule.id);
      await broadcastChange();
      if (run.status === 'awaiting_approval') {
        setNotice(`Paused in Approvals: "${rule.name}"`);
        setTab('approvals');
      } else {
        setNotice(`Ran "${rule.name}" -> ${run.status} (${run.duration_ms}ms)`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (run: AutomationRun) => {
    if (!engine) return;
    setBusyId(run.id);
    try {
      const res = await getCompanionAutomationRunner(engine).approveRun(run.id);
      await broadcastChange();
      setNotice(
        res.status === 'succeeded'
          ? `Approved & executed "${run.automation_name}"`
          : `Approval failed: ${res.error_text ?? 'See Runs tab'}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (run: AutomationRun) => {
    if (!engine) return;
    setBusyId(run.id);
    try {
      await getCompanionAutomationRunner(engine).rejectRun(run.id);
      await broadcastChange();
      setNotice(`Rejected "${run.automation_name}"`);
    } finally {
      setBusyId(null);
    }
  };

  const handleUndo = async (run: AutomationRun) => {
    if (!engine) return;
    setBusyId(run.id);
    try {
      await getCompanionAutomationRunner(engine).undoRun(run.id);
      await broadcastChange();
      setNotice(`Undid "${run.automation_name}"`);
    } finally {
      setBusyId(null);
    }
  };

  const addAction = (type: ActionStepSpec['type']) => {
    if (!draft) return;
    const defaults: Record<ActionStepSpec['type'], ActionStepSpec> = {
      add_tag: { type: 'add_tag', tag: 'study' },
      link_context: { type: 'link_context', contextSlug: 'study', createIfMissing: true },
      set_status: { type: 'set_status', status: 'active' },
      create_task: { type: 'create_task', titleTemplate: 'Follow up: {{item.title}}' },
      create_note: { type: 'create_note', titleTemplate: 'Note: {{item.title}}' },
      append_to_note: { type: 'append_to_note', textTemplate: '- {{item.title}}' },
      propose_memory: { type: 'propose_memory', factTemplate: 'Tracking {{item.title}}' },
      soft_delete_item: { type: 'soft_delete_item', reason: 'Cleanup rule' },
      summarize_with_ai: { type: 'summarize_with_ai', appendToItem: true },
      trigger_lan_sync: { type: 'trigger_lan_sync' },
    };
    const nextActions = [...draft.actions, ActionStepSpecSchema.parse(defaults[type])];
    setDraft({
      ...draft,
      actions: nextActions,
      requiresApproval: draft.requiresApproval || ACTION_REGISTRY.hasGatedAction(nextActions),
    });
  };

  return (
    <div style={{ maxWidth: 980, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Zap size={20} color="#818cf8" /> Automations &amp; Approval Queue
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Event-driven local workflows with strict Zod validation, approval gates, and reverse-order Undo.
          </p>
        </div>
        <button
          className="nexus-btn nexus-btn-primary"
          onClick={() => {
            setEditingRuleId(null);
            setDraftWarnings([]);
            setDraft({
              name: 'New Automation Rule',
              description: '',
              enabled: true,
              trigger: { type: 'item.created' },
              conditions: { match: 'all', rules: [] },
              actions: [{ type: 'add_tag', tag: 'study' }],
              requiresApproval: false,
            });
          }}
        >
          <Plus size={14} /> New Blank Rule
        </button>
      </div>

      {notice && (
        <div
          className="nexus-card"
          style={{
            padding: '10px 14px',
            borderColor: 'rgba(99, 102, 241, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 13,
          }}
        >
          <span>{notice}</span>
          <button className="nexus-btn" onClick={() => setNotice(null)} style={{ padding: '3px 8px' }}>
            <X size={12} />
          </button>
        </div>
      )}

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 8 }}>
        {(
          [
            { id: 'rules', label: `Rules (${rules.length})` },
            { id: 'approvals', label: `Approvals (${approvals.length})` },
            { id: 'runs', label: `Execution Logs (${runs.length})` },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            className={`nexus-btn ${tab === t.id ? 'nexus-btn-primary' : ''}`}
            onClick={() => setTab(t.id)}
            style={
              t.id === 'approvals' && approvals.length > 0 && tab !== 'approvals'
                ? { borderColor: 'rgba(245,158,11,0.55)', color: '#fcd34d' }
                : undefined
            }
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Inline Draft Editor */}
      {draft && (
        <div className="nexus-card" style={{ borderColor: 'rgba(99,102,241,0.5)', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>{editingRuleId ? 'Edit Automation Rule' : 'Inspect & Save Draft Rule'}</strong>
            <button className="nexus-btn" onClick={() => setDraft(null)}>
              <X size={14} /> Close
            </button>
          </div>
          {draftWarnings.map((w, i) => (
            <div key={i} style={{ fontSize: 12, color: '#fcd34d', background: 'rgba(245,158,11,0.1)', padding: '8px 10px', borderRadius: 8 }}>
              {w}
            </div>
          ))}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 220px', gap: 10 }}>
            <input
              className="nexus-input"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Rule name"
            />
            <select
              className="nexus-input"
              value={draft.trigger.type}
              onChange={(e) => {
                const nextType = e.target.value as AutomationTriggerType;
                setDraft({
                  ...draft,
                  trigger:
                    nextType === 'schedule.tick'
                      ? { type: 'schedule.tick', intervalMinutes: 60 }
                      : ({ type: nextType } as AutomationDraft['trigger']),
                });
              }}
            >
              {TRIGGER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
              <span>Conditions ({draft.conditions.match.toUpperCase()})</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="nexus-btn"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      conditions: {
                        ...draft.conditions,
                        match: draft.conditions.match === 'all' ? 'any' : 'all',
                      },
                    })
                  }
                >
                  Toggle ALL / ANY
                </button>
                <button
                  className="nexus-btn"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      conditions: {
                        ...draft.conditions,
                        rules: [
                          ...draft.conditions.rules,
                          { field: 'item.title', operator: 'contains', value: '' },
                        ],
                      },
                    })
                  }
                >
                  <Plus size={12} /> Condition
                </button>
              </div>
            </div>
            {draft.conditions.rules.map((c, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="nexus-mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {c.field} · {c.operator}
                </span>
                <input
                  className="nexus-input"
                  style={{ flex: 1 }}
                  value={Array.isArray(c.value) ? c.value.join(', ') : (c.value ?? '')}
                  onChange={(e) => {
                    const next = [...draft.conditions.rules];
                    next[idx] = { ...c, value: e.target.value };
                    setDraft({ ...draft, conditions: { ...draft.conditions, rules: next } });
                  }}
                  placeholder="Value or regex"
                />
                <button
                  className="nexus-btn"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      conditions: {
                        ...draft.conditions,
                        rules: draft.conditions.rules.filter((_, i) => i !== idx),
                      },
                    })
                  }
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Actions ({draft.actions.length})</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {draft.actions.map((act, idx) => {
                const gated = ACTION_REGISTRY.getRiskLevel(act.type) === 'requires_approval';
                return (
                  <span
                    key={idx}
                    className="nexus-pill"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      borderColor: gated ? 'rgba(245,158,11,0.5)' : 'rgba(34,197,94,0.4)',
                    }}
                  >
                    {formatAction(act)} ({gated ? 'Approval' : 'Safe'})
                    <button
                      onClick={() =>
                        setDraft({
                          ...draft,
                          actions: draft.actions.filter((_, i) => i !== idx),
                        })
                      }
                      style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', padding: 0 }}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
              {(['add_tag', 'link_context', 'create_task', 'set_status', 'propose_memory', 'summarize_with_ai', 'soft_delete_item'] as const).map(
                (t) => (
                  <button key={t} className="nexus-btn" onClick={() => addAction(t)} style={{ fontSize: 11.5 }}>
                    + {t}
                  </button>
                ),
              )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={draft.requiresApproval}
                onChange={(e) => setDraft({ ...draft, requiresApproval: e.target.checked })}
              />
              Require explicit approval before executing
            </label>
            <button className="nexus-btn nexus-btn-primary" onClick={() => void handleSaveDraft()}>
              <Check size={14} /> Save Rule
            </button>
          </div>
        </div>
      )}

      {tab === 'rules' && (
        <>
          {/* NL Rule Builder */}
          <div className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13.5 }}>
              <Sparkles size={15} color="#818cf8" /> Natural-Language Rule Builder (Offline + Optional AI)
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="nexus-input"
                style={{ flex: 1 }}
                value={nlPrompt}
                onChange={(e) => setNlPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleDraftNl();
                }}
                placeholder="e.g. When a PDF mentions syllabus, tag #study and link @exams"
              />
              <button
                className="nexus-btn nexus-btn-primary"
                disabled={drafting || !nlPrompt.trim()}
                onClick={() => void handleDraftNl()}
              >
                <Sparkles size={13} /> {drafting ? 'Drafting…' : 'Draft Rule'}
              </button>
            </div>
          </div>

          {/* Starter Templates */}
          <div className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Starter Templates (Opt-In)</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
              {AUTOMATION_STARTER_TEMPLATES.map((tpl) => (
                <div
                  key={tpl.id}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 10,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 13 }}>{tpl.draft.name}</strong>
                    <span className="nexus-pill" style={{ fontSize: 10.5 }}>{tpl.badge}</span>
                  </div>
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>{tpl.draft.description}</p>
                  <div>
                    <button
                      className="nexus-btn"
                      onClick={() => {
                        setEditingRuleId(null);
                        setDraftWarnings([]);
                        setDraft(JSON.parse(JSON.stringify(tpl.draft)) as AutomationDraft);
                      }}
                    >
                      Use Template
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Saved Rules */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {rules.map((rule) => {
              const parsed = parseRuleToDraft(rule);
              return (
                <div key={rule.id} className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <div>
                      <strong>{rule.name}</strong>
                      {rule.description && (
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{rule.description}</div>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <label style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={async (e) => {
                            if (!engine) return;
                            await engine.repos.automations.setEnabled(rule.id, e.target.checked);
                            await broadcastChange();
                          }}
                        />
                        Enabled
                      </label>
                      <button
                        className="nexus-btn"
                        disabled={busyId === rule.id}
                        onClick={() => void handleRunNow(rule)}
                      >
                        <Play size={12} /> Run Now
                      </button>
                      <button
                        className="nexus-btn"
                        onClick={() => {
                          setEditingRuleId(rule.id);
                          setDraftWarnings([]);
                          setDraft(parsed);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        className="nexus-btn"
                        onClick={async () => {
                          if (!engine) return;
                          await engine.repos.automations.softDelete(rule.id);
                          await broadcastChange();
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11.5 }}>
                    <span className="nexus-pill">IF {rule.trigger_type}</span>
                    {parsed.actions.map((a, i) => (
                      <span key={i} className="nexus-pill">
                        {formatAction(a)}
                      </span>
                    ))}
                    <span className="nexus-mono" style={{ color: 'var(--text-muted)', marginLeft: 'auto' }}>
                      {rule.run_count} runs
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {tab === 'approvals' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {approvals.length === 0 ? (
            <div className="nexus-card" style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
              No gated automation runs are awaiting approval.
            </div>
          ) : (
            approvals.map((run) => {
              const pending = (() => {
                try {
                  return JSON.parse(run.pending_actions_json) as ActionStepSpec[];
                } catch {
                  return [];
                }
              })();
              return (
                <div
                  key={run.id}
                  className="nexus-card"
                  style={{ borderColor: 'rgba(245,158,11,0.45)', display: 'flex', flexDirection: 'column', gap: 8 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <ShieldAlert size={15} color="#f59e0b" /> {run.automation_name}
                    </strong>
                    <span className="nexus-mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {run.trigger_event_type} · {run.started_at.slice(0, 19).replace('T', ' ')}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {pending.map((a, idx) => (
                      <span key={idx} className="nexus-pill" style={{ borderColor: 'rgba(245,158,11,0.5)', color: '#fcd34d' }}>
                        Pending: {formatAction(a)}
                      </span>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="nexus-btn nexus-btn-primary"
                      disabled={busyId === run.id}
                      onClick={() => void handleApprove(run)}
                    >
                      <Check size={13} /> Approve &amp; Execute
                    </button>
                    <button
                      className="nexus-btn"
                      disabled={busyId === run.id}
                      onClick={() => void handleReject(run)}
                    >
                      <X size={13} /> Reject
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'runs' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {runs.length === 0 ? (
            <div className="nexus-card" style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
              No automation runs recorded yet.
            </div>
          ) : (
            runs.map((run) => {
              const undoSteps = (() => {
                try {
                  return JSON.parse(run.undo_payload_json) as unknown[];
                } catch {
                  return [];
                }
              })();
              const output = (() => {
                try {
                  return JSON.parse(run.output_json) as { steps?: { summary: string }[] };
                } catch {
                  return {};
                }
              })();
              const canUndo = undoSteps.length > 0 && run.status !== 'undone';
              return (
                <div key={run.id} className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <strong>{run.automation_name}</strong>
                      <span className="nexus-mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginLeft: 10 }}>
                        {run.started_at.slice(0, 19).replace('T', ' ')} · {run.duration_ms}ms · {run.trigger_event_type}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="nexus-pill">{run.status}</span>
                      {canUndo && (
                        <button
                          className="nexus-btn"
                          disabled={busyId === run.id}
                          onClick={() => void handleUndo(run)}
                        >
                          <RotateCcw size={12} /> Undo ({undoSteps.length})
                        </button>
                      )}
                    </div>
                  </div>
                  {output.steps?.map((s, idx) => (
                    <div key={idx} style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      • {s.summary}
                    </div>
                  ))}
                  {run.error_text && (
                    <div style={{ fontSize: 12.5, color: '#f87171' }}>Error: {run.error_text}</div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
