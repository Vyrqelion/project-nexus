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
  type ConditionField,
  type ConditionOperator,
  type ConditionRule,
} from '@nexus/core-engine';
import type { Automation, AutomationRun } from '@nexus/core-schema';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useAutomationRuns,
  useAutomations,
  useContexts,
  usePendingAutomationApprovals,
} from '../src/hooks/useNexusData';
import { resolveActiveProvider } from '../src/services/aiRuntimeService';
import { getMobileAutomationRunner } from '../src/services/automationRuntime';
import { useNexusStore } from '../src/store/useNexusStore';
import { theme } from '../src/theme';

type TabKey = 'rules' | 'approvals' | 'runs';

const ACTION_REGISTRY = createDefaultActionRegistry();

const TRIGGER_LABELS: Record<AutomationTriggerType, string> = {
  'item.created': 'Item Created',
  'item.updated': 'Item Updated',
  'file.indexed': 'File Indexed',
  'share.received': 'Share Received',
  'sync.completed': 'Sync Completed',
  'schedule.tick': 'Schedule Tick',
  'manual.command': 'Manual Command',
};

const TRIGGER_OPTIONS: AutomationTriggerType[] = [
  'item.created',
  'item.updated',
  'file.indexed',
  'share.received',
  'sync.completed',
  'schedule.tick',
  'manual.command',
];

