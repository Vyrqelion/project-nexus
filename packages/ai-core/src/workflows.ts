import type { AiTaskType, NexusRepositories } from '@nexus/core-schema';
import {
  OfflineDeterministicProvider,
  runOfflineDeterministicWorkflow,
} from './providers/offlineProvider';
import {
  buildGroundedSystemPrompt,
  buildRetrievalBundleFromItems,
  formatBundleForPrompt,
  retrieveForQuestion,
  sanitizeGroundedResponse,
} from './ragEngine';
import {
  GroundedResponseSchema,
  type AIProviderAdapter,
  type GroundedWorkflowResult,
  type RetrievalBundle,
} from './types';

export interface WorkflowDeps {
  repos: NexusRepositories;
  provider?: AIProviderAdapter;
}

const offlineFallback = new OfflineDeterministicProvider();

async function executeGroundedWorkflow(params: {
  deps: WorkflowDeps;
  taskType: AiTaskType;
  taskLabel: string;
  prompt: string;
  bundle: RetrievalBundle;
  targetItemId?: string;
}): Promise<GroundedWorkflowResult> {
  const { deps, taskType, taskLabel, prompt, bundle, targetItemId } = params;
  const adapter = deps.provider ?? offlineFallback;
  const retrievedItemIds = bundle.items.map((i) => i.itemId);
  const t0 = Date.now();

  if (adapter.mode === 'offline' || adapter.id === 'offline') {
    const raw = runOfflineDeterministicWorkflow({
      taskType,
      prompt,
      bundle,
      targetItemId,
    });
    const response = sanitizeGroundedResponse(raw, bundle.items);
    const latencyMs = Math.max(1, Date.now() - t0);

    await deps.repos.aiAudit.record({
      provider: 'offline',
      model_id: adapter.modelId,
      task_type: taskType,
      prompt_preview: prompt,
      sent_item_ids: retrievedItemIds,
      sent_char_count: bundle.totalChars,
      status: 'success',
      latency_ms: latencyMs,
    });

    return {
      taskType,
      response,
      provider: 'offline',
      modelId: adapter.modelId,
      mode: 'offline',
      retrievedItemIds,
      retrievedCount: bundle.items.length,
      excludedPrivateCount: bundle.excludedPrivateCount,
      sentCharCount: bundle.totalChars,
      latencyMs,
    };
  }

  // Connected BYOK provider path with automatic offline fallback on error
  const systemPrompt = buildGroundedSystemPrompt();
  const userPrompt = formatBundleForPrompt(taskLabel, prompt, bundle);
  const sentCharCount = systemPrompt.length + userPrompt.length;

  try {
    const raw = await adapter.completeJson(systemPrompt, userPrompt, GroundedResponseSchema);
    const response = sanitizeGroundedResponse(raw, bundle.items);
    const latencyMs = Math.max(1, Date.now() - t0);

    await deps.repos.aiAudit.record({
      provider: adapter.id,
      model_id: adapter.modelId,
      task_type: taskType,
      prompt_preview: prompt,
      sent_item_ids: retrievedItemIds,
      sent_char_count: sentCharCount,
      status: 'success',
      latency_ms: latencyMs,
    });

    return {
      taskType,
      response,
      provider: adapter.id,
      modelId: adapter.modelId,
      mode: 'connected',
      retrievedItemIds,
      retrievedCount: bundle.items.length,
      excludedPrivateCount: bundle.excludedPrivateCount,
      sentCharCount,
      latencyMs,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Connected AI request failed';
    const latencyMs = Math.max(1, Date.now() - t0);

    await deps.repos.aiAudit.record({
      provider: adapter.id,
      model_id: adapter.modelId,
      task_type: taskType,
      prompt_preview: prompt,
      sent_item_ids: retrievedItemIds,
      sent_char_count: sentCharCount,
      status: 'error',
      error_text: errorMessage,
      latency_ms: latencyMs,
    });

    // Graceful fallback to Offline Deterministic Engine
    const fallbackRaw = runOfflineDeterministicWorkflow({
      taskType,
      prompt,
      bundle,
      targetItemId,
    });
    const response = sanitizeGroundedResponse(fallbackRaw, bundle.items);

    return {
      taskType,
      response,
      provider: 'offline',
      modelId: offlineFallback.modelId,
      mode: 'offline',
      retrievedItemIds,
      retrievedCount: bundle.items.length,
      excludedPrivateCount: bundle.excludedPrivateCount,
      sentCharCount: bundle.totalChars,
      latencyMs,
      fallbackNotice: `Fell back to Offline Engine (${errorMessage})`,
    };
  }
}

export async function askNexus(
  deps: WorkflowDeps,
  question: string,
  scopeContextId?: string,
): Promise<GroundedWorkflowResult> {
  const cleanQuestion = question.trim();
  const bundle = await retrieveForQuestion(deps.repos, cleanQuestion, scopeContextId);
  return executeGroundedWorkflow({
    deps,
    taskType: 'ask',
    taskLabel: 'Answer the user question grounded strictly in their Vault items and approved memories.',
    prompt: cleanQuestion,
    bundle,
  });
}

export async function summarizeItem(
  deps: WorkflowDeps,
  itemId: string,
): Promise<GroundedWorkflowResult> {
  const item = await deps.repos.items.getById(itemId, false);
  const bundle = await buildRetrievalBundleFromItems(
    deps.repos,
    item ? [item] : [],
    item ? item.title : '',
  );
  return executeGroundedWorkflow({
    deps,
    taskType: 'summarize_item',
    taskLabel: 'Summarize this single item concisely with cited facts and any follow-up actions.',
    prompt: item ? `Summarize item: ${item.title}` : `Summarize item ${itemId}`,
    bundle,
    targetItemId: itemId,
  });
}

export async function summarizeContext(
  deps: WorkflowDeps,
  contextId: string,
): Promise<GroundedWorkflowResult> {
  const context = await deps.repos.contexts.getById(contextId, false);
  const items = await deps.repos.contexts.getItemsInContext(contextId, 16);
  const bundle = await buildRetrievalBundleFromItems(
    deps.repos,
    items,
    context ? `${context.name} ${context.description}` : '',
  );
  return executeGroundedWorkflow({
    deps,
    taskType: 'summarize_context',
    taskLabel: 'Synthesize all retrieved items in this Context into an executive summary with citations.',
    prompt: context ? `Summarize Context @${context.slug} (${context.name})` : `Summarize Context ${contextId}`,
    bundle,
  });
}

export async function extractTasksAndTags(
  deps: WorkflowDeps,
  itemId: string,
): Promise<GroundedWorkflowResult> {
  const item = await deps.repos.items.getById(itemId, false);
  const bundle = await buildRetrievalBundleFromItems(
    deps.repos,
    item ? [item] : [],
    item ? item.title : '',
  );
  return executeGroundedWorkflow({
    deps,
    taskType: 'extract_tasks',
    taskLabel:
      'Extract concrete actionable tasks (proposedActions type create_task with payload.title) and relevant tags (proposedActions type add_tag with payload.tag) from this item.',
    prompt: item ? `Extract tasks and tags from: ${item.title}` : `Extract tasks from ${itemId}`,
    bundle,
    targetItemId: itemId,
  });
}
