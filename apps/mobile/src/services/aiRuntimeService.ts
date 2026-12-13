import {
  askNexus,
  extractTasksAndTags,
  GeminiProvider,
  OfflineDeterministicProvider,
  OpenAiCompatibleProvider,
  summarizeContext,
  summarizeItem,
  type AIProviderAdapter,
  type GroundedWorkflowResult,
  type ProposedAction,
  type ProviderConnectionResult,
} from '@nexus/ai-core';
import type { NexusEngine } from '../db/nexusClient';
import { getProviderApiKey, loadAiConfig, type NexusAiConfig } from './aiConfigService';

const offlineProvider = new OfflineDeterministicProvider();

export async function resolveActiveProvider(
  overrideConfig?: NexusAiConfig,
): Promise<{ adapter: AIProviderAdapter; config: NexusAiConfig; hasKey: boolean }> {
  const config = overrideConfig ?? (await loadAiConfig());
  const apiKey = await getProviderApiKey(config.provider);
  const hasKey = Boolean(apiKey);

  if (config.mode === 'offline') {
    return { adapter: offlineProvider, config, hasKey };
  }

  if (config.provider === 'gemini') {
    if (!apiKey) {
      return { adapter: offlineProvider, config, hasKey: false };
    }
    return {
      adapter: new GeminiProvider({
        apiKey,
        modelId: config.modelId,
      }),
      config,
      hasKey: true,
    };
  }

  // OpenAI-compatible (API key optional for local Ollama LAN endpoints)
  if (!config.customBaseUrl.trim()) {
    return { adapter: offlineProvider, config, hasKey };
  }

  return {
    adapter: new OpenAiCompatibleProvider({
      baseUrl: config.customBaseUrl,
      modelId: config.modelId,
      apiKey: apiKey ?? undefined,
    }),
    config,
    hasKey,
  };
}

export async function runAskNexus(
  engine: NexusEngine,
  question: string,
  scopeContextId?: string,
): Promise<GroundedWorkflowResult> {
  const { adapter } = await resolveActiveProvider();
  return askNexus({ repos: engine.repos, provider: adapter }, question, scopeContextId);
}

export async function runSummarizeItem(
  engine: NexusEngine,
  itemId: string,
): Promise<GroundedWorkflowResult> {
  const { adapter } = await resolveActiveProvider();
  return summarizeItem({ repos: engine.repos, provider: adapter }, itemId);
}

export async function runSummarizeContext(
  engine: NexusEngine,
  contextId: string,
): Promise<GroundedWorkflowResult> {
  const { adapter } = await resolveActiveProvider();
  return summarizeContext({ repos: engine.repos, provider: adapter }, contextId);
}

export async function runExtractTasksAndTags(
  engine: NexusEngine,
  itemId: string,
): Promise<GroundedWorkflowResult> {
  const { adapter } = await resolveActiveProvider();
  return extractTasksAndTags({ repos: engine.repos, provider: adapter }, itemId);
}

export async function testActiveProviderConnection(
  overrideConfig?: NexusAiConfig,
): Promise<ProviderConnectionResult> {
  const { adapter, config, hasKey } = await resolveActiveProvider(overrideConfig);
  if (config.mode === 'connected' && config.provider === 'gemini' && !hasKey) {
    return {
      ok: false,
      latencyMs: 0,
      message: 'Save a Gemini API key first to test Connected mode.',
    };
  }
  return adapter.testConnection();
}

/**
 * Executes a single user-approved proposed action against local SQLite.
 * Never called automatically without explicit user tap.
 */
export async function executeProposedAction(
  engine: NexusEngine,
  action: ProposedAction,
  fallbackItemId?: string,
  fallbackContextId?: string,
): Promise<string> {
  if (action.type === 'create_task') {
    const title = String(action.payload.title ?? action.label.replace(/^\+\s*Task:\s*/i, '')).trim();
    if (!title) throw new Error('Task title is empty');
    const created = await engine.repos.items.create({
      type: 'task',
      title,
      body_md: '',
      status: 'inbox',
    });
    const sourceItemId =
      typeof action.payload.sourceItemId === 'string' ? action.payload.sourceItemId : fallbackItemId;
    if (sourceItemId) {
      await engine.repos.edges.link({
        from_id: created.id,
        to_id: sourceItemId,
        relation_type: 'derived_from',
        created_by: 'ai',
      });
    }
    if (fallbackContextId) {
      await engine.repos.edges.link({
        from_id: created.id,
        to_id: fallbackContextId,
        relation_type: 'in_context',
        created_by: 'ai',
      });
    }
    return `Created task "${created.title}"`;
  }

  if (action.type === 'add_tag') {
    const tag = String(action.payload.tag ?? '').trim().replace(/^#/, '');
    const targetId =
      typeof action.payload.itemId === 'string' ? action.payload.itemId : fallbackItemId;
    if (!tag || !targetId) {
      throw new Error('Missing target item or tag name');
    }
    await engine.repos.items.addTag(targetId, tag, 'ai');
    return `Applied tag #${tag}`;
  }

  if (action.type === 'create_note') {
    const title = String(action.payload.title ?? action.label).trim() || 'AI Note';
    const bodyMd = String(action.payload.body_md ?? action.payload.body ?? '');
    const created = await engine.repos.items.create({
      type: 'note',
      title,
      body_md: bodyMd,
      status: 'active',
    });
    if (fallbackContextId) {
      await engine.repos.edges.link({
        from_id: created.id,
        to_id: fallbackContextId,
        relation_type: 'in_context',
        created_by: 'ai',
      });
    }
    return `Created note "${created.title}"`;
  }

  throw new Error(`Unsupported action type: ${String(action.type)}`);
}
