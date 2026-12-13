import type {
  Automation,
  AutomationRun,
  Item,
  NexusRepositories,
  NexusSqlDriver,
} from '@nexus/core-schema';
import {
  ActionRegistry,
  createDefaultActionRegistry,
  type AutomationRuntimeCallbacks,
  type UndoStepRecord,
} from './actionRegistry';
import type { NexusAutomationEvent } from './eventBus';
import {
  ActionStepSpecSchema,
  ConditionGroupSchema,
  TriggerSpecSchema,
  evaluateConditionGroup,
  extractFileExtension,
  type ActionStepSpec,
  type ConditionGroup,
  type TriggerSpec,
} from './schema';

export interface AutomationRunnerOptions {
  driver: NexusSqlDriver;
  repos: NexusRepositories;
  registry?: ActionRegistry;
  callbacks?: AutomationRuntimeCallbacks;
  onDataMutated?: () => void;
}

export interface RunStepLog {
  stepIndex: number;
  actionType: ActionStepSpec['type'];
  status: 'succeeded' | 'failed' | 'awaiting_approval';
  summary: string;
  error?: string;
}

interface ParsedRule {
  trigger: TriggerSpec;
  conditions: ConditionGroup;
  actions: ActionStepSpec[];
}

function parseRuleDefinition(rule: Automation): ParsedRule {
  const trigger = TriggerSpecSchema.parse(JSON.parse(rule.trigger_json || '{}'));
  const conditions = ConditionGroupSchema.parse(
    JSON.parse(rule.conditions_json || '{"match":"all","rules":[]}'),
  );
  const rawActions = JSON.parse(rule.actions_json || '[]') as unknown[];
  const actions = rawActions.map((a) => ActionStepSpecSchema.parse(a));
  return { trigger, conditions, actions };
}

function triggerMatchesEvent(
  trigger: TriggerSpec,
  event: NexusAutomationEvent,
  item?: Item | null,
): boolean {
  if (trigger.type !== event.type) return false;

  switch (trigger.type) {
    case 'item.created':
    case 'item.updated': {
      if (trigger.itemTypes && trigger.itemTypes.length > 0) {
        const actualType = event.itemType ?? item?.type;
        if (!actualType || !trigger.itemTypes.includes(actualType)) return false;
      }
      return true;
    }
    case 'file.indexed': {
      if (trigger.extensions && trigger.extensions.length > 0) {
        const ext = (event.extension ?? extractFileExtension(item))
          .replace(/^\./, '')
          .toLowerCase();
        const allowed = trigger.extensions.map((e) => e.replace(/^\./, '').toLowerCase());
        if (!ext || !allowed.includes(ext)) return false;
      }
      return true;
    }
    case 'share.received': {
      if (trigger.sourceKind && trigger.sourceKind !== 'any') {
        if (event.sourceKind && event.sourceKind !== trigger.sourceKind) return false;
      }
      return true;
    }
    case 'sync.completed': {
      if (
        trigger.minPulledCount !== undefined &&
        (event.pulledCount ?? 0) < trigger.minPulledCount
      ) {
        return false;
      }
      return true;
    }
    case 'manual.command': {
      if (trigger.commandAlias && event.commandAlias) {
        return trigger.commandAlias.toLowerCase() === event.commandAlias.toLowerCase();
      }
      return true;
    }
    case 'schedule.tick':
      return true;
    default:
      return false;
  }
}

export class AutomationRunner {
  public readonly registry: ActionRegistry;
  private readonly driver: NexusSqlDriver;
  private readonly repos: NexusRepositories;
  private readonly callbacks?: AutomationRuntimeCallbacks;
  private readonly onDataMutated?: () => void;

  constructor(options: AutomationRunnerOptions) {
    this.driver = options.driver;
    this.repos = options.repos;
    this.registry = options.registry ?? createDefaultActionRegistry();
    this.callbacks = options.callbacks;
    this.onDataMutated = options.onDataMutated;
  }

