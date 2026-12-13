import type { AiProviderId, AiTaskType } from '@nexus/core-schema';
import { z } from 'zod';

export type AIProviderMode = 'offline' | 'connected';

export const GEMINI_PRESET_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
] as const;

export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const DEFAULT_OFFLINE_MODEL = 'deterministic-v1';

export const CitedFactSchema = z.object({
  fact: z.string().min(1),
  itemId: z.string().min(1),
  itemTitle: z.string().min(1),
});

export const ProposedMemorySchema = z.object({
  factText: z.string().min(1),
  sourceItemId: z.string().optional(),
});

export const ProposedActionSchema = z.object({
  type: z.enum(['create_task', 'add_tag', 'create_note']),
  label: z.string().min(1),
  payload: z.record(z.unknown()),
});

export const GroundedResponseSchema = z.object({
  answer: z.string(),
  citedFacts: z.array(CitedFactSchema).default([]),
  assumptionsOrGaps: z.array(z.string()).default([]),
  proposedMemories: z.array(ProposedMemorySchema).default([]),
  proposedActions: z.array(ProposedActionSchema).default([]),
});

export type CitedFact = z.infer<typeof CitedFactSchema>;
export type ProposedMemory = z.infer<typeof ProposedMemorySchema>;
export type ProposedAction = z.infer<typeof ProposedActionSchema>;
export type GroundedResponse = z.infer<typeof GroundedResponseSchema>;

export interface ProviderConnectionResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface AIProviderAdapter {
  readonly id: AiProviderId;
  readonly modelId: string;
  readonly mode: AIProviderMode;
  completeJson<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T>;
  testConnection(): Promise<ProviderConnectionResult>;
}

export interface RetrievedItemExcerpt {
  itemId: string;
  title: string;
  type: string;
  status: string;
  tags: string[];
  excerpt: string;
  updatedAt: string;
}

export interface RetrievalBundle {
  items: RetrievedItemExcerpt[];
  excludedPrivateCount: number;
  memories: Array<{ id: string; content: string; tier: string }>;
  totalChars: number;
}

export interface GroundedWorkflowResult {
  taskType: AiTaskType;
  response: GroundedResponse;
  provider: AiProviderId;
  modelId: string;
  mode: AIProviderMode;
  retrievedItemIds: string[];
  retrievedCount: number;
  excludedPrivateCount: number;
  sentCharCount: number;
  latencyMs: number;
  fallbackNotice?: string;
}

export class AIProviderError extends Error {
  constructor(
    public readonly code:
      | 'AUTH_ERROR'
      | 'RATE_LIMIT'
      | 'NETWORK_ERROR'
      | 'TIMEOUT'
      | 'INVALID_RESPONSE'
      | 'CONFIG_ERROR',
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'AIProviderError';
  }
}
