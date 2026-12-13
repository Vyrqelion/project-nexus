import { computeWikiLinkDiff, extractWikiLinkTargets } from '@nexus/core-engine';
import type {
  ActivityLogEntry,
  Automation,
  AutomationRun,
  Context,
  CreateContextInput,
  CreateItemInput,
  Item,
  ItemSummary,
  ItemType,
  ListItemsFilter,
  SearchFilters,
  SearchResult,
  Tag,
  TagOrigin,
  UpdateContextInput,
  UpdateItemInput,
} from '@nexus/core-schema';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NexusEngine } from '../db/nexusClient';
import { useNexusStore } from '../store/useNexusStore';
import { emitMobileAutomationEvent } from '../services/automationRuntime';
import { DIAGNOSTICS_QUERY_KEY } from './useDiagnostics';

export const nexusQueryKeys = {
  all: ['nexus'] as const,
  items: (filter?: ListItemsFilter) => ['nexus', 'items', filter ?? {}] as const,
  inbox: () => ['nexus', 'items', 'inbox'] as const,
  itemDetail: (id: string) => ['nexus', 'item', id] as const,
  itemConnections: (id: string) => ['nexus', 'item-connections', id] as const,
  contexts: () => ['nexus', 'contexts'] as const,
  contextDetail: (id: string) => ['nexus', 'context', id] as const,
  search: (query: string, filters?: SearchFilters) =>
    ['nexus', 'search', query, filters ?? {}] as const,
  activity: (limit: number) => ['nexus', 'activity', limit] as const,
  continueItems: () => ['nexus', 'continue'] as const,
};

function requireEngine(engine: NexusEngine | null): NexusEngine {
  if (!engine) {
    throw new Error('NEXUS SQLite engine is not initialized');
  }
  return engine;
}

export interface ItemDetailBundle {
  item: Item | null;
  tags: Tag[];
  contexts: Context[];
}

export interface ContextWithCount extends Context {
  itemCount: number;
}

export interface ContextDetailBundle {
  context: Context | null;
  items: ItemSummary[];
}

export interface ContinueEntry {
  kind: 'context' | 'item';
  id: string;
  title: string;
  subtitle: string;
  accentColor: string | null;
  itemType?: ItemType;
  timestamp: string;
}

export interface ItemConnectionsBundle {
  outgoingItems: Item[];
  incomingItems: Item[];
  contexts: Context[];
}

export function useItemSummaries(filter: ListItemsFilter = {}) {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ItemSummary[]>({
    queryKey: nexusQueryKeys.items(filter),
    queryFn: () => requireEngine(engine).repos.items.listSummaries(filter),
    enabled: Boolean(engine),
  });
}

/** Alias to lightweight listSummaries projection so list views never pull multi-KB text blobs. */
export const useItems = useItemSummaries;

export function useInboxItems() {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ItemSummary[]>({
    queryKey: nexusQueryKeys.inbox(),
    queryFn: () => requireEngine(engine).repos.items.listSummaries({ status: 'inbox', limit: 100 }),
    enabled: Boolean(engine),
  });
}

export function useItemDetail(id: string | undefined) {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ItemDetailBundle>({
    queryKey: nexusQueryKeys.itemDetail(id ?? ''),
    queryFn: async () => {
      const eng = requireEngine(engine);
      if (!id) return { item: null, tags: [], contexts: [] };
      const item = await eng.repos.items.getById(id, false);
      if (!item) return { item: null, tags: [], contexts: [] };

      const [tags, contextEdges] = await Promise.all([
        eng.repos.items.getTagsForItem(id),
        eng.repos.edges.getOutgoing(id, 'in_context'),
      ]);
      const contextIds = contextEdges.map((e) => e.to_id);
      const contexts = await eng.repos.contexts.listByIds(contextIds);
      return { item, tags, contexts };
    },
    enabled: Boolean(engine && id),
  });
}

export function useContexts() {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ContextWithCount[]>({
    queryKey: nexusQueryKeys.contexts(),
    queryFn: async () => {
      const eng = requireEngine(engine);
      const [contexts, counts] = await Promise.all([
        eng.repos.contexts.list({ limit: 100 }),
        eng.repos.contexts.getItemCounts(),
      ]);
      return contexts.map((ctx) => ({
        ...ctx,
        itemCount: counts[ctx.id] ?? 0,
      }));
    },
    enabled: Boolean(engine),
  });
}

