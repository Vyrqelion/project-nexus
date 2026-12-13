import { summarizeItem } from '@nexus/ai-core';
import {
  AutomationRunner,
  NexusEventBus,
  type NexusAutomationEvent,
  type NexusEventMeta,
} from '@nexus/core-engine';
import type { QueryClient } from '@tanstack/react-query';
import { emit } from '@tauri-apps/api/event';
import type { CompanionEngine } from '../db/bootstrap';
import { isTauriRuntime } from '../db/browserFallbackDriver';
import { COMPANION_KEYS } from '../hooks/useCompanionData';
import { buildCompanionProvider } from './companionAiService';

let boundEngine: CompanionEngine | null = null;
let boundQueryClient: QueryClient | null = null;
let runnerInstance: AutomationRunner | null = null;
let unsubscribeBus: (() => void) | null = null;

export const companionEventBus = new NexusEventBus();

function notifyCompanionMutated(): void {
  if (boundQueryClient) {
    void boundQueryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
  }
  if (isTauriRuntime()) {
    void emit('nexus://data-changed', { source: 'automation' });
  }
}

export function bindCompanionAutomationRuntime(
  engine: CompanionEngine,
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
        const provider = await buildCompanionProvider();
        const res = await summarizeItem({ repos: engine.repos, provider }, item.id);
        const answer = res.response.answer.trim();
        if (appendToItem && answer) {
          const fresh = await engine.repos.items.getById(item.id, false);
          if (fresh) {
            const nextBody = fresh.body_md.trim()
              ? `${fresh.body_md}\n\n### AI Summary\n${answer}`
              : `### AI Summary\n${answer}`;
            await engine.repos.items.update(fresh.id, { body_md: nextBody });
          }
        }
        return { summary: answer || 'Summary completed' };
      },
      onItemCreatedByAutomation: (created, runId) => {
        companionEventBus.emit({
          type: 'item.created',
          itemId: created.id,
          itemType: created.type,
          meta: { origin: 'automation', depth: 1, sourceAutomationRunId: runId },
        });
      },
    },
    onDataMutated: notifyCompanionMutated,
  });

  unsubscribeBus = companionEventBus.subscribe(async (event) => {
    if (!runnerInstance) return;
    await runnerInstance.handleEvent(event);
  });

  return runnerInstance;
}

export function getCompanionAutomationRunner(engine: CompanionEngine): AutomationRunner {
  if (runnerInstance && boundEngine === engine) {
    return runnerInstance;
  }
  return new AutomationRunner({
    driver: engine.driver,
    repos: engine.repos,
    onDataMutated: notifyCompanionMutated,
  });
}

export function emitCompanionAutomationEvent(
  event: Omit<NexusAutomationEvent, 'timestamp' | 'meta'> & {
    meta?: Partial<NexusEventMeta>;
  },
): void {
  companionEventBus.emit(event);
}

export async function runDueCompanionSchedules(engine: CompanionEngine): Promise<void> {
  try {
    const runner = getCompanionAutomationRunner(engine);
    await runner.runDueSchedules();
  } catch {
    // Non-blocking foreground catch-up
  }
}
