import {
  AutomationRunner,
  NexusEventBus,
  type NexusAutomationEvent,
  type NexusEventMeta,
} from '@nexus/core-engine';
import type { QueryClient } from '@tanstack/react-query';
import type { NexusEngine } from '../db/nexusClient';
import { runSummarizeItem } from './aiRuntimeService';
import { syncAllPairedPeers } from './lanSyncService';

let boundEngine: NexusEngine | null = null;
let boundQueryClient: QueryClient | null = null;
let runnerInstance: AutomationRunner | null = null;
let unsubscribeBus: (() => void) | null = null;

export const mobileEventBus = new NexusEventBus();

function invalidateAutomationQueries(): void {
  if (!boundQueryClient) return;
  void boundQueryClient.invalidateQueries({ queryKey: ['nexus', 'items'] });
  void boundQueryClient.invalidateQueries({ queryKey: ['nexus', 'contexts'] });
  void boundQueryClient.invalidateQueries({ queryKey: ['nexus', 'activity'] });
  void boundQueryClient.invalidateQueries({ queryKey: ['nexus', 'continue'] });
  void boundQueryClient.invalidateQueries({ queryKey: ['nexus', 'automations'] });
  void boundQueryClient.invalidateQueries({ queryKey: ['nexus', 'automation-runs'] });
  void boundQueryClient.invalidateQueries({ queryKey: ['nexus', 'automation-approvals'] });
}

export function bindMobileAutomationRuntime(
  engine: NexusEngine,
  queryClient: QueryClient,
): AutomationRunner {
  boundQueryClient = queryClient;
  if (boundEngine === engine && runnerInstance) {
    return runnerInstance;
  }

  boundEngine = engine;
  if (unsubscribeBus) {
    unsubscribeBus();
    unsubscribeBus = null;
  }

  runnerInstance = new AutomationRunner({
    driver: engine.driver,
    repos: engine.repos,
    callbacks: {
      summarizeItemWithAi: async (item, appendToItem) => {
        const result = await runSummarizeItem(engine, item.id);
        const summaryText = result.response.answer.trim();
        if (appendToItem && summaryText) {
          const fresh = await engine.repos.items.getById(item.id, false);
          if (fresh) {
            const nextBody = fresh.body_md.trim()
              ? `${fresh.body_md}\n\n### AI Summary\n${summaryText}`
              : `### AI Summary\n${summaryText}`;
            await engine.repos.items.update(fresh.id, { body_md: nextBody });
          }
        }
        return { summary: summaryText || 'Summary completed' };
      },
      triggerLanSync: async () => {
        const results = await syncAllPairedPeers(engine);
        const pulled = results.reduce((sum, r) => sum + r.pulledCount, 0);
        const pushed = results.reduce((sum, r) => sum + r.pushedCount, 0);
        return { summary: `Synced ${results.length} peer(s): ↑${pushed} ↓${pulled}` };
      },
      onItemCreatedByAutomation: (created, runId) => {
        mobileEventBus.emit({
          type: 'item.created',
          itemId: created.id,
          itemType: created.type,
          meta: { origin: 'automation', depth: 1, sourceAutomationRunId: runId },
        });
      },
    },
    onDataMutated: invalidateAutomationQueries,
  });

  unsubscribeBus = mobileEventBus.subscribe(async (event) => {
    if (!runnerInstance) return;
    await runnerInstance.handleEvent(event);
  });

  return runnerInstance;
}

export function getMobileAutomationRunner(engine: NexusEngine): AutomationRunner {
  if (runnerInstance && boundEngine === engine) {
    return runnerInstance;
  }
  return new AutomationRunner({
    driver: engine.driver,
    repos: engine.repos,
    onDataMutated: invalidateAutomationQueries,
  });
}

export function emitMobileAutomationEvent(
  event: Omit<NexusAutomationEvent, 'timestamp' | 'meta'> & {
    meta?: Partial<NexusEventMeta>;
  },
): void {
  mobileEventBus.emit(event);
}

export async function runDueMobileSchedules(engine: NexusEngine): Promise<void> {
  try {
    const runner = getMobileAutomationRunner(engine);
    await runner.runDueSchedules();
  } catch {
    // Non-blocking foreground catch-up: never crash app startup
  }
}
