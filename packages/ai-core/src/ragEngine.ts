import type { Item, NexusRepositories } from '@nexus/core-schema';
import type {
  GroundedResponse,
  RetrievalBundle,
  RetrievedItemExcerpt,
} from './types';

export const PRIVATE_TAG_NAMES = new Set(['private', 'secret']);
export const DEFAULT_MAX_ITEMS = 8;
export const DEFAULT_MAX_CHARS_PER_ITEM = 2400;
export const DEFAULT_MAX_TOTAL_CHARS = 16_000;

/**
 * Returns true if any tag marks the item as private/secret.
 * Private items MUST NEVER be included in external AI prompts.
 */
export function isItemPrivate(tags: readonly string[]): boolean {
  return tags.some((t) => PRIVATE_TAG_NAMES.has(t.trim().replace(/^#/, '').toLowerCase()));
}

function buildExcerptText(item: Item, maxChars: number): string {
  const parts: string[] = [];
  if (item.body_md.trim()) {
    parts.push(item.body_md.trim());
  }
  if (item.extracted_text.trim()) {
    parts.push(`[Extracted File Text]\n${item.extracted_text.trim()}`);
  }
  const combined = parts.join('\n\n');
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars - 1)}…`;
}

export async function buildRetrievalBundleFromItems(
  repos: NexusRepositories,
  candidateItems: readonly Item[],
  memoryQuery: string,
  options?: {
    maxItems?: number;
    maxCharsPerItem?: number;
    maxTotalChars?: number;
  },
): Promise<RetrievalBundle> {
  const maxItems = options?.maxItems ?? DEFAULT_MAX_ITEMS;
  const maxCharsPerItem = options?.maxCharsPerItem ?? DEFAULT_MAX_CHARS_PER_ITEM;
  const maxTotalChars = options?.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;

  const uniqueItems: Item[] = [];
  const seenIds = new Set<string>();
  for (const item of candidateItems) {
    if (item.deleted_at != null || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    uniqueItems.push(item);
  }

  const excerpts: RetrievedItemExcerpt[] = [];
  let excludedPrivateCount = 0;
  let totalChars = 0;

  for (const item of uniqueItems) {
    if (excerpts.length >= maxItems) break;

    const tags = (await repos.items.getTagsForItem(item.id)).map((t) => t.name);
    if (isItemPrivate(tags)) {
      excludedPrivateCount += 1;
      continue;
    }

    const remaining = maxTotalChars - totalChars;
    if (remaining <= 120) break;

    const itemBudget = Math.min(maxCharsPerItem, remaining);
    const excerpt = buildExcerptText(item, itemBudget);
    const charContribution = item.title.length + excerpt.length;
    totalChars += charContribution;

    excerpts.push({
      itemId: item.id,
      title: item.title,
      type: item.type,
      status: item.status,
      tags,
      excerpt,
      updatedAt: item.updated_at,
    });
  }

  const approvedMemories = await repos.memories.searchApproved(memoryQuery, 6);
  const memories = approvedMemories.map((m) => ({
    id: m.id,
    content: m.content,
    tier: m.tier,
  }));

  for (const m of memories) {
    totalChars += m.content.length;
  }

  return {
    items: excerpts,
    excludedPrivateCount,
    memories,
    totalChars,
  };
}

export async function retrieveForQuestion(
  repos: NexusRepositories,
  question: string,
  scopeContextId?: string,
): Promise<RetrievalBundle> {
  const candidates: Item[] = [];

  // 1. FTS5 search hits
  const cleaned = question
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length > 0) {
    const searchHits = await repos.search.search(cleaned, {
      contextId: scopeContextId,
      limit: DEFAULT_MAX_ITEMS * 2,
    });
    for (const hit of searchHits) {
      candidates.push(hit.item);
    }
  }

  // 2. If scoped to a context or few FTS hits, supplement with context/recent active items
  if (scopeContextId) {
    const ctxItems = await repos.contexts.getItemsInContext(scopeContextId, DEFAULT_MAX_ITEMS * 2);
    candidates.push(...ctxItems);
  } else if (candidates.length < 3) {
    const recent = await repos.items.list({ limit: DEFAULT_MAX_ITEMS });
    candidates.push(...recent);
  }

  return buildRetrievalBundleFromItems(repos, candidates, question);
}

/**
 * Hallucinated Citation Guard:
 * Rejects any citedFact whose itemId is NOT present in the retrieved bundle,
 * normalizes itemTitle from the real retrieved record, and strips invalid sourceItemIds.
 */
export function sanitizeGroundedResponse(
  raw: GroundedResponse,
  allowedItems: readonly RetrievedItemExcerpt[],
): GroundedResponse {
  const byId = new Map<string, RetrievedItemExcerpt>();
  for (const item of allowedItems) {
    byId.set(item.itemId, item);
  }

  const verifiedCitations = raw.citedFacts
    .filter((c) => byId.has(c.itemId))
    .map((c) => {
      const real = byId.get(c.itemId)!;
      return {
        fact: c.fact.trim(),
        itemId: real.itemId,
        itemTitle: real.title,
      };
    })
    .filter((c) => c.fact.length > 0);

  const sanitizedMemories = raw.proposedMemories
    .map((m) => ({
      factText: m.factText.trim(),
      ...(m.sourceItemId && byId.has(m.sourceItemId) ? { sourceItemId: m.sourceItemId } : {}),
    }))
    .filter((m) => m.factText.length > 0);

  return {
    answer: raw.answer.trim(),
    citedFacts: verifiedCitations,
    assumptionsOrGaps: raw.assumptionsOrGaps.map((g) => g.trim()).filter(Boolean),
    proposedMemories: sanitizedMemories,
    proposedActions: raw.proposedActions.filter((a) => a.label.trim().length > 0),
  };
}

export function buildGroundedSystemPrompt(): string {
  return [
    'You are NEXUS Grounded Intelligence, a strict privacy-respecting local knowledge assistant.',
    'Answer ONLY using the provided RETRIEVED_ITEMS and APPROVED_MEMORIES.',
    'Never invent item IDs, facts, dates, or quotes not present in RETRIEVED_ITEMS.',
    'Separate verified facts (citedFacts with exact itemId and itemTitle) from assumptionsOrGaps.',
    'If you notice an enduring personal preference or fact worth remembering, add it to proposedMemories (never assume it is saved).',
    'If actionable tasks or helpful tags are obvious, add them to proposedActions (type: create_task | add_tag | create_note).',
    'Return ONLY valid JSON matching this exact shape:',
    '{"answer":"string","citedFacts":[{"fact":"string","itemId":"string","itemTitle":"string"}],"assumptionsOrGaps":["string"],"proposedMemories":[{"factText":"string","sourceItemId":"optional string"}],"proposedActions":[{"type":"create_task|add_tag|create_note","label":"string","payload":{}}]}',
  ].join('\n');
}

export function formatBundleForPrompt(taskLabel: string, prompt: string, bundle: RetrievalBundle): string {
  const sections: string[] = [
    `TASK: ${taskLabel}`,
    `USER_REQUEST: ${prompt}`,
  ];

  if (bundle.memories.length > 0) {
    sections.push(
      'APPROVED_MEMORIES:\n' +
        bundle.memories.map((m) => `- [${m.tier}] ${m.content}`).join('\n'),
    );
  } else {
    sections.push('APPROVED_MEMORIES: (none)');
  }

  if (bundle.items.length > 0) {
    sections.push(
      'RETRIEVED_ITEMS:\n' +
        bundle.items
          .map(
            (it) =>
              `--- ITEM id="${it.itemId}" title="${it.title}" type="${it.type}" tags="[${it.tags.join(', ')}]" ---\n${it.excerpt || '(empty body)'}`,
          )
          .join('\n\n'),
    );
  } else {
    sections.push('RETRIEVED_ITEMS: (none)');
  }

  return sections.join('\n\n');
}
