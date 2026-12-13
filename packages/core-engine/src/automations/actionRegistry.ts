import {
  refreshItemFts,
  type Item,
  type ItemStatus,
  type NexusRepositories,
  type NexusSqlDriver,
} from '@nexus/core-schema';
import { z } from 'zod';
import {
  ActionStepSpecSchema,
  type ActionRiskLevel,
  type ActionStepSpec,
} from './schema';
import { renderAutomationTemplate } from './template';

export interface UndoStepRecord {
  actionType: ActionStepSpec['type'];
  label: string;
  payload: Record<string, unknown>;
}

export interface ActionExecutionResult {
  summary: string;
  output: Record<string, unknown>;
  undoStep?: UndoStepRecord;
}

export interface ActionUndoResult {
  revertedSummary: string;
}

export interface AutomationRuntimeCallbacks {
  summarizeItemWithAi?: (item: Item, appendToItem: boolean) => Promise<{ summary: string }>;
  triggerLanSync?: (peerDeviceId?: string) => Promise<{ summary: string }>;
  onItemCreatedByAutomation?: (item: Item, runId: string) => void;
}

export interface ActionExecutionContext {
  driver: NexusSqlDriver;
  repos: NexusRepositories;
  item?: Item | null;
  runId: string;
  automationId: string;
  automationName: string;
  callbacks?: AutomationRuntimeCallbacks;
}

export interface RegisteredAction<T extends ActionStepSpec = ActionStepSpec> {
  type: T['type'];
  label: string;
  description: string;
  riskLevel: ActionRiskLevel;
  requiresTargetItem: boolean;
  isTransientCallback?: boolean;
  inputSchema: z.ZodType<T>;
  execute: (ctx: ActionExecutionContext, params: T) => Promise<ActionExecutionResult>;
  undo: (ctx: ActionExecutionContext, undoStep: UndoStepRecord) => Promise<ActionUndoResult>;
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, '').toLowerCase();
}

