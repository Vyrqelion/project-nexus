import type { z } from 'zod';
import {
  AIProviderError,
  DEFAULT_GEMINI_MODEL,
  type AIProviderAdapter,
  type ProviderConnectionResult,
} from '../types';

export interface GeminiProviderOptions {
  apiKey: string;
  modelId?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match?.[1] ? match[1].trim() : trimmed;
}

export class GeminiProvider implements AIProviderAdapter {
  readonly id = 'gemini' as const;
  readonly modelId: string;
  readonly mode = 'connected' as const;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiProviderOptions) {
    this.apiKey = options.apiKey.trim();
    this.modelId = (options.modelId ?? DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
    this.timeoutMs = options.timeoutMs ?? 25_000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private async requestGenerateContent(body: Record<string, unknown>): Promise<string> {
    if (!this.apiKey) {
      throw new AIProviderError('CONFIG_ERROR', 'Gemini API key is not configured.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const url = `${GEMINI_BASE_URL}/${encodeURIComponent(this.modelId)}:generateContent`;

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 403) {
        throw new AIProviderError(
          'AUTH_ERROR',
          `Gemini rejected the API key (HTTP ${response.status}). Check your key in System -> Intelligence.`,
          response.status,
        );
      }
      if (response.status === 429) {
        throw new AIProviderError(
          'RATE_LIMIT',
          'Gemini free-tier rate limit reached (HTTP 429). Wait a moment or switch to gemini-3.5-flash-lite.',
          429,
        );
      }
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new AIProviderError(
          'NETWORK_ERROR',
          `Gemini API error (HTTP ${response.status}): ${errText.slice(0, 180) || response.statusText}`,
          response.status,
        );
      }

      const json = (await response.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };

      const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text || typeof text !== 'string') {
        throw new AIProviderError(
          'INVALID_RESPONSE',
          'Gemini returned an empty response payload.',
        );
      }
      return text;
    } catch (err) {
      if (err instanceof AIProviderError) {
        throw err;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AIProviderError(
          'TIMEOUT',
          `Gemini request timed out after ${Math.round(this.timeoutMs / 1000)}s.`,
        );
      }
      throw new AIProviderError(
        'NETWORK_ERROR',
        err instanceof Error ? err.message : 'Network error calling Gemini API.',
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
    const rawText = await this.requestGenerateContent({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    });

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripJsonFence(rawText));
    } catch {
      throw new AIProviderError(
        'INVALID_RESPONSE',
        'Gemini returned malformed JSON. Try again or use Offline Engine.',
      );
    }

    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new AIProviderError(
        'INVALID_RESPONSE',
        `Gemini JSON did not match expected schema: ${validated.error.issues[0]?.message ?? 'invalid structure'}`,
      );
    }

    return validated.data;
  }

  async testConnection(): Promise<ProviderConnectionResult> {
    const t0 = Date.now();
    try {
      await this.requestGenerateContent({
        contents: [{ role: 'user', parts: [{ text: 'Return JSON: {"ok": true}' }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0,
          maxOutputTokens: 32,
        },
      });
      return {
        ok: true,
        latencyMs: Math.max(1, Date.now() - t0),
        message: `Connected to Gemini (${this.modelId})`,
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
