import type { z } from 'zod';
import {
  AIProviderError,
  type AIProviderAdapter,
  type ProviderConnectionResult,
} from '../types';

export interface OpenAiCompatibleProviderOptions {
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match?.[1] ? match[1].trim() : trimmed;
}

export class OpenAiCompatibleProvider implements AIProviderAdapter {
  readonly id = 'openai_compatible' as const;
  readonly modelId: string;
  readonly mode = 'connected' as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleProviderOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, '');
    this.modelId = options.modelId.trim();
    this.apiKey = (options.apiKey ?? '').trim();
    this.timeoutMs = options.timeoutMs ?? 25_000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private async requestChatCompletion(
    messages: Array<{ role: 'system' | 'user'; content: string }>,
    maxTokens?: number,
  ): Promise<string> {
    if (!this.baseUrl || !this.modelId) {
      throw new AIProviderError(
        'CONFIG_ERROR',
        'OpenAI-compatible base URL and model ID are required.',
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const url = `${this.baseUrl}/chat/completions`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.modelId,
          messages,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          ...(maxTokens ? { max_tokens: maxTokens } : {}),
        }),
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 403) {
        throw new AIProviderError(
          'AUTH_ERROR',
          `Endpoint rejected credentials (HTTP ${response.status}).`,
          response.status,
        );
      }
      if (response.status === 429) {
        throw new AIProviderError(
          'RATE_LIMIT',
          'Provider rate limit reached (HTTP 429). Wait and try again.',
          429,
        );
      }
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new AIProviderError(
          'NETWORK_ERROR',
          `Endpoint error (HTTP ${response.status}): ${errText.slice(0, 180) || response.statusText}`,
          response.status,
        );
      }

      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content;
      if (!content || typeof content !== 'string') {
        throw new AIProviderError(
          'INVALID_RESPONSE',
          'Provider returned an empty chat completion.',
        );
      }
      return content;
    } catch (err) {
      if (err instanceof AIProviderError) {
        throw err;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AIProviderError(
          'TIMEOUT',
          `Request timed out after ${Math.round(this.timeoutMs / 1000)}s.`,
        );
      }
      throw new AIProviderError(
        'NETWORK_ERROR',
        err instanceof Error ? err.message : 'Network error calling OpenAI-compatible endpoint.',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async completeJson<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    const rawText = await this.requestChatCompletion([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ]);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripJsonFence(rawText));
    } catch {
      throw new AIProviderError(
        'INVALID_RESPONSE',
        'Provider returned malformed JSON.',
      );
    }

    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new AIProviderError(
        'INVALID_RESPONSE',
        `Provider JSON failed schema validation: ${validated.error.issues[0]?.message ?? 'invalid structure'}`,
      );
    }

    return validated.data;
  }

  async testConnection(): Promise<ProviderConnectionResult> {
    const t0 = Date.now();
    try {
      await this.requestChatCompletion(
        [{ role: 'user', content: 'Respond with JSON: {"ok": true}' }],
        32,
      );
      return {
        ok: true,
        latencyMs: Math.max(1, Date.now() - t0),
        message: `Connected to ${this.modelId}`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.max(1, Date.now() - t0),
        message: err instanceof Error ? err.message : 'Connection failed',
      };
    }
  }
}