function normalizeSlug(slug: string): string {
  return slug
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function titleFromSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export class ActionRegistry {
  private readonly actions = new Map<ActionStepSpec['type'], RegisteredAction<ActionStepSpec>>();

  register<T extends ActionStepSpec>(action: RegisteredAction<T>): void {
    this.actions.set(action.type, action as unknown as RegisteredAction<ActionStepSpec>);
  }

  get(type: ActionStepSpec['type']): RegisteredAction<ActionStepSpec> | undefined {
    return this.actions.get(type);
  }

  list(): RegisteredAction<ActionStepSpec>[] {
    return Array.from(this.actions.values());
  }

  getRiskLevel(type: ActionStepSpec['type']): ActionRiskLevel {
    return this.actions.get(type)?.riskLevel ?? 'requires_approval';
  }

  hasGatedAction(steps: readonly ActionStepSpec[]): boolean {
    return steps.some((step) => this.getRiskLevel(step.type) === 'requires_approval');
  }
}

export function createDefaultActionRegistry(): ActionRegistry {
  const registry = new ActionRegistry();

  registry.register({
    type: 'add_tag',
    label: 'Add Tag',
    description: 'Attach a normalized #tag to the triggering item',
    riskLevel: 'safe',
    requiresTargetItem: true,
    inputSchema: ActionStepSpecSchema.options[0],
    execute: async (ctx, params) => {
      if (!ctx.item) throw new Error('add_tag requires a target item');
      const tagName = normalizeTag(params.tag);
      const existingTags = await ctx.repos.items.getTagsForItem(ctx.item.id);
      const wasAlreadyPresent = existingTags.some((t) => t.name.toLowerCase() === tagName);
      if (!wasAlreadyPresent) {
        await ctx.repos.items.addTag(ctx.item.id, tagName, 'rule');
      }
      return {
        summary: wasAlreadyPresent ? `Tag #${tagName} already present` : `Added tag #${tagName}`,
        output: { itemId: ctx.item.id, tagName, wasAlreadyPresent },
        undoStep: {
          actionType: 'add_tag',
          label: `Remove tag #${tagName}`,
          payload: { itemId: ctx.item.id, tagName, wasAlreadyPresent },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const itemId = String(undoStep.payload.itemId ?? '');
      const tagName = String(undoStep.payload.tagName ?? '');
      const wasAlreadyPresent = Boolean(undoStep.payload.wasAlreadyPresent);
      if (!wasAlreadyPresent && itemId && tagName) {
        await ctx.repos.items.removeTag(itemId, tagName);
        return { revertedSummary: `Removed tag #${tagName}` };
      }
      return { revertedSummary: `Kept pre-existing tag #${tagName}` };
    },
  });

  registry.register({
    type: 'link_context',
    label: 'Link to Context',
    description: 'Link the triggering item to a Context hub (@slug)',
    riskLevel: 'safe',
    requiresTargetItem: true,
    inputSchema: ActionStepSpecSchema.options[1],
    execute: async (ctx, params) => {
      if (!ctx.item) throw new Error('link_context requires a target item');
      const slug = normalizeSlug(params.contextSlug);
      let context = await ctx.repos.contexts.getBySlug(slug);
      let createdContextId: string | undefined;
      if (!context) {
        if (params.createIfMissing === false) {
          throw new Error(`Context @${slug} does not exist`);
        }
        context = await ctx.repos.contexts.create({
          name: titleFromSlug(slug) || slug,
          slug,
          description: `Auto-created by automation "${ctx.automationName}"`,
        });
        createdContextId = context.id;
      }
      const existingEdges = await ctx.repos.edges.getOutgoing(ctx.item.id, 'in_context');
      const existing = existingEdges.find((e) => e.to_id === context.id);
      if (existing) {
        return {
          summary: `Already linked to @${context.slug}`,
          output: { itemId: ctx.item.id, contextId: context.id, edgeId: existing.id },
          undoStep: {
            actionType: 'link_context',
            label: `Already linked to @${context.slug}`,
            payload: { itemId: ctx.item.id, contextId: context.id, edgeId: null },
          },
        };
      }
      const edge = await ctx.repos.edges.link({
        from_id: ctx.item.id,
        to_id: context.id,
        relation_type: 'in_context',
        created_by: 'automation',
      });
      return {
        summary: `Linked to @${context.slug}`,
        output: { itemId: ctx.item.id, contextId: context.id, edgeId: edge.id, createdContextId },
        undoStep: {
          actionType: 'link_context',
          label: `Unlink from @${context.slug}`,
          payload: {
            itemId: ctx.item.id,
            contextId: context.id,
            edgeId: edge.id,
            createdContextId: createdContextId ?? null,
          },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const edgeId = undoStep.payload.edgeId ? String(undoStep.payload.edgeId) : null;
      const itemId = String(undoStep.payload.itemId ?? '');
      const contextId = String(undoStep.payload.contextId ?? '');
      if (edgeId && itemId && contextId) {
        await ctx.repos.edges.unlink(itemId, contextId, 'in_context');
        return { revertedSummary: `Unlinked context edge ${edgeId}` };
      }
      return { revertedSummary: 'No new context edge to unlink' };
    },
  });

  registry.register({
    type: 'set_status',
    label: 'Set Item Status',
    description: 'Move item to inbox, active, or archived',
    riskLevel: 'safe',
    requiresTargetItem: true,
    inputSchema: ActionStepSpecSchema.options[2],
    execute: async (ctx, params) => {
      if (!ctx.item) throw new Error('set_status requires a target item');
      const previousStatus = ctx.item.status;
      if (previousStatus !== params.status) {
        await ctx.repos.items.update(ctx.item.id, { status: params.status });
      }
      return {
        summary: `Set status to ${params.status}`,
        output: { itemId: ctx.item.id, previousStatus, nextStatus: params.status },
        undoStep: {
          actionType: 'set_status',
          label: `Restore status to ${previousStatus}`,
          payload: { itemId: ctx.item.id, previousStatus },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const itemId = String(undoStep.payload.itemId ?? '');
      const previousStatus = String(undoStep.payload.previousStatus ?? 'inbox') as ItemStatus;
      if (itemId) {
        await ctx.repos.items.update(itemId, { status: previousStatus });
      }
      return { revertedSummary: `Restored status to ${previousStatus}` };
    },
  });

  registry.register({
    type: 'create_task',
    label: 'Create Task',
    description: 'Create a follow-up task from a template',
    riskLevel: 'safe',
    requiresTargetItem: false,
    inputSchema: ActionStepSpecSchema.options[3],
    execute: async (ctx, params) => {
      const title = renderAutomationTemplate(params.titleTemplate, { item: ctx.item }).trim() || 'Follow-up Task';
      const bodyMd = params.bodyTemplate
        ? renderAutomationTemplate(params.bodyTemplate, { item: ctx.item })
        : ctx.item
          ? `Created by automation "${ctx.automationName}" from [[${ctx.item.title}]].`
          : `Created by automation "${ctx.automationName}".`;

      const created = await ctx.repos.items.create({
        type: 'task',
        title,
        body_md: bodyMd,
        status: 'inbox',
        tags: (params.tags ?? []).map(normalizeTag).filter(Boolean),
        tagOrigin: 'rule',
      });

      if (params.contextSlug) {
        const slug = normalizeSlug(params.contextSlug);
        const context =
          (await ctx.repos.contexts.getBySlug(slug)) ??
          (await ctx.repos.contexts.create({ name: titleFromSlug(slug) || slug, slug }));
        await ctx.repos.edges.link({
          from_id: created.id,
          to_id: context.id,
          relation_type: 'in_context',
          created_by: 'automation',
        });
      }

      if (ctx.item) {
        await ctx.repos.edges.link({
          from_id: created.id,
          to_id: ctx.item.id,
          relation_type: 'derived_from',
          created_by: 'automation',
        });
      }

      ctx.callbacks?.onItemCreatedByAutomation?.(created, ctx.runId);

      return {
        summary: `Created task "${created.title}"`,
        output: { createdItemId: created.id, title: created.title },
        undoStep: {
          actionType: 'create_task',
          label: `Delete task "${created.title}"`,
          payload: { createdItemId: created.id },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const createdItemId = String(undoStep.payload.createdItemId ?? '');
      if (createdItemId) {
        await ctx.repos.items.softDelete(createdItemId);
      }
      return { revertedSummary: `Soft-deleted created task ${createdItemId}` };
    },
  });

  registry.register({
    type: 'create_note',
    label: 'Create Note',
    description: 'Create a Markdown note from a template',
    riskLevel: 'safe',
    requiresTargetItem: false,
    inputSchema: ActionStepSpecSchema.options[4],
    execute: async (ctx, params) => {
      const title = renderAutomationTemplate(params.titleTemplate, { item: ctx.item }).trim() || 'Automated Note';
      const bodyMd = params.bodyTemplate
        ? renderAutomationTemplate(params.bodyTemplate, { item: ctx.item })
        : '';

      const created = await ctx.repos.items.create({
        type: 'note',
        title,
        body_md: bodyMd,
        status: 'active',
        tags: (params.tags ?? []).map(normalizeTag).filter(Boolean),
        tagOrigin: 'rule',
      });

      if (params.contextSlug) {
        const slug = normalizeSlug(params.contextSlug);
        const context =
          (await ctx.repos.contexts.getBySlug(slug)) ??
          (await ctx.repos.contexts.create({ name: titleFromSlug(slug) || slug, slug }));
        await ctx.repos.edges.link({
          from_id: created.id,
          to_id: context.id,
          relation_type: 'in_context',
          created_by: 'automation',
        });
      }

      ctx.callbacks?.onItemCreatedByAutomation?.(created, ctx.runId);

      return {
        summary: `Created note "${created.title}"`,
        output: { createdItemId: created.id, title: created.title },
        undoStep: {
          actionType: 'create_note',
          label: `Delete note "${created.title}"`,
          payload: { createdItemId: created.id },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const createdItemId = String(undoStep.payload.createdItemId ?? '');
      if (createdItemId) {
        await ctx.repos.items.softDelete(createdItemId);
      }
      return { revertedSummary: `Soft-deleted created note ${createdItemId}` };
    },
  });

  registry.register({
    type: 'append_to_note',
    label: 'Append to Note',
    description: 'Append formatted text to an existing note',
    riskLevel: 'safe',
    requiresTargetItem: false,
    inputSchema: ActionStepSpecSchema.options[5],
    execute: async (ctx, params) => {
      let target: Item | null = null;
      if (params.targetItemId) {
        target = await ctx.repos.items.getById(params.targetItemId);
      } else if (params.targetTitle) {
        target = await ctx.repos.items.findByTitle(params.targetTitle);
      } else if (ctx.item) {
        target = await ctx.repos.items.getById(ctx.item.id);
      }
      if (!target) {
        throw new Error('append_to_note target note not found');
      }
      const previousBodyMd = target.body_md;
      const snippet = renderAutomationTemplate(params.textTemplate, { item: ctx.item });
      const nextBodyMd = previousBodyMd.trim().length > 0 ? `${previousBodyMd}\n\n${snippet}` : snippet;
      await ctx.repos.items.update(target.id, { body_md: nextBodyMd });
      return {
        summary: `Appended text to "${target.title}"`,
        output: { itemId: target.id, appendedChars: snippet.length },
        undoStep: {
          actionType: 'append_to_note',
          label: `Revert append on "${target.title}"`,
          payload: { itemId: target.id, previousBodyMd },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const itemId = String(undoStep.payload.itemId ?? '');
      const previousBodyMd = String(undoStep.payload.previousBodyMd ?? '');
      if (itemId) {
        await ctx.repos.items.update(itemId, { body_md: previousBodyMd });
      }
      return { revertedSummary: `Restored previous note body on ${itemId}` };
    },
  });

  registry.register({
    type: 'propose_memory',
    label: 'Propose Memory Fact',
    description: 'Propose a pending derived memory for user review',
    riskLevel: 'safe',
    requiresTargetItem: false,
    inputSchema: ActionStepSpecSchema.options[6],
    execute: async (ctx, params) => {
      const fact = renderAutomationTemplate(params.factTemplate, { item: ctx.item }).trim();
      if (!fact) throw new Error('propose_memory rendered empty fact');
      const mem = await ctx.repos.memories.create({
        category: 'automation',
        content: fact,
        tier: 'derived',
        approvalStatus: 'pending',
        sourceItemIds: ctx.item ? [ctx.item.id] : [],
      });
      return {
        summary: `Proposed memory: "${fact.slice(0, 60)}"`,
        output: { memoryId: mem.id },
        undoStep: {
          actionType: 'propose_memory',
          label: 'Remove proposed memory',
          payload: { memoryId: mem.id },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const memoryId = String(undoStep.payload.memoryId ?? '');
      if (memoryId) {
        await ctx.repos.memories.remove(memoryId);
      }
      return { revertedSummary: `Removed proposed memory ${memoryId}` };
    },
  });

  registry.register({
    type: 'soft_delete_item',
    label: 'Soft-Delete Item',
    description: 'Move triggering item to soft-deleted tombstone (requires approval)',
    riskLevel: 'requires_approval',
    requiresTargetItem: true,
    inputSchema: ActionStepSpecSchema.options[7],
    execute: async (ctx, params) => {
      if (!ctx.item) throw new Error('soft_delete_item requires a target item');
      const liveItem = await ctx.repos.items.getById(ctx.item.id, false);
      if (!liveItem) {
        throw new Error(`Target item "${ctx.item.title}" no longer exists or was already deleted`);
      }
      await ctx.repos.items.softDelete(liveItem.id);
      return {
        summary: `Soft-deleted "${liveItem.title}"${params.reason ? ` (${params.reason})` : ''}`,
        output: { itemId: liveItem.id, reason: params.reason ?? null },
        undoStep: {
          actionType: 'soft_delete_item',
          label: `Restore deleted item "${liveItem.title}"`,
          payload: { itemId: liveItem.id },
        },
      };
    },
    undo: async (ctx, undoStep) => {
      const itemId = String(undoStep.payload.itemId ?? '');
      if (itemId) {
        const now = new Date().toISOString();
        await ctx.driver.withTransaction(async (tx) => {
          await tx.run(
            'UPDATE items SET deleted_at = NULL, updated_at = ? WHERE id = ?',
            [now, itemId],
          );
          await refreshItemFts(tx, itemId);
        });
      }
      return { revertedSummary: `Restored soft-deleted item ${itemId}` };
    },
  });

  registry.register({
    type: 'summarize_with_ai',
    label: 'Summarize with AI',
    description: 'Generate grounded summary via @nexus/ai-core (honors #private exclusion)',
    riskLevel: 'requires_approval',
    requiresTargetItem: true,
    isTransientCallback: true,
    inputSchema: ActionStepSpecSchema.options[8],
    execute: async (ctx, params) => {
      if (!ctx.item) throw new Error('summarize_with_ai requires a target item');
      const liveItem = await ctx.repos.items.getById(ctx.item.id, false);
      if (!liveItem) {
        throw new Error(`Target item "${ctx.item.title}" was deleted before AI summary ran`);
      }
      const tags = await ctx.repos.items.getTagsForItem(liveItem.id);
      const isPrivate = tags.some(
        (t) => t.name.toLowerCase() === 'private' || t.name.toLowerCase() === 'secret',
      );
      if (isPrivate) {
        throw new Error('Blocked: item is tagged #private or #secret');
      }
      const previousBodyMd = liveItem.body_md;
      const appendToItem = params.appendToItem !== false;
      if (ctx.callbacks?.summarizeItemWithAi) {
        const res = await ctx.callbacks.summarizeItemWithAi(liveItem, appendToItem);
        return {
          summary: res.summary,
          output: { itemId: liveItem.id, summary: res.summary, appended: appendToItem },
          undoStep: appendToItem
            ? {
                actionType: 'summarize_with_ai',
                label: 'Revert appended AI summary',
                payload: { itemId: liveItem.id, previousBodyMd },
              }
            : undefined,
        };
      }
      const sourceText = (liveItem.body_md || liveItem.extracted_text || liveItem.title).trim();
      const excerpt = sourceText.slice(0, 280).replace(/\s+/g, ' ');
      const summaryLine = `AI Summary (${new Date().toISOString().slice(0, 10)}): ${excerpt}`;
      if (appendToItem) {
        const nextBody = previousBodyMd.trim()
          ? `${previousBodyMd}\n\n---\n${summaryLine}`
          : summaryLine;
        await ctx.repos.items.update(liveItem.id, { body_md: nextBody });
      }
      return {
        summary: summaryLine,
        output: { itemId: liveItem.id, summary: summaryLine, appended: appendToItem },
        undoStep: appendToItem
          ? {
              actionType: 'summarize_with_ai',
              label: 'Revert appended AI summary',
              payload: { itemId: liveItem.id, previousBodyMd },
            }
          : undefined,
      };
    },
    undo: async (ctx, undoStep) => {
      const itemId = String(undoStep.payload.itemId ?? '');
      const previousBodyMd = String(undoStep.payload.previousBodyMd ?? '');
      if (itemId) {
        await ctx.repos.items.update(itemId, { body_md: previousBodyMd });
      }
      return { revertedSummary: `Reverted AI summary on ${itemId}` };
    },
  });

  registry.register({
    type: 'trigger_lan_sync',
    label: 'Trigger LAN Sync',
    description: 'Initiate encrypted local Wi-Fi sync with paired peer',
    riskLevel: 'requires_approval',
    requiresTargetItem: false,
    isTransientCallback: true,
    inputSchema: ActionStepSpecSchema.options[9],
    execute: async (ctx, params) => {
      if (!ctx.callbacks?.triggerLanSync) {
        return {
          summary: 'LAN Sync callback not bound in current runtime (skipped)',
          output: { peerDeviceId: params.peerDeviceId ?? null, skipped: true },
        };
      }
      const res = await ctx.callbacks.triggerLanSync(params.peerDeviceId);
      return {
        summary: res.summary,
        output: { peerDeviceId: params.peerDeviceId ?? null, summary: res.summary },
      };
    },
    undo: async () => ({ revertedSummary: 'LAN sync cannot be undone' }),
  });

  return registry;
}