export function useContextDetail(id: string | undefined) {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ContextDetailBundle>({
    queryKey: nexusQueryKeys.contextDetail(id ?? ''),
    queryFn: async () => {
      const eng = requireEngine(engine);
      if (!id) return { context: null, items: [] };
      const context = await eng.repos.contexts.getById(id, false);
      if (!context) return { context: null, items: [] };
      const items = await eng.repos.contexts.getItemSummariesInContext(id, 200);
      return { context, items };
    },
    enabled: Boolean(engine && id),
  });
}

export function useSearchItems(query: string, filters: SearchFilters = {}) {
  const engine = useNexusStore((s) => s.engine);
  const trimmed = query.trim();
  return useQuery<SearchResult[]>({
    queryKey: nexusQueryKeys.search(trimmed, filters),
    queryFn: () => requireEngine(engine).repos.search.search(trimmed, filters),
    enabled: Boolean(engine && trimmed.length > 0),
  });
}

export function useRecentActivity(limit: number = 30) {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ActivityLogEntry[]>({
    queryKey: nexusQueryKeys.activity(limit),
    queryFn: () => requireEngine(engine).repos.activity.listRecent(limit),
    enabled: Boolean(engine),
  });
}

export function useContinueItems() {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ContinueEntry[]>({
    queryKey: nexusQueryKeys.continueItems(),
    queryFn: async () => {
      const eng = requireEngine(engine);
      const [contexts, items] = await Promise.all([
        eng.repos.contexts.list({ limit: 6 }),
        eng.repos.items.listSummaries({ limit: 6 }),
      ]);

      const entries: ContinueEntry[] = [];

      for (const ctx of contexts) {
        const ts = ctx.last_opened_at ?? ctx.updated_at;
        entries.push({
          kind: 'context',
          id: ctx.id,
          title: ctx.name,
          subtitle: `@${ctx.slug}`,
          accentColor: ctx.color_token,
          timestamp: ts,
        });
      }

      for (const item of items) {
        if (item.status === 'archived') continue;
        entries.push({
          kind: 'item',
          id: item.id,
          title: item.title,
          subtitle: item.type,
          accentColor: null,
          itemType: item.type,
          timestamp: item.updated_at,
        });
      }

      entries.sort((a, b) => (b.timestamp > a.timestamp ? 1 : -1));
      return entries.slice(0, 3);
    },
    enabled: Boolean(engine),
  });
}

export function useItemConnections(itemId: string | undefined) {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<ItemConnectionsBundle>({
    queryKey: nexusQueryKeys.itemConnections(itemId ?? ''),
    queryFn: async () => {
      const eng = requireEngine(engine);
      if (!itemId) return { outgoingItems: [], incomingItems: [], contexts: [] };

      const oneHop = await eng.repos.edges.getOneHopConnections(itemId);
      const outgoingItemIds = Array.from(
        new Set(
          oneHop.outgoing
            .filter((e) => e.relation_type !== 'in_context')
            .map((e) => e.to_id),
        ),
      );
      const incomingItemIds = Array.from(
        new Set(
          oneHop.incoming
            .filter((e) => e.relation_type !== 'in_context')
            .map((e) => e.from_id),
        ),
      );
      const contextIds = Array.from(
        new Set(
          oneHop.outgoing
            .filter((e) => e.relation_type === 'in_context')
            .map((e) => e.to_id),
        ),
      );

      const [outgoingItems, incomingItems, contexts] = await Promise.all([
        eng.repos.items.listByIds(outgoingItemIds),
        eng.repos.items.listByIds(incomingItemIds),
        eng.repos.contexts.listByIds(contextIds),
      ]);

      return { outgoingItems, incomingItems, contexts };
    },
    enabled: Boolean(engine && itemId),
  });
}

function invalidateAllNexusQueries(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all }),
    queryClient.invalidateQueries({ queryKey: DIAGNOSTICS_QUERY_KEY }),
  ]);
}