  async handleEvent(event: NexusAutomationEvent): Promise<AutomationRun[]> {
    if (event.meta.origin === 'automation' || event.meta.depth >= 1) {
      return [];
    }

    const rules = await this.repos.automations.list({
      enabledOnly: true,
      triggerType: event.type,
    });
    if (rules.length === 0) return [];

    const item = event.itemId ? await this.repos.items.getById(event.itemId, false) : null;
    const [itemTags, itemContextSlugs] = item
      ? await this.loadItemMetadata(item.id)
      : [[], []];

    const runs: AutomationRun[] = [];

    for (const rule of rules) {
      let parsed: ParsedRule;
      try {
        parsed = parseRuleDefinition(rule);
      } catch {
        continue;
      }

      if (!triggerMatchesEvent(parsed.trigger, event, item)) {
        continue;
      }

      const condResult = evaluateConditionGroup(parsed.conditions, {
        eventType: event.type,
        item,
        itemTags,
        itemContextSlugs,
        extension: event.extension ?? null,
      });

      if (!condResult.matched) {
        continue;
      }

      const run = await this.executeRule(rule, parsed, event, item, condResult.diagnostics);
      runs.push(run);
    }

    return runs;
  }

  async runManual(automationId: string, targetItemId?: string): Promise<AutomationRun> {
    const rule = await this.repos.automations.getById(automationId, false);
    if (!rule) {
      throw new Error(`Automation rule not found: ${automationId}`);
    }

    const parsed = parseRuleDefinition(rule);
    let item: Item | null = null;
    if (targetItemId) {
      item = await this.repos.items.getById(targetItemId, false);
    } else {
      const latest = await this.repos.items.listSummaries({ limit: 1 });
      if (latest[0]) {
        item = await this.repos.items.getById(latest[0].id, false);
      }
    }

    const event: NexusAutomationEvent = {
      type: 'manual.command',
      itemId: item?.id,
      itemType: item?.type,
      timestamp: new Date().toISOString(),
      meta: { origin: 'user', depth: 0 },
    };

    return this.executeRule(rule, parsed, event, item, []);
  }

  async runDueSchedules(nowIso: string = new Date().toISOString()): Promise<AutomationRun[]> {
    const dueRules = await this.repos.automations.listDueScheduled(nowIso);
    const runs: AutomationRun[] = [];
    for (const rule of dueRules) {
      let parsed: ParsedRule;
      try {
        parsed = parseRuleDefinition(rule);
      } catch {
        continue;
      }
      const intervalMinutes =
        parsed.trigger.type === 'schedule.tick' ? parsed.trigger.intervalMinutes : 60;
      const nextRunAt = new Date(
        new Date(nowIso).getTime() + intervalMinutes * 60_000,
      ).toISOString();

      const event: NexusAutomationEvent = {
        type: 'schedule.tick',
        timestamp: nowIso,
        meta: { origin: 'system', depth: 0 },
      };

      const run = await this.executeRule(rule, parsed, event, null, [], nextRunAt);
      runs.push(run);
    }
    return runs;
  }

