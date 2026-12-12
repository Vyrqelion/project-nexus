import { useQuery } from '@tanstack/react-query';
import type { EngineDiagnostics } from '../db/nexusClient';
import { useNexusStore } from '../store/useNexusStore';

export const DIAGNOSTICS_QUERY_KEY = ['nexus', 'diagnostics'] as const;

export function useDiagnostics() {
  const engine = useNexusStore((state) => state.engine);

  return useQuery<EngineDiagnostics>({
    queryKey: DIAGNOSTICS_QUERY_KEY,
    queryFn: async () => {
      if (!engine) {
        throw new Error('NEXUS SQLite engine is not initialized');
      }
      return engine.getDiagnostics();
    },
    enabled: Boolean(engine),
  });
}
