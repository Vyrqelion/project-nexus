import type { ItemType } from '@nexus/core-schema';
import type { AutomationTriggerType } from './schema';

export interface NexusEventMeta {
  origin: 'user' | 'system' | 'automation';
  depth: number;
  sourceAutomationRunId?: string;
}

export interface NexusAutomationEvent {
  type: AutomationTriggerType;
  itemId?: string;
  itemType?: ItemType;
  extension?: string;
  sourceKind?: 'url' | 'text' | 'file' | 'any';
  pulledCount?: number;
  commandAlias?: string;
  timestamp: string;
  meta: NexusEventMeta;
}

export type NexusEventListener = (event: NexusAutomationEvent) => void | Promise<void>;

export class NexusEventBus {
  private readonly listeners = new Set<NexusEventListener>();
  private readonly onListenerError?: (error: unknown, event: NexusAutomationEvent) => void;

  constructor(options?: { onListenerError?: (error: unknown, event: NexusAutomationEvent) => void }) {
    this.onListenerError = options?.onListenerError;
  }

  subscribe(listener: NexusEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(
    input: Omit<NexusAutomationEvent, 'timestamp' | 'meta'> & {
      timestamp?: string;
      meta?: Partial<NexusEventMeta>;
    },
  ): void {
    const event: NexusAutomationEvent = {
      ...input,
      timestamp: input.timestamp ?? new Date().toISOString(),
      meta: {
        origin: input.meta?.origin ?? 'user',
        depth: input.meta?.depth ?? 0,
        sourceAutomationRunId: input.meta?.sourceAutomationRunId,
      },
    };

    const snapshot = Array.from(this.listeners);
    if (snapshot.length === 0) return;

    const dispatch = () => {
      for (const listener of snapshot) {
        Promise.resolve()
          .then(() => listener(event))
          .catch((err) => {
            if (this.onListenerError) {
              this.onListenerError(err, event);
            }
          });
      }
    };

    setTimeout(dispatch, 0);
  }

  async emitAndWait(
    input: Omit<NexusAutomationEvent, 'timestamp' | 'meta'> & {
      timestamp?: string;
      meta?: Partial<NexusEventMeta>;
    },
  ): Promise<void> {
    const event: NexusAutomationEvent = {
      ...input,
      timestamp: input.timestamp ?? new Date().toISOString(),
      meta: {
        origin: input.meta?.origin ?? 'user',
        depth: input.meta?.depth ?? 0,
        sourceAutomationRunId: input.meta?.sourceAutomationRunId,
      },
    };

    for (const listener of Array.from(this.listeners)) {
      try {
        await listener(event);
      } catch (err) {
        if (this.onListenerError) {
          this.onListenerError(err, event);
        }
      }
    }
  }
}