  async approveRun(runId: string): Promise<AutomationRun> {
    const run = await this.repos.automationRuns.getById(runId);
    if (!run) throw new Error(`Automation run not found: ${runId}`);
    if (run.status !== 'awaiting_approval') {
      throw new Error(`Run ${runId} is not awaiting approval (status: ${run.status})`);
    }

    const t0 = Date.now();
    const input = this.safeJsonParse<{ itemId?: string | null; itemTitle?: string | null }>(
      run.input_json,
      {},
    );
    const prevOutput = this.safeJsonParse<{ steps?: RunStepLog[]; diagnostics?: string[] }>(
      run.output_json,
      {},
    );
    const stepsLog: RunStepLog[] = [...(prevOutput.steps ?? [])];
    const undoSteps: UndoStepRecord[] = this.safeJsonParse<UndoStepRecord[]>(
      run.undo_payload_json,
      [],
    );
    const pendingActionsRaw = this.safeJsonParse<unknown[]>(run.pending_actions_json, []);
    const pendingActions = pendingActionsRaw.map((a) => ActionStepSpecSchema.parse(a));
    const startIndex = run.pending_step_index ?? 0;

    const liveItem = input.itemId
      ? await this.repos.items.getById(input.itemId, false)
      : null;

    let failedError: string | null = null;

    for (let offset = 0; offset < pendingActions.length; offset++) {
      const step = pendingActions[offset];
      if (!step) continue;
      const stepIndex = startIndex + offset;
      const actionDef = this.registry.get(step.type);
      if (!actionDef) {
        failedError = `Unknown action type: ${step.type}`;
        stepsLog.push({
          stepIndex,
          actionType: step.type,
          status: 'failed',
          summary: failedError,
          error: failedError,
        });
        break;
      }

      if (actionDef.requiresTargetItem && input.itemId && !liveItem) {
        failedError = `Target item "${input.itemTitle ?? input.itemId}" was deleted before approval`;
        stepsLog.push({
          stepIndex,
          actionType: step.type,
          status: 'failed',
          summary: failedError,
          error: failedError,
        });
        break;
      }

      try {
        const res = await this.executeActionWithRetry(actionDef, step, {
          driver: this.driver,
          repos: this.repos,
          item: liveItem,
          runId: run.id,
          automationId: run.automation_id,
          automationName: run.automation_name,
          callbacks: this.callbacks,
        });
        stepsLog.push({
          stepIndex,
          actionType: step.type,
          status: 'succeeded',
          summary: res.summary,
        });
        if (res.undoStep) {
          undoSteps.push(res.undoStep);
        }
      } catch (err) {
        failedError = err instanceof Error ? err.message : String(err);
        stepsLog.push({
          stepIndex,
          actionType: step.type,
          status: 'failed',
          summary: `Failed: ${failedError}`,
          error: failedError,
        });
        break;
      }
    }

    const finishedAt = new Date().toISOString();
    const updated = await this.repos.automationRuns.updateRun(run.id, {
      status: failedError ? 'failed' : 'succeeded',
      output_json: JSON.stringify({
        steps: stepsLog,
        diagnostics: prevOutput.diagnostics ?? [],
      }),
      pending_step_index: null,
      pending_actions_json: '[]',
      undo_payload_json: JSON.stringify(undoSteps),
      error_text: failedError,
      duration_ms: run.duration_ms + (Date.now() - t0),
      finished_at: finishedAt,
    });

    await this.repos.activity.record({
      event_type: failedError ? 'automation.failed' : 'automation.approved',
      item_id: liveItem?.id ?? null,
      summary: failedError
        ? `Approved automation "${run.automation_name}" failed: ${failedError}`
        : `Approved & executed automation "${run.automation_name}"`,
      metadata: { run_id: run.id, automation_id: run.automation_id },
    });

    this.onDataMutated?.();
    return updated;
  }

  async rejectRun(runId: string): Promise<AutomationRun> {
    const run = await this.repos.automationRuns.getById(runId);
    if (!run) throw new Error(`Automation run not found: ${runId}`);
    if (run.status !== 'awaiting_approval') {
      throw new Error(`Run ${runId} is not awaiting approval (status: ${run.status})`);
    }

    const updated = await this.repos.automationRuns.updateRun(run.id, {
      status: 'rejected',
      pending_step_index: null,
      pending_actions_json: '[]',
      finished_at: new Date().toISOString(),
    });

    await this.repos.activity.record({
      event_type: 'automation.rejected',
      summary: `Rejected pending automation "${run.automation_name}"`,
      metadata: { run_id: run.id, automation_id: run.automation_id },
    });

    this.onDataMutated?.();
    return updated;
  }

