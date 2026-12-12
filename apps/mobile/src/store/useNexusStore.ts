import { create } from 'zustand';
import { DatabaseInitError } from '../db/keyManager';
import { getNexusEngine, type NexusEngine } from '../db/nexusClient';

export type EngineStatus = 'idle' | 'initializing' | 'ready' | 'error';

interface NexusStoreState {
  status: EngineStatus;
  engine: NexusEngine | null;
  error: DatabaseInitError | null;
  initialize: () => Promise<void>;
}

export const useNexusStore = create<NexusStoreState>((set, get) => ({
  status: 'idle',
  engine: null,
  error: null,

  initialize: async () => {
    const current = get().status;
    if (current === 'initializing' || current === 'ready') {
      return;
    }

    set({ status: 'initializing', error: null });

    try {
      const engine = await getNexusEngine();
      set({ status: 'ready', engine, error: null });
    } catch (err) {
      const typedError =
        err instanceof DatabaseInitError
          ? err
          : new DatabaseInitError(
              'DB_OPEN_ERROR',
              err instanceof Error ? err.message : 'Unknown database initialization error.',
              err,
            );
      set({ status: 'error', engine: null, error: typedError });
    }
  },
}));
