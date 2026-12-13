import type { AiTaskType } from '@nexus/core-schema';
import type { z } from 'zod';
import {
  DEFAULT_OFFLINE_MODEL,
  type AIProviderAdapter,
  type CitedFact,
  type GroundedResponse,
  type ProposedAction,
  type ProviderConnectionResult,
  type RetrievalBundle,
  type RetrievedItemExcerpt,
} from '../types';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'were', 'been',
  'will', 'would', 'could', 'should', 'about', 'into', 'over', 'after', 'before',
  'where', 'when', 'what', 'which', 'their', 'there', 'they', 'them', 'then',
  'than', 'your', 'just', 'like', 'also', 'some', 'more', 'most', 'very', 'only',
  'does', 'did', 'done', 'make', 'made', 'into', 'onto', 'upon', 'from', 'here',
  'notes', 'note', 'item', 'items', 'file', 'task', 'nexus',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[`*_#[\]()>]/g, ' ')
    .split(/[^a-z0-9-]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function splitCandidateSentences(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const sentences: string[] = [];
  for (const line of lines) {
    const cleaned = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*•]\s+(\[[ xX]\]\s+)?/, '')
      .trim();
    if (cleaned.length < 12) continue;

    // Split long lines by sentence punctuation
    const parts = cleaned.split(/(?<=[.!?])\s+/);
    for (const part of parts) {
      const s = part.trim();
      if (s.length >= 12) {
        sentences.push(s.slice(0, 260));
      }
    }
  }
  return sentences;
}

export function extractActionCandidates(text: string): string[] {
  const tasks: string[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    let candidate: string | null = null;
    const checkboxMatch = line.match(/^[-*]?\s*\[\s\]\s+(.+)$/);
    const todoMatch = line.match(/\b(?:TODO|FIXME|ACTION|NEXT):\s*(.+)$/i);
    const intentMatch = line.match(
      /\b(?:need to|remember to|must|don't forget to|have to)\s+([^.!?\n]{6,120})/i,
    );
    const deadlineMatch = line.match(
      /^[-*•]?\s*([^.!?\n]{6,120}\b(?:by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|next\s+week|\d{1,2}[/-]\d{1,2})|deadline|due\s+\S+)[^.!?\n]*)/i,
    );

    if (checkboxMatch?.[1]) {
      candidate = checkboxMatch[1].trim();
    } else if (todoMatch?.[1]) {
      candidate = todoMatch[1].trim();
    } else if (intentMatch?.[1]) {
      candidate = intentMatch[1].trim();
    } else if (deadlineMatch?.[1]) {
      candidate = deadlineMatch[1].trim();
    }

    if (candidate) {
      const normalized = candidate.replace(/^[-*•\s]+/, '').replace(/[.;,\s]+$/, '').slice(0, 110);
      const key = normalized.toLowerCase();
      if (normalized.length >= 5 && !seen.has(key)) {
        seen.add(key);
        tasks.push(normalized);
      }
    }
  }

  return tasks.slice(0, 6);
}

export function extractSuggestedTags(
  text: string,
  existingTags: readonly string[] = [],
  limit: number = 5,
): string[] {
  const existing = new Set(existingTags.map((t) => t.toLowerCase().replace(/^#/, '')));
  const counts = new Map<string, number>();

  for (const token of tokenize(text)) {
    const clean = token.replace(/^-+|-+$/g, '');
    if (clean.length < 3 || clean.length > 24 || /^\d+$/.test(clean)) continue;
    if (existing.has(clean) || clean === 'private' || clean === 'secret') continue;
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word);
}

function rankExtractiveSentences(
  items: readonly RetrievedItemExcerpt[],
  queryTokens: readonly string[],
  maxSentences: number,
): Array<{ sentence: string; item: RetrievedItemExcerpt; score: number }> {
  const globalFreq = new Map<string, number>();
  for (const item of items) {
    for (const tok of tokenize(`${item.title} ${item.excerpt}`)) {
      globalFreq.set(tok, (globalFreq.get(tok) ?? 0) + 1);
    }
  }

  const querySet = new Set(queryTokens);
  const scored: Array<{ sentence: string; item: RetrievedItemExcerpt; score: number }> = [];

  for (const item of items) {
    const sentences = splitCandidateSentences(item.excerpt);
    sentences.forEach((sentence, idx) => {
      const tokens = tokenize(sentence);
      if (tokens.length === 0) return;
      let score = 0;
      for (const tok of tokens) {
        score += Math.min(3, globalFreq.get(tok) ?? 1);
        if (querySet.has(tok)) {
          score += 6;
        }
      }
      // Position bonus for opening sentences / headings
      if (idx === 0) score += 2.5;
      else if (idx === 1) score += 1.2;

      scored.push({
        sentence,
        item,
        score: score / Math.sqrt(tokens.length + 1),
      });
    });
  }

  scored.sort((a, b) => b.score - a.score);

  const picked: Array<{ sentence: string; item: RetrievedItemExcerpt; score: number }> = [];
  const seen = new Set<string>();
  for (const entry of scored) {
    const sig = entry.sentence.toLowerCase().slice(0, 60);
    if (seen.has(sig)) continue;
    seen.add(sig);
    picked.push(entry);
    if (picked.length >= maxSentences) break;
  }

  return picked;
}

export function runOfflineDeterministicWorkflow(params: {
  taskType: AiTaskType;
  prompt: string;
  bundle: RetrievalBundle;
  targetItemId?: string;
}): GroundedResponse {
  const { taskType, prompt, bundle, targetItemId } = params;
  const queryTokens = tokenize(prompt);

  if (bundle.items.length === 0) {
    return {
      answer:
        bundle.excludedPrivateCount > 0
          ? 'No non-private local items matched your query. Items tagged #private or #secret are excluded from AI prompts.'
          : 'No matching local items were found in your Vault for this query.',
      citedFacts: [],
      assumptionsOrGaps: [
        'Vault search returned zero eligible excerpts for this query.',
      ],
      proposedMemories: [],
      proposedActions: [],
    };
  }

  if (taskType === 'extract_tasks' || taskType === 'suggest_tags') {
    const primary = bundle.items[0]!;
    const combinedText = `${primary.title}\n${primary.excerpt}`;
    const tasks = extractActionCandidates(combinedText);
    const suggestedTags = extractSuggestedTags(combinedText, primary.tags, 5);

    const proposedActions: ProposedAction[] = [
      ...tasks.map((taskTitle) => ({
        type: 'create_task' as const,
        label: `+ Task: ${taskTitle}`,
        payload: {
          title: taskTitle,
          sourceItemId: targetItemId ?? primary.itemId,
        },
      })),
      ...suggestedTags.map((tag) => ({
        type: 'add_tag' as const,
        label: `+ Tag #${tag}`,
        payload: {
          tag,
          itemId: targetItemId ?? primary.itemId,
        },
      })),
    ];

    const summaryParts: string[] = [];
    if (tasks.length > 0) {
      summaryParts.push(`Found ${tasks.length} actionable task(s) in "${primary.title}".`);
    } else {
      summaryParts.push(`No explicit checklist or TODO action items detected in "${primary.title}".`);
    }
    if (suggestedTags.length > 0) {
      summaryParts.push(`Suggested tags: ${suggestedTags.map((t) => `#${t}`).join(', ')}.`);
    }

    const citedFacts: CitedFact[] = tasks.slice(0, 4).map((t) => ({
      fact: t,
      itemId: primary.itemId,
      itemTitle: primary.title,
    }));

    return {
      answer: summaryParts.join(' '),
      citedFacts,
      assumptionsOrGaps:
        tasks.length === 0
          ? ['Offline extractor looks for checkboxes ([ ]), TODO:, "need to", "remember to", or deadlines.']
          : [],
      proposedMemories: [],
      proposedActions,
    };
  }

  const maxSentences = taskType === 'summarize_context' ? 5 : 4;
  const ranked = rankExtractiveSentences(bundle.items, queryTokens, maxSentences);

  const citedFacts: CitedFact[] = ranked.map((r) => ({
    fact: r.sentence,
    itemId: r.item.itemId,
    itemTitle: r.item.title,
  }));

  const answerLines: string[] = [];
  if (taskType === 'summarize_item') {
    const primary = bundle.items[0]!;
    answerLines.push(
      ranked.length > 0
        ? `Key points from "${primary.title}":\n${ranked.map((r) => `• ${r.sentence}`).join('\n')}`
        : `"${primary.title}" currently has very little text to summarize.`,
    );
  } else if (taskType === 'summarize_context') {
    answerLines.push(
      ranked.length > 0
        ? `Offline synthesis across ${bundle.items.length} item(s):\n${ranked
            .map((r) => `• ${r.sentence}`)
            .join('\n')}`
        : `Reviewed ${bundle.items.length} item(s), but they contain minimal body text.`,
    );
  } else {
    // ask
    if (ranked.length > 0) {
      answerLines.push(
        `Based on ${bundle.items.length} local item(s):\n${ranked
          .map((r) => `• ${r.sentence}`)
          .join('\n')}`,
      );
    } else {
      const titles = bundle.items.slice(0, 3).map((i) => `"${i.title}"`).join(', ');
      answerLines.push(`Matched ${bundle.items.length} local item(s): ${titles}.`);
    }
    if (bundle.memories.length > 0) {
      answerLines.push(
        `Relevant saved memory: ${bundle.memories[0]!.content}`,
      );
    }
  }

  const allText = bundle.items.map((i) => i.excerpt).join('\n');
  const extractedTasks = extractActionCandidates(allText).slice(0, 3);
  const proposedActions: ProposedAction[] = extractedTasks.map((taskTitle) => ({
    type: 'create_task',
    label: `+ Task: ${taskTitle}`,
    payload: {
      title: taskTitle,
      sourceItemId: bundle.items[0]?.itemId,
    },
  }));

  const assumptionsOrGaps: string[] = [];
  if (bundle.excludedPrivateCount > 0) {
    assumptionsOrGaps.push(
      `${bundle.excludedPrivateCount} item(s) tagged #private or #secret were excluded by privacy rules.`,
    );
  }
  if (ranked.length === 0) {
    assumptionsOrGaps.push('Matched items have sparse body text; add more details for richer offline summaries.');
  }

  return {
    answer: answerLines.join('\n\n'),
    citedFacts,
    assumptionsOrGaps,
    proposedMemories: [],
    proposedActions,
  };
}

export class OfflineDeterministicProvider implements AIProviderAdapter {
  readonly id = 'offline' as const;
  readonly modelId = DEFAULT_OFFLINE_MODEL;
  readonly mode = 'offline' as const;

  async completeJson<T>(
    _systemPrompt: string,
    userPrompt: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    // Fallback generic JSON completion if called directly outside workflow helper
    const payload: GroundedResponse = {
      answer: userPrompt.slice(0, 400),
      citedFacts: [],
      assumptionsOrGaps: ['Offline deterministic engine ran in direct prompt mode.'],
      proposedMemories: [],
      proposedActions: [],
    };
    return schema.parse(payload);
  }

  async testConnection(): Promise<ProviderConnectionResult> {
    return {
      ok: true,
      latencyMs: 1,
      message: 'Offline Deterministic Engine ready (100% local, zero API keys).',
    };
  }
}