  async undoRun(runId: string): Promise<AutomationRun> {
    const run = await this.repos.automationRuns.getById(runId);
    if (!run) throw new Error(`Automation run not found: ${runId}`);
    if (run.status === 'undone') {
      return run;
    }

    const undoSteps = this.safeJsonParse<UndoStepRecord[]>(run.undo_payload_json, []);
    if (undoSteps.length === 0) {
      throw new Error('This run has no undoable actions recorded');
    }

    const revertedSummaries: string[] = [];
    const undoErrors: string[] = [];

    for (let i = undoSteps.length - 1; i >= 0; i--) {
      const undoStep = undoSteps[i];
      if (!undoStep) continue;
      const actionDef = this.registry.get(undoStep.actionType);
      if (!actionDef) {
        undoErrors.push(`Missing undo handler for ${undoStep.actionType}`);
        continue;
      }
      try {
        const res = await actionDef.undo(
          {
            driver: this.driver,
            repos: this.repos,
            item: null,
            runId: run.id,
            automationId: run.automation_id,
            automationName: run.automation_name,
            callbacks: this.callbacks,
          },
          undoStep,
        );
        revertedSummaries.push(res.revertedSummary);
      } catch (err) {
        undoErrors.push(err instanceof Error ? err.message : String(err));
      }
    }

    const prevOutput = this.safeJsonParse<Record<string, unknown>>(run.output_json, {});
    const updated = await this.repos.automationRuns.updateRun(run.id, {
      status: 'undone',
      output_json: JSON.stringify({
        ...prevOutput,
        reverted: revertedSummaries,
        undoErrors,
      }),
      error_text: undoErrors.length > 0 ? undoErrors.join('; ') : run.error_text,
      finished_at: new Date().toISOString(),
    });

    await this.repos.activity.record({
      event_type: 'automation.undone',
      summary: `Undid automation "${run.automation_name}" (${revertedSummaries.length} step${revertedSummaries.length === 1 ? '' : 's'} reverted)`,
      metadata: { run_id: run.id, automation_id: run.automation_id, revertedSummaries },
    });

    this.onDataMutated?.();
    return updated;
  }