function formatActionSummary(step: ActionStepSpec): string {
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
      return `Append "${step.textTemplate.slice(0, 28)}"`;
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

function createBlankDraft(): AutomationDraft {
  return {
    name: 'New Automation Rule',
    description: '',
    enabled: true,
    trigger: { type: 'item.created' },
    conditions: { match: 'all', rules: [] },
    actions: [{ type: 'add_tag', tag: 'study' }],
    requiresApproval: false,
  };
}

export default function AutomationsScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<TabKey>('rules');
  const [nlPrompt, setNlPrompt] = useState('');
  const [draftingNl, setDraftingNl] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Rule Editor modal state
  const [editorVisible, setEditorVisible] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AutomationDraft>(createBlankDraft);
  const [draftWarnings, setDraftWarnings] = useState<string[]>([]);

  const { data: rules = [] } = useAutomations();
  const { data: approvals = [] } = usePendingAutomationApprovals();
  const { data: runs = [] } = useAutomationRuns(50);
  const { data: contexts = [] } = useContexts();

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['nexus', 'automations'] }),
      queryClient.invalidateQueries({ queryKey: ['nexus', 'automation-runs'] }),
      queryClient.invalidateQueries({ queryKey: ['nexus', 'automation-approvals'] }),
      queryClient.invalidateQueries({ queryKey: ['nexus', 'items'] }),
      queryClient.invalidateQueries({ queryKey: ['nexus', 'activity'] }),
    ]);
  };

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const handleDraftFromNl = async () => {
    if (!nlPrompt.trim()) return;
    setDraftingNl(true);
    try {
      const { adapter, config } = await resolveActiveProvider();
      const slugs = contexts.map((c) => c.slug);
      const result =
        config.mode === 'connected'
          ? await buildAutomationDraftWithAi(nlPrompt, adapter, slugs, ACTION_REGISTRY)
          : buildAutomationDraftOffline(nlPrompt, ACTION_REGISTRY);

      setEditingRuleId(null);
      setDraft(result.draft);
      setDraftWarnings(result.warnings);
      setEditorVisible(true);
    } catch {
      const offline = buildAutomationDraftOffline(nlPrompt, ACTION_REGISTRY);
      setEditingRuleId(null);
      setDraft(offline.draft);
      setDraftWarnings(offline.warnings);
      setEditorVisible(true);
    } finally {
      setDraftingNl(false);
    }
  };

  const openBlankEditor = () => {
    setEditingRuleId(null);
    setDraft(createBlankDraft());
    setDraftWarnings([]);
    setEditorVisible(true);
  };

  const openEditRule = (rule: Automation) => {
    setEditingRuleId(rule.id);
    setDraft(parseRuleToDraft(rule));
    setDraftWarnings([]);
    setEditorVisible(true);
  };

  const openTemplateDraft = (templateDraft: AutomationDraft) => {
    setEditingRuleId(null);
    setDraft(JSON.parse(JSON.stringify(templateDraft)) as AutomationDraft);
    setDraftWarnings([]);
    setEditorVisible(true);
  };

  const handleSaveDraft = async () => {
    if (!engine) return;
    try {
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
        showToast(`Updated "${validated.name}"`);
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
        showToast(`Saved rule "${validated.name}"`);
        setNlPrompt('');
      }
      setEditorVisible(false);
      await refreshAll();
    } catch (err) {
      Alert.alert('Invalid Rule', err instanceof Error ? err.message : 'Check rule fields');
    }
  };

  const handleToggleRule = async (rule: Automation, next: boolean) => {
    if (!engine) return;
    await engine.repos.automations.setEnabled(rule.id, next);
    await refreshAll();
  };

  const handleRunNow = async (rule: Automation) => {
    if (!engine) return;
    setBusyId(rule.id);
    try {
      const runner = getMobileAutomationRunner(engine);
      const run = await runner.runManual(rule.id);
      await refreshAll();
      if (run.status === 'awaiting_approval') {
        showToast(`Paused in Approvals: "${rule.name}"`);
        setActiveTab('approvals');
      } else if (run.status === 'succeeded') {
        showToast(`Ran "${rule.name}" (${run.duration_ms}ms)`);
      } else {
        showToast(`Run ${run.status}: ${run.error_text ?? 'Check logs'}`);
      }
    } catch (err) {
      Alert.alert('Run Failed', err instanceof Error ? err.message : 'Failed to run rule');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRule = (rule: Automation) => {
    if (!engine) return;
    Alert.alert('Delete Rule', `Delete "${rule.name}"?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          await engine.repos.automations.softDelete(rule.id);
          await refreshAll();
          showToast(`Deleted "${rule.name}"`);
        },
      },
    ]);
  };

  const handleApproveRun = async (run: AutomationRun) => {
    if (!engine) return;
    setBusyId(run.id);
    try {
      const runner = getMobileAutomationRunner(engine);
      const res = await runner.approveRun(run.id);
      await refreshAll();
      showToast(
        res.status === 'succeeded'
          ? `Approved & executed "${run.automation_name}"`
          : `Failed: ${res.error_text ?? 'See Runs tab'}`,
      );
    } catch (err) {
      Alert.alert('Approval Error', err instanceof Error ? err.message : 'Failed to approve');
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectRun = async (run: AutomationRun) => {
    if (!engine) return;
    setBusyId(run.id);
    try {
      const runner = getMobileAutomationRunner(engine);
      await runner.rejectRun(run.id);
      await refreshAll();
      showToast(`Rejected "${run.automation_name}"`);
    } finally {
      setBusyId(null);
    }
  };

  const handleUndoRun = async (run: AutomationRun) => {
    if (!engine) return;
    setBusyId(run.id);
    try {
      const runner = getMobileAutomationRunner(engine);
      await runner.undoRun(run.id);
      await refreshAll();
      showToast(`Undid "${run.automation_name}"`);
    } catch (err) {
      Alert.alert('Undo Failed', err instanceof Error ? err.message : 'Cannot undo this run');
    } finally {
      setBusyId(null);
    }
  };

  const addConditionRow = () => {
    const nextRule: ConditionRule = { field: 'item.title', operator: 'contains', value: '' };
    setDraft((prev) => ({
      ...prev,
      conditions: { ...prev.conditions, rules: [...prev.conditions.rules, nextRule] },
    }));
  };

  const addActionStep = (type: ActionStepSpec['type']) => {
    const stepMap: Record<ActionStepSpec['type'], ActionStepSpec> = {
      add_tag: { type: 'add_tag', tag: 'study' },
      link_context: { type: 'link_context', contextSlug: 'study', createIfMissing: true },
      set_status: { type: 'set_status', status: 'active' },
      create_task: { type: 'create_task', titleTemplate: 'Follow up: {{item.title}}' },
      create_note: { type: 'create_note', titleTemplate: 'Note: {{item.title}}' },
      append_to_note: { type: 'append_to_note', textTemplate: '- {{item.title}}' },
      propose_memory: { type: 'propose_memory', factTemplate: 'Noted {{item.title}}' },
      soft_delete_item: { type: 'soft_delete_item', reason: 'Rule cleanup' },
      summarize_with_ai: { type: 'summarize_with_ai', appendToItem: true },
      trigger_lan_sync: { type: 'trigger_lan_sync' },
    };
    const nextStep = ActionStepSpecSchema.parse(stepMap[type]);
    setDraft((prev) => {
      const nextActions = [...prev.actions, nextStep];
      return {
        ...prev,
        actions: nextActions,
        requiresApproval: prev.requiresApproval || ACTION_REGISTRY.hasGatedAction(nextActions),
      };
    });
  };

  const activeCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.iconBtn}>
          <ArrowLeft size={18} color={theme.textPrimary} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Automations</Text>
          <Text style={styles.headerSub}>
            {activeCount} active rule{activeCount === 1 ? '' : 's'} · {approvals.length} pending approval
          </Text>
        </View>
        <Pressable onPress={openBlankEditor} style={styles.primaryPillBtn}>
          <Plus size={14} color="#fff" />
          <Text style={styles.primaryPillText}>New Rule</Text>
        </Pressable>
      </View>

      {toast && (
        <View style={styles.toastBar}>
          <Zap size={13} color={theme.accent} />
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}

      {/* Segmented Tabs */}
      <View style={styles.tabBar}>
        {(
          [
            { key: 'rules', label: `Rules (${rules.length})` },
            { key: 'approvals', label: `Approvals (${approvals.length})` },
            { key: 'runs', label: `Runs (${runs.length})` },
          ] as const
        ).map((t) => {
          const active = activeTab === t.key;
          const isAmber = t.key === 'approvals' && approvals.length > 0;
          return (
            <Pressable
              key={t.key}
              onPress={() => setActiveTab(t.key)}
              style={[
                styles.tabBtn,
                active && styles.tabBtnActive,
                isAmber && !active && styles.tabBtnAmber,
              ]}
            >
              <Text
                style={[
                  styles.tabText,
                  active && styles.tabTextActive,
                  isAmber && !active && { color: theme.warning },
                ]}
              >
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 36 }]}
        keyboardShouldPersistTaps="handled"
      >
        {activeTab === 'rules' && (
          <>
            {/* Natural-Language Rule Builder */}
            <View style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Sparkles size={15} color={theme.accent} />
                <Text style={styles.cardTitle}>Natural-Language Rule Builder</Text>
              </View>
              <TextInput
                value={nlPrompt}
                onChangeText={setNlPrompt}
                placeholder="e.g. When a PDF mentions syllabus, tag #study and link @exams"
                placeholderTextColor={theme.textMuted}
                multiline
                style={styles.nlInput}
              />
              <View style={styles.nlFooter}>
                <Text style={styles.helperText}>Works 100% offline · Zod-validated draft</Text>
                <Pressable
                  onPress={handleDraftFromNl}
                  disabled={draftingNl || !nlPrompt.trim()}
                  style={[
                    styles.primaryPillBtn,
                    (!nlPrompt.trim() || draftingNl) && { opacity: 0.45 },
                  ]}
                >
                  {draftingNl ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <>
                      <Sparkles size={13} color="#fff" />
                      <Text style={styles.primaryPillText}>Draft Rule</Text>
                    </>
                  )}
                </Pressable>
              </View>
            </View>

            {/* Collapsible Starter Templates */}
            <View style={styles.card}>
              <Pressable
                onPress={() => setShowTemplates((v) => !v)}
                style={styles.cardHeaderRow}
              >
                <Zap size={14} color={theme.textSecondary} />
                <Text style={[styles.cardTitle, { flex: 1 }]}>
                  Starter Templates ({AUTOMATION_STARTER_TEMPLATES.length} opt-in)
                </Text>
                {showTemplates ? (
                  <ChevronUp size={16} color={theme.textMuted} />
                ) : (
                  <ChevronDown size={16} color={theme.textMuted} />
                )}
              </Pressable>
              {showTemplates && (
                <View style={{ gap: 10, marginTop: 10 }}>
                  {AUTOMATION_STARTER_TEMPLATES.map((tpl) => (
                    <View key={tpl.id} style={styles.templateRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.ruleName}>{tpl.draft.name}</Text>
                        <Text style={styles.ruleDesc}>{tpl.draft.description}</Text>
                        <Text style={styles.monoMeta}>{tpl.badge}</Text>
                      </View>
                      <Pressable
                        onPress={() => openTemplateDraft(tpl.draft)}
                        style={styles.outlineBtn}
                      >
                        <Text style={styles.outlineBtnText}>Use</Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              )}
            </View>

            {/* Rules List */}
            {rules.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>No Automation Rules Yet</Text>
                <Text style={styles.emptySub}>
                  Type a plain-English rule above or tap Starter Templates to create your first
                  local workflow.
                </Text>
              </View>
            ) : (
              rules.map((rule) => {
                const parsed = parseRuleToDraft(rule);
                return (
                  <View key={rule.id} style={styles.card}>
                    <View style={styles.ruleTopRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.ruleName}>{rule.name}</Text>
                        {!!rule.description && (
                          <Text style={styles.ruleDesc} numberOfLines={2}>
                            {rule.description}
                          </Text>
                        )}
                      </View>
                      <Switch
                        value={rule.enabled}
                        onValueChange={(v) => void handleToggleRule(rule, v)}
                        trackColor={{ false: '#222632', true: theme.accent }}
                        thumbColor="#fff"
                      />
                    </View>

                    <View style={styles.pillRow}>
                      <View style={styles.pill}>
                        <Text style={styles.pillText}>
                          IF {TRIGGER_LABELS[parsed.trigger.type] ?? rule.trigger_type}
                        </Text>
                      </View>
                      {parsed.actions.map((act, idx) => (
                        <View key={idx} style={styles.pill}>
                          <Text style={styles.pillText}>{formatActionSummary(act)}</Text>
                        </View>
                      ))}
                      {rule.requires_approval && (
                        <View style={[styles.pill, styles.pillAmber]}>
                          <Text style={[styles.pillText, { color: theme.warning }]}>
                            Approval Gate
                          </Text>
                        </View>
                      )}
                    </View>

                    <View style={styles.ruleFooter}>
                      <Text style={styles.monoMeta}>
                        {rule.run_count} run{rule.run_count === 1 ? '' : 's'}
                      </Text>
                      <View style={styles.actionRow}>
                        <Pressable
                          onPress={() => void handleRunNow(rule)}
                          disabled={busyId === rule.id}
                          style={styles.outlineBtn}
                        >
                          <Play size={12} color={theme.textPrimary} />
                          <Text style={styles.outlineBtnText}>Run Now</Text>
                        </Pressable>
                        <Pressable onPress={() => openEditRule(rule)} style={styles.outlineBtn}>
                          <Text style={styles.outlineBtnText}>Edit</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => handleDeleteRule(rule)}
                          style={styles.iconBtnSmall}
                        >
                          <Trash2 size={14} color={theme.danger} />
                        </Pressable>
                      </View>
                    </View>
                  </View>
                );
              })
            )}
          </>
        )}

        {activeTab === 'approvals' && (
          <>
            {approvals.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>Approval Queue Clear</Text>
                <Text style={styles.emptySub}>
                  Approval-gated actions (soft-delete, AI summary, LAN sync) pause here before
                  executing.
                </Text>
              </View>
            ) : (
              approvals.map((run) => {
                const input = (() => {
                  try {
                    return JSON.parse(run.input_json) as { itemTitle?: string | null };
                  } catch {
                    return {};
                  }
                })();
                const pending = (() => {
                  try {
                    return JSON.parse(run.pending_actions_json) as ActionStepSpec[];
                  } catch {
                    return [];
                  }
                })();
                return (
                  <View key={run.id} style={[styles.card, { borderColor: 'rgba(245,158,11,0.45)' }]}>
                    <View style={styles.cardHeaderRow}>
                      <ShieldAlert size={15} color={theme.warning} />
                      <Text style={[styles.ruleName, { flex: 1 }]}>{run.automation_name}</Text>
                      <Text style={styles.monoMeta}>{run.trigger_event_type}</Text>
                    </View>
                    {!!input.itemTitle && (
                      <Text style={styles.ruleDesc}>Item: {input.itemTitle}</Text>
                    )}
                    <View style={styles.pillRow}>
                      {pending.map((act, idx) => (
                        <View key={idx} style={[styles.pill, styles.pillAmber]}>
                          <Text style={[styles.pillText, { color: theme.warning }]}>
                            Pending: {formatActionSummary(act)}
                          </Text>
                        </View>
                      ))}
                    </View>
                    <View style={[styles.actionRow, { marginTop: 10 }]}>
                      <Pressable
                        onPress={() => void handleApproveRun(run)}
                        disabled={busyId === run.id}
                        style={[styles.primaryPillBtn, { flex: 1, justifyContent: 'center' }]}
                      >
                        <Check size={14} color="#fff" />
                        <Text style={styles.primaryPillText}>Approve & Execute</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => void handleRejectRun(run)}
                        disabled={busyId === run.id}
                        style={[styles.outlineBtn, { paddingHorizontal: 14 }]}
                      >
                        <X size={14} color={theme.danger} />
                        <Text style={[styles.outlineBtnText, { color: theme.danger }]}>Reject</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })
            )}
          </>
        )}

        {activeTab === 'runs' && (
          <>
            {runs.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>No Execution Logs Yet</Text>
                <Text style={styles.emptySub}>
                  Trigger a rule via Quick Capture or tap Run Now on any rule to see execution logs
                  and Undo controls.
                </Text>
              </View>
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
                    return JSON.parse(run.output_json) as {
                      steps?: { summary: string; status: string }[];
                    };
                  } catch {
                    return {};
                  }
                })();
                const canUndo = undoSteps.length > 0 && run.status !== 'undone';
                const statusColor =
                  run.status === 'succeeded'
                    ? theme.success
                    : run.status === 'awaiting_approval'
                      ? theme.warning
                      : run.status === 'failed'
                        ? theme.danger
                        : theme.textMuted;

                return (
                  <View key={run.id} style={styles.card}>
                    <View style={styles.ruleTopRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.ruleName}>{run.automation_name}</Text>
                        <Text style={styles.monoMeta}>
                          {run.started_at.slice(0, 19).replace('T', ' ')} · {run.duration_ms}ms ·{' '}
                          {run.trigger_event_type}
                        </Text>
                      </View>
                      <View style={[styles.pill, { borderColor: statusColor }]}>
                        <Text style={[styles.pillText, { color: statusColor }]}>{run.status}</Text>
                      </View>
                    </View>

                    {output.steps?.map((s, idx) => (
                      <Text key={idx} style={styles.stepLine}>
                        • {s.summary}
                      </Text>
                    ))}
                    {!!run.error_text && (
                      <Text style={[styles.stepLine, { color: theme.danger }]}>
                        Error: {run.error_text}
                      </Text>
                    )}

                    {canUndo && (
                      <View style={{ marginTop: 8, alignItems: 'flex-start' }}>
                        <Pressable
                          onPress={() => void handleUndoRun(run)}
                          disabled={busyId === run.id}
                          style={styles.outlineBtn}
                        >
                          <RotateCcw size={12} color={theme.textPrimary} />
                          <Text style={styles.outlineBtnText}>
                            Undo ({undoSteps.length} step{undoSteps.length === 1 ? '' : 's'})
                          </Text>
                        </Pressable>
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </>
        )}
      </ScrollView>

      {/* Rule Editor Modal */}
      <Modal
        visible={editorVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setEditorVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom + 16 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {editingRuleId ? 'Edit Automation Rule' : 'Inspect & Save Rule'}
              </Text>
              <Pressable onPress={() => setEditorVisible(false)} style={styles.iconBtn}>
                <X size={18} color={theme.textPrimary} />
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 480 }} contentContainerStyle={{ gap: 12 }}>
              {draftWarnings.map((w, i) => (
                <View key={i} style={styles.warningBox}>
                  <Text style={styles.warningText}>{w}</Text>
                </View>
              ))}

              <View>
                <Text style={styles.fieldLabel}>Rule Name</Text>
                <TextInput
                  value={draft.name}
                  onChangeText={(v) => setDraft((p) => ({ ...p, name: v }))}
                  style={styles.input}
                  placeholderTextColor={theme.textMuted}
                />
              </View>

              <View>
                <Text style={styles.fieldLabel}>Trigger Event</Text>
                <View style={styles.pillRow}>
                  {TRIGGER_OPTIONS.map((t) => {
                    const active = draft.trigger.type === t;
                    return (
                      <Pressable
                        key={t}
                        onPress={() =>
                          setDraft((p) => ({
                            ...p,
                            trigger:
                              t === 'schedule.tick'
                                ? { type: 'schedule.tick', intervalMinutes: 60 }
                                : ({ type: t } as AutomationDraft['trigger']),
                          }))
                        }
                        style={[styles.pill, active && styles.pillActive]}
                      >
                        <Text style={[styles.pillText, active && { color: '#fff' }]}>
                          {TRIGGER_LABELS[t]}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View>
                <View style={styles.cardHeaderRow}>
                  <Text style={[styles.fieldLabel, { flex: 1, marginBottom: 0 }]}>
                    Conditions ({draft.conditions.match.toUpperCase()})
                  </Text>
                  <Pressable
                    onPress={() =>
                      setDraft((p) => ({
                        ...p,
                        conditions: {
                          ...p.conditions,
                          match: p.conditions.match === 'all' ? 'any' : 'all',
                        },
                      }))
                    }
                    style={styles.outlineBtn}
                  >
                    <Text style={styles.outlineBtnText}>
                      Switch to {draft.conditions.match === 'all' ? 'ANY' : 'ALL'}
                    </Text>
                  </Pressable>
                  <Pressable onPress={addConditionRow} style={styles.outlineBtn}>
                    <Plus size={12} color={theme.textPrimary} />
                    <Text style={styles.outlineBtnText}>Add</Text>
                  </Pressable>
                </View>
                {draft.conditions.rules.map((c, idx) => (
                  <View key={idx} style={styles.condRow}>
                    <Text style={styles.monoMeta}>
                      {c.field} · {c.operator}
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 6, marginTop: 4 }}>
                      <TextInput
                        value={Array.isArray(c.value) ? c.value.join(', ') : (c.value ?? '')}
                        onChangeText={(val) =>
                          setDraft((p) => {
                            const next = [...p.conditions.rules];
                            next[idx] = { ...c, value: val };
                            return { ...p, conditions: { ...p.conditions, rules: next } };
                          })
                        }
                        placeholder="Match value or regex..."
                        placeholderTextColor={theme.textMuted}
                        style={[styles.input, { flex: 1, paddingVertical: 6 }]}
                      />
                      <Pressable
                        onPress={() =>
                          setDraft((p) => ({
                            ...p,
                            conditions: {
                              ...p.conditions,
                              rules: p.conditions.rules.filter((_, i) => i !== idx),
                            },
                          }))
                        }
                        style={styles.iconBtnSmall}
                      >
                        <Trash2 size={14} color={theme.danger} />
                      </Pressable>
                    </View>
                  </View>
                ))}
              </View>

              <View>
                <Text style={styles.fieldLabel}>Actions ({draft.actions.length})</Text>
                {draft.actions.map((act, idx) => {
                  const risk = ACTION_REGISTRY.getRiskLevel(act.type);
                  return (
                    <View key={idx} style={styles.condRow}>
                      <View style={styles.cardHeaderRow}>
                        <Text style={[styles.ruleName, { flex: 1, fontSize: 13 }]}>
                          {formatActionSummary(act)}
                        </Text>
                        <View
                          style={[
                            styles.pill,
                            risk === 'requires_approval' ? styles.pillAmber : styles.pillSafe,
                          ]}
                        >
                          <Text
                            style={[
                              styles.pillText,
                              {
                                color:
                                  risk === 'requires_approval' ? theme.warning : theme.success,
                              },
                            ]}
                          >
                            {risk === 'requires_approval' ? 'Requires Approval' : 'Safe'}
                          </Text>
                        </View>
                        <Pressable
                          onPress={() =>
                            setDraft((p) => ({
                              ...p,
                              actions: p.actions.filter((_, i) => i !== idx),
                            }))
                          }
                          style={styles.iconBtnSmall}
                        >
                          <Trash2 size={13} color={theme.danger} />
                        </Pressable>
                      </View>
                    </View>
                  );
                })}
                <View style={[styles.pillRow, { marginTop: 6 }]}>
                  {(
                    [
                      'add_tag',
                      'link_context',
                      'create_task',
                      'set_status',
                      'propose_memory',
                      'summarize_with_ai',
                      'soft_delete_item',
                    ] as const
                  ).map((t) => (
                    <Pressable key={t} onPress={() => addActionStep(t)} style={styles.outlineBtn}>
                      <Plus size={11} color={theme.textPrimary} />
                      <Text style={styles.outlineBtnText}>{t}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              <View style={styles.ruleTopRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.ruleName}>Require Approval Before Running</Text>
                  <Text style={styles.helperText}>
                    Pauses this rule in the Approval Queue before actions execute.
                  </Text>
                </View>
                <Switch
                  value={draft.requiresApproval}
                  onValueChange={(v) => setDraft((p) => ({ ...p, requiresApproval: v }))}
                  trackColor={{ false: '#222632', true: theme.warning }}
                  thumbColor="#fff"
                />
              </View>
            </ScrollView>

            <Pressable onPress={() => void handleSaveDraft()} style={styles.saveFullBtn}>
              <Check size={16} color="#fff" />
              <Text style={styles.saveFullBtnText}>
                {editingRuleId ? 'Save Changes' : 'Save Automation Rule'}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#07080B' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  headerTitle: { color: theme.textPrimary, fontSize: 18, fontWeight: '700' },
  headerSub: { color: theme.textMuted, fontSize: 12, marginTop: 1 },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#111319',
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnSmall: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#111319',
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: theme.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  primaryPillText: { color: '#fff', fontSize: 12.5, fontWeight: '700' },
  toastBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: 'rgba(99,102,241,0.4)',
  },
  toastText: { color: theme.textPrimary, fontSize: 12.5, flex: 1 },
  tabBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 6,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#111319',
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: 'center',
  },
  tabBtnActive: {
    backgroundColor: 'rgba(99,102,241,0.18)',
    borderColor: theme.accent,
  },
  tabBtnAmber: {
    borderColor: 'rgba(245,158,11,0.5)',
  },
  tabText: { color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' },
  tabTextActive: { color: '#fff' },
  scrollContent: { padding: 16, gap: 12 },
  card: {
    backgroundColor: '#111319',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 14,
    gap: 8,
  },
  cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { color: theme.textPrimary, fontSize: 14, fontWeight: '700' },
  nlInput: {
    backgroundColor: '#07080B',
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    padding: 10,
    color: theme.textPrimary,
    fontSize: 13.5,
    minHeight: 54,
    textAlignVertical: 'top',
  },
  nlFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  helperText: { color: theme.textMuted, fontSize: 11.5 },
  templateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: theme.border,
  },
  ruleTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  ruleName: { color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' },
  ruleDesc: { color: theme.textSecondary, fontSize: 12.5, marginTop: 2 },
  monoMeta: { color: theme.textMuted, fontSize: 11, fontFamily: 'monospace', marginTop: 2 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: '#0A0C12',
    borderWidth: 1,
    borderColor: theme.border,
  },
  pillActive: { backgroundColor: theme.accent, borderColor: theme.accent },
  pillAmber: { borderColor: 'rgba(245,158,11,0.5)', backgroundColor: 'rgba(245,158,11,0.1)' },
  pillSafe: { borderColor: 'rgba(34,197,94,0.4)', backgroundColor: 'rgba(34,197,94,0.08)' },
  pillText: { color: theme.textSecondary, fontSize: 11, fontWeight: '600' },
  ruleFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: theme.border,
  },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  outlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#0A0C12',
    borderWidth: 1,
    borderColor: theme.border,
  },
  outlineBtnText: { color: theme.textPrimary, fontSize: 11.5, fontWeight: '600' },
  stepLine: { color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 },
  emptyBox: {
    backgroundColor: '#111319',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 24,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { color: theme.textPrimary, fontSize: 15, fontWeight: '700' },
  emptySub: { color: theme.textMuted, fontSize: 12.5, textAlign: 'center', lineHeight: 18 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#111319',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: theme.border,
    padding: 16,
    gap: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: { color: theme.textPrimary, fontSize: 16, fontWeight: '700' },
  fieldLabel: { color: theme.textSecondary, fontSize: 12, fontWeight: '700', marginBottom: 6 },
  input: {
    backgroundColor: '#07080B',
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: theme.textPrimary,
    fontSize: 13.5,
  },
  condRow: {
    backgroundColor: '#0A0C12',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 10,
    marginTop: 6,
  },
  warningBox: {
    backgroundColor: 'rgba(245,158,11,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.4)',
    borderRadius: 10,
    padding: 10,
  },
  warningText: { color: theme.warning, fontSize: 12 },
  saveFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: theme.accent,
    paddingVertical: 13,
    borderRadius: 12,
  },
  saveFullBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
});
