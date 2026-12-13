import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { useEffect } from 'react';
import { isTauriRuntime } from '../db/browserFallbackDriver';
import { useCompanionStore } from '../db/bootstrap';

export const COMPANION_KEYS = {
  all: ['companion'] as const,
  items: (filter?: string) => ['companion', 'items', filter ?? 'all'] as const,
  item: (id: string) => ['companion', 'item', id] as const,
  contexts: () => ['companion', 'contexts'] as const,
  contextItems: (id: string) => ['companion', 'context-items', id] as const,
  activity: () => ['companion', 'activity'] as const,
  memories: () => ['companion', 'memories'] as const,
  audit: () => ['companion', 'ai-audit'] as const,
  folders: () => ['companion', 'watched-folders'] as const,
  stats: () => ['companion', 'stats'] as const,
  automations: () => ['companion', 'automations'] as const,
  automationApprovals: () => ['companion', 'automation-approvals'] as const,
  automationRuns: (limit: number) => ['companion', 'automation-runs', limit] as const,
};

/** Subscribes to cross-window `nexus://data-changed` Tauri events and invalidates React Query cache. */
export function useCrossWindowSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    void listen('nexus://data-changed', () => {
      void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
    };
  }, [queryClient]);
}

export function useContexts() {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.contexts(),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.contexts.list(),
  });
}

export function useRecentItems(limit = 50) {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.items(`recent-${limit}`),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.items.list({ limit }),
  });
}

export function useInboxItems() {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.items('inbox'),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.items.list({ status: 'inbox', limit: 100 }),
  });
}

export function useActivityLog(limit = 30) {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.activity(),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.activity.listRecent(limit),
  });
}

export function useMemories() {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.memories(),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.memories.list({ limit: 200 }),
  });
}

export function useAiAuditLog(limit = 25) {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.audit(),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.aiAudit.listRecent(limit),
  });
}

export function useWatchedFolders() {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.folders(),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.watchedFolders.list(),
  });
}

export function useSystemStats() {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.stats(),
    enabled: Boolean(engine),
    queryFn: async () => {
      const [itemCount, contexts, journalCount, diagnostics] = await Promise.all([
        engine!.repos.items.count(),
        engine!.repos.contexts.list(),
        engine!.repos.journal.count(),
        engine!.driver.getDiagnostics(),
      ]);
      return {
        itemCount,
        contextCount: contexts.length,
        journalCount,
        diagnostics,
      };
    },
  });
}

export function useAutomations() {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.automations(),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.automations.list({ limit: 200 }),
  });
}

export function usePendingAutomationApprovals() {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.automationApprovals(),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.automationRuns.listPendingApprovals(),
  });
}

export function useAutomationRuns(limit = 60) {
  const engine = useCompanionStore((s) => s.engine);
  return useQuery({
    queryKey: COMPANION_KEYS.automationRuns(limit),
    enabled: Boolean(engine),
    queryFn: async () => engine!.repos.automationRuns.listRecent(limit),
  });
}