  private async executeRule(
    rule: Automation,
    parsed: ParsedRule,
    event: NexusAutomationEvent,
    item: Item | null,
    diagnostics: string[],
    nextRunAt?: string | null,
  ): Promise<AutomationRun> {
    const t0 = Date.now();
    const startedAt = new Date().toISOString();

    const run = await this.repos.automationRuns.createRun({
      automation_id: rule.id,
      automation_name: rule.name,
      trigger_event_type: event.type,
      status: 'running',
      input_json: JSON.stringify({
        eventType: event.type,
        itemId: item?.id ?? event.itemId ?? null,
        itemTitle: item?.title ?? null,
      }),
      started_at: startedAt,
    });

    const stepsLog: RunStepLog[] = [];
    const undoSteps: UndoStepRecord[] = [];

    for (let i = 0; i < parsed.actions.length; i++) {
      const step = parsed.actions[i];
      if (!step) continue;
      const actionDef = this.registry.get(step.type);

      if (!actionDef) {
        const errMsg = `Unknown action type: ${step.type}`;
        stepsLog.push({
          stepIndex: i,
          actionType: step.type,
          status: 'failed',
          summary: errMsg,
          error: errMsg,
        });
        const failed = await this.repos.automationRuns.updateRun(run.id, {
          status: 'failed',
          output_json: JSON.stringify({ steps: stepsLog, diagnostics }),
          undo_payload_json: JSON.stringify(undoSteps),
          error_text: errMsg,
          duration_ms: Date.now() - t0,
          finished_at: new Date().toISOString(),
        });
        await this.repos.automations.recordRunMetadata(rule.id, startedAt, nextRunAt);
        this.onDataMutated?.();
        return failed;
      }

      const needsApproval = rule.requires_approval || actionDef.riskLevel === 'requires_approval';
      if (needsApproval) {
        const remaining = parsed.actions.slice(i);
        stepsLog.push({
          stepIndex: i,
          actionType: step.type,
          status: 'awaiting_approval',
          summary: `Paused for user approval before "${actionDef.label}"`,
        });

        const paused = await this.repos.automationRuns.updateRun(run.id, {
          status: 'awaiting_approval',
          output_json: JSON.stringify({ steps: stepsLog, diagnostics }),
          pending_step_index: i,
          pending_actions_json: JSON.stringify(remaining),
          undo_payload_json: JSON.stringify(undoSteps),
          duration_ms: Date.now() - t0,
        });
        await this.repos.automations.recordRunMetadata(rule.id, startedAt, nextRunAt);
        this.onDataMutated?.();
        return paused;
      }

      try {
        const res = await this.executeActionWithRetry(actionDef, step, {
          driver: this.driver,
          repos: this.repos,
          item,
          runId: run.id,
          automationId: rule.id,
          automationName: rule.name,
          callbacks: this.callbacks,
        });
        stepsLog.push({
          stepIndex: i,
          actionType: step.type,
          status: 'succeeded',
          summary: res.summary,
        });
        if (res.undoStep) {
          undoSteps.push(res.undoStep);
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        stepsLog.push({
          stepIndex: i,
          actionType: step.type,
          status: 'failed',
          summary: `Failed: ${errMsg}`,
          error: errMsg,
        });
        const failed = await this.repos.automationRuns.updateRun(run.id, {
          status: 'failed',
          output_json: JSON.stringify({ steps: stepsLog, diagnostics }),
          undo_payload_json: JSON.stringify(undoSteps),
          error_text: errMsg,
          duration_ms: Date.now() - t0,
          finished_at: new Date().toISOString(),
        });
        await this.repos.automations.recordRunMetadata(rule.id, startedAt, nextRunAt);
        this.onDataMutated?.();
        return failed;
      }
    }

    const finishedAt = new Date().toISOString();
    const succeeded = await this.repos.automationRuns.updateRun(run.id, {
      status: 'succeeded',
      output_json: JSON.stringify({ steps: stepsLog, diagnostics }),
      undo_payload_json: JSON.stringify(undoSteps),
      duration_ms: Date.now() - t0,
      finished_at: finishedAt,
    });

    await this.repos.automations.recordRunMetadata(rule.id, startedAt, nextRunAt);
    await this.repos.activity.record({
      event_type: 'automation.succeeded',
      item_id: item?.id ?? null,
      summary: `Automation "${rule.name}" ran (${stepsLog.length} step${stepsLog.length === 1 ? '' : 's'})`,
      metadata: { run_id: run.id, automation_id: rule.id },
    });

    this.onDataMutated?.();
    return succeeded;
  }

  private async executeActionWithRetry(
    actionDef: ReturnType<ActionRegistry['get']>,
    step: ActionStepSpec,
    ctx: Parameters<NonNullable<ReturnType<ActionRegistry['get']>>['execute']>[0],
  ) {
    if (!actionDef) {
      throw new Error(`Missing action definition for ${step.type}`);
    }
    try {
      return await actionDef.execute(ctx, step);
    } catch (firstErr) {
      if (actionDef.isTransientCallback) {
        return await actionDef.execute(ctx, step);
      }
      throw firstErr;
    }
  }

  private async loadItemMetadata(itemId: string): Promise<[string[], string[]]> {
    const [tags, ctxEdges] = await Promise.all([
      this.repos.items.getTagsForItem(itemId),
      this.repos.edges.getOutgoing(itemId, 'in_context'),
    ]);
    const contextIds = ctxEdges.map((e) => e.to_id);
    const contexts = contextIds.length > 0 ? await this.repos.contexts.listByIds(contextIds) : [];
    return [
      tags.map((t) => t.name),
      contexts.map((c) => c.slug),
    ];
  }

  private safeJsonParse<T>(raw: string, fallback: T): T {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
}
