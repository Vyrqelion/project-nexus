import { createNexusRepositories, runMigrations, type NexusRepositories } from '@nexus/core-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeSqliteDriver } from '../../core-schema/tests/nodeSqliteDriver';
import {
  AIProviderError,
  askNexus,
  extractTasksAndTags,
  GeminiProvider,
  GroundedResponseSchema,
  OpenAiCompatibleProvider,
  sanitizeGroundedResponse,
  summarizeContext,
  summarizeItem,
} from '../src/index';

describe('@nexus/ai-core Grounded Intelligence Engine', () => {
  let driver: NodeSqliteDriver;
  let repos: NexusRepositories;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    repos = createNexusRepositories(driver, { deviceId: 'dev_ai_test' });
  });

  afterEach(() => {
    driver.close();
  });

  it('runs Offline Deterministic Engine for extractive summary, task extraction, tag suggestions, and citations', async () => {
    const item = await repos.items.create({
      type: 'note',
      title: 'Galaxy A56 Deployment Checklist',
      body_md: [
        'PROJECT NEXUS runs locally on Samsung Galaxy A56 with SQLCipher encryption and FTS5 search.',
        '- [ ] Verify bottom tab bar safe area padding on Android',
        'TODO: Push expoSqliteDriver transaction fix to GitHub main',
        'Remember to test offline backup ZIP export before Phase 2.',
      ].join('\n'),
      status: 'active',
      tags: ['android'],
    });

    const summary = await summarizeItem({ repos }, item.id);
    expect(summary.mode).toBe('offline');
    expect(summary.provider).toBe('offline');
    expect(summary.retrievedCount).toBe(1);
    expect(summary.response.citedFacts.length).toBeGreaterThan(0);
    expect(summary.response.citedFacts.every((c) => c.itemId === item.id)).toBe(true);

    const extracted = await extractTasksAndTags({ repos }, item.id);
    const taskActions = extracted.response.proposedActions.filter((a) => a.type === 'create_task');
    const tagActions = extracted.response.proposedActions.filter((a) => a.type === 'add_tag');
    expect(taskActions.length).toBeGreaterThanOrEqual(2);
    expect(tagActions.length).toBeGreaterThan(0);
    // Existing tag 'android' should not be re-suggested
    expect(tagActions.some((a) => a.payload.tag === 'android')).toBe(false);

    // Audit log must have recorded both offline runs
    const audits = await repos.aiAudit.listRecent(10);
    expect(audits).toHaveLength(2);
    expect(audits[0]?.task_type).toBe('extract_tasks');
  });

  it('strictly excludes #private and #secret items from retrieval and external prompts', async () => {
    const publicNote = await repos.items.create({
      type: 'note',
      title: 'Public Architecture Note',
      body_md: 'SQLCipher encrypts the local NEXUS database using Android Keystore.',
      status: 'active',
      tags: ['architecture'],
    });

    const privateNote = await repos.items.create({
      type: 'note',
      title: 'Private Recovery Codes',
      body_md: 'SQLCipher recovery secret code 99887766 must never leave device.',
      status: 'active',
      tags: ['private'],
    });

    const secretNote = await repos.items.create({
      type: 'note',
      title: 'Secret Passphrase',
      body_md: 'SQLCipher secret passphrase alpha-beta-gamma.',
      status: 'active',
      tags: ['secret'],
    });

    let capturedBody = '';
    const mockFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: 'SQLCipher uses Android Keystore for encryption.',
                      citedFacts: [
                        {
                          fact: 'Uses Android Keystore',
                          itemId: publicNote.id,
                          itemTitle: publicNote.title,
                        },
                      ],
                      assumptionsOrGaps: [],
                      proposedMemories: [],
                      proposedActions: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const provider = new GeminiProvider({
      apiKey: 'test-key-123',
      modelId: 'gemini-3.8-flash',
      fetchImpl: mockFetch,
    });

    const result = await askNexus({ repos, provider }, 'How does SQLCipher work?');
    expect(result.mode).toBe('connected');
    expect(result.retrievedItemIds).toContain(publicNote.id);
    expect(result.retrievedItemIds).not.toContain(privateNote.id);
    expect(result.retrievedItemIds).not.toContain(secretNote.id);
    expect(result.excludedPrivateCount).toBe(2);
    expect(capturedBody).not.toContain('99887766');
    expect(capturedBody).not.toContain('alpha-beta-gamma');
  });

  it('drops hallucinated itemIds via sanitizeGroundedResponse and normalizes real titles', () => {
    const sanitized = sanitizeGroundedResponse(
      {
        answer: 'Test answer',
        citedFacts: [
          { fact: 'Real fact', itemId: 'real_1', itemTitle: 'Wrong Title From Model' },
          { fact: 'Hallucinated fact', itemId: 'fake_999', itemTitle: 'Invented Note' },
        ],
        assumptionsOrGaps: [],
        proposedMemories: [
          { factText: 'Memory A', sourceItemId: 'real_1' },
          { factText: 'Memory B', sourceItemId: 'fake_999' },
        ],
        proposedActions: [],
      },
      [
        {
          itemId: 'real_1',
          title: 'Actual Note Title',
          type: 'note',
          status: 'active',
          tags: [],
          excerpt: 'Real fact here',
          updatedAt: new Date().toISOString(),
        },
      ],
    );

    expect(sanitized.citedFacts).toEqual([
      { fact: 'Real fact', itemId: 'real_1', itemTitle: 'Actual Note Title' },
    ]);
    expect(sanitized.proposedMemories[0]?.sourceItemId).toBe('real_1');
    expect(sanitized.proposedMemories[1]?.sourceItemId).toBeUndefined();
  });

  it('handles Gemini 429 rate limits, invalid JSON, timeout, and OpenAI-compatible requests cleanly', async () => {
    // 1. Gemini 429 rate limit -> throws AIProviderError('RATE_LIMIT') and workflow falls back offline
    const ctx = await repos.contexts.create({ name: 'Physics', slug: 'physics' });
    const note = await repos.items.create({
      type: 'note',
      title: 'Laws of Motion',
      body_md: 'Newton second law states force equals mass times acceleration.',
      status: 'active',
    });
    await repos.edges.link({
      from_id: note.id,
      to_id: ctx.id,
      relation_type: 'in_context',
    });

    const rateLimitFetch = vi.fn(async () => new Response('Quota exceeded', { status: 429 })) as unknown as typeof fetch;
    const rateLimitedGemini = new GeminiProvider({
      apiKey: 'fake-key',
      modelId: 'gemini-3.8-flash',
      fetchImpl: rateLimitFetch,
    });

    const fallbackRes = await summarizeContext({ repos, provider: rateLimitedGemini }, ctx.id);
    expect(fallbackRes.mode).toBe('offline');
    expect(fallbackRes.fallbackNotice).toContain('429');
    expect(fallbackRes.response.citedFacts[0]?.itemId).toBe(note.id);

    // 2. Gemini invalid JSON -> AIProviderError('INVALID_RESPONSE')
    const badJsonFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'not valid json {' }] } }],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;
    const badGemini = new GeminiProvider({ apiKey: 'fake-key', fetchImpl: badJsonFetch });
    await expect(
      badGemini.completeJson('sys', 'user', GroundedResponseSchema),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });

    // 3. Timeout handling
    const abortFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    }) as unknown as typeof fetch;
    const slowGemini = new GeminiProvider({
      apiKey: 'fake-key',
      timeoutMs: 25,
      fetchImpl: abortFetch,
    });
    await expect(
      slowGemini.completeJson('sys', 'user', GroundedResponseSchema),
    ).rejects.toBeInstanceOf(AIProviderError);

    // 4. OpenAI-compatible provider formatting & JSON parsing
    let capturedHeaders: Record<string, string> = {};
    const openAiFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answer: 'OpenAI-compatible grounded response',
                  citedFacts: [],
                  assumptionsOrGaps: [],
                  proposedMemories: [],
                  proposedActions: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const openAi = new OpenAiCompatibleProvider({
      baseUrl: 'http://192.168.1.10:11434/v1/',
      modelId: 'llama3.2',
      apiKey: 'local-token',
      fetchImpl: openAiFetch,
    });
    const parsed = await openAi.completeJson('sys', 'user', GroundedResponseSchema);
    expect(parsed.answer).toBe('OpenAI-compatible grounded response');
    expect(capturedHeaders.Authorization).toBe('Bearer local-token');
  });
});