export function useCreateItem() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateItemInput) => {
      return requireEngine(engine).repos.items.create(input);
    },
    onSuccess: (created) => {
      invalidateAllNexusQueries(queryClient);
      emitMobileAutomationEvent({
        type: 'item.created',
        itemId: created.id,
        itemType: created.type,
        meta: { origin: 'user', depth: 0 },
      });
    },
  });
}

export function useUpdateItem() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: UpdateItemInput }) => {
      return requireEngine(engine).repos.items.update(id, data);
    },
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: nexusQueryKeys.itemDetail(updated.id) });
      void queryClient.invalidateQueries({ queryKey: ['nexus', 'items'] });
      void queryClient.invalidateQueries({ queryKey: nexusQueryKeys.continueItems() });
      emitMobileAutomationEvent({
        type: 'item.updated',
        itemId: updated.id,
        itemType: updated.type,
        meta: { origin: 'user', depth: 0 },
      });
    },
  });
}

export function useDeleteItem() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      return requireEngine(engine).repos.items.softDelete(id);
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useAddTag() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      itemId,
      tagName,
      origin = 'user',
    }: {
      itemId: string;
      tagName: string;
      origin?: TagOrigin;
    }) => {
      return requireEngine(engine).repos.items.addTag(itemId, tagName, origin);
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useRemoveTag() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ itemId, tagName }: { itemId: string; tagName: string }) => {
      return requireEngine(engine).repos.items.removeTag(itemId, tagName);
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useCreateContext() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateContextInput) => {
      return requireEngine(engine).repos.contexts.create(input);
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useUpdateContext() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: UpdateContextInput }) => {
      return requireEngine(engine).repos.contexts.update(id, data);
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useDeleteContext() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      return requireEngine(engine).repos.contexts.softDelete(id);
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useLinkItemToContext() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      itemId,
      contextId,
      promoteToActive = false,
    }: {
      itemId: string;
      contextId: string;
      promoteToActive?: boolean;
    }) => {
      const eng = requireEngine(engine);
      await eng.repos.edges.link({
        from_id: itemId,
        to_id: contextId,
        relation_type: 'in_context',
      });
      if (promoteToActive) {
        await eng.repos.items.update(itemId, { status: 'active' });
      }
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useUnlinkItemFromContext() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ itemId, contextId }: { itemId: string; contextId: string }) => {
      return requireEngine(engine).repos.edges.unlink(itemId, contextId, 'in_context');
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useSyncWikiLinks() {
  const engine = useNexusStore((s) => s.engine);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ itemId, markdown }: { itemId: string; markdown: string }) => {
      const eng = requireEngine(engine);
      const targetTitles = extractWikiLinkTargets(markdown);

      const resolvedIds: string[] = [];
      for (const title of targetTitles) {
        const target = await eng.repos.items.findByTitle(title);
        if (target && target.id !== itemId) {
          resolvedIds.push(target.id);
        }
      }

      const existingEdges = await eng.repos.edges.getOutgoing(itemId, 'backlink');
      const currentTargetIds = existingEdges.map((e) => e.to_id);
      const diff = computeWikiLinkDiff(currentTargetIds, resolvedIds);

      for (const targetId of diff.toAdd) {
        await eng.repos.edges.link({
          from_id: itemId,
          to_id: targetId,
          relation_type: 'backlink',
        });
      }
      for (const targetId of diff.toRemove) {
        await eng.repos.edges.unlink(itemId, targetId, 'backlink');
      }

      return diff;
    },
    onSuccess: () => invalidateAllNexusQueries(queryClient),
  });
}

export function useAutomations() {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<Automation[]>({
    queryKey: ['nexus', 'automations'],
    queryFn: () => requireEngine(engine).repos.automations.list({ limit: 200 }),
    enabled: Boolean(engine),
  });
}

export function usePendingAutomationApprovals() {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<AutomationRun[]>({
    queryKey: ['nexus', 'automation-approvals'],
    queryFn: () => requireEngine(engine).repos.automationRuns.listPendingApprovals(),
    enabled: Boolean(engine),
  });
}

export function useAutomationRuns(limit: number = 50) {
  const engine = useNexusStore((s) => s.engine);
  return useQuery<AutomationRun[]>({
    queryKey: ['nexus', 'automation-runs', limit],
    queryFn: () => requireEngine(engine).repos.automationRuns.listRecent(limit),
    enabled: Boolean(engine),
  });
}
