import { z } from 'zod';
import { ActionRegistry, createDefaultActionRegistry } from './actionRegistry';
import {
  ActionStepSpecSchema,
  AutomationDraftSchema,
  type ActionStepSpec,
  type AutomationDraft,
  type ConditionRule,
  type TriggerSpec,
} from './schema';

export interface AiJsonCompleter {
  completeJson<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T>;
}

export interface BuiltAutomationDraftResult {
  draft: AutomationDraft;
  source: 'offline_parser' | 'ai_enhanced';
  confidence: 'high' | 'medium' | 'low';
  warnings: string[];
}

function cleanSlug(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function cleanTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '');
}

export function buildAutomationDraftOffline(
  prompt: string,
  registry: ActionRegistry = createDefaultActionRegistry(),
): BuiltAutomationDraftResult {
  const raw = prompt.trim();
  const lower = raw.toLowerCase();
  const warnings: string[] = [];

  let trigger: TriggerSpec = { type: 'item.created' };
  const conditions: ConditionRule[] = [];

  const everyMatch = lower.match(/\bevery\s+(\d+)\s*(min|minute|minutes|hour|hours|hr|hrs|day|days)\b/);
  if (everyMatch) {
    const qty = Math.max(1, Number(everyMatch[1]));
    const unit = everyMatch[2] ?? 'minute';
    const intervalMinutes = unit.startsWith('day')
      ? qty * 24 * 60
      : unit.startsWith('h')
        ? qty * 60
        : qty;
    trigger = { type: 'schedule.tick', intervalMinutes };
  } else if (/\b(sync\s+finish|sync\s+complete|after\s+sync|when\s+sync)\b/.test(lower)) {
    trigger = { type: 'sync.completed', minPulledCount: 1 };
  } else if (/\bmanual(ly)?\b|\bon\s+demand\b/.test(lower)) {
    trigger = { type: 'manual.command' };
  } else if (/\b(pdf|file|document)\b/.test(lower) && /\b(index|scan|save|add|drop|watch)/.test(lower)) {
    const exts: string[] = [];
    if (/\bpdf\b/.test(lower)) exts.push('pdf');
    if (/\bmarkdown\b|\b\.md\b/.test(lower)) exts.push('md');
    if (/\btxt\b|\btext file\b/.test(lower)) exts.push('txt');
    trigger = { type: 'file.indexed', extensions: exts.length > 0 ? exts : undefined };
  } else if (/\b(share|shared|youtube|youtu\.be|bookmark|link|url|arxiv|github)\b/.test(lower)) {
    if (/\bshare|shared\b/.test(lower)) {
      trigger = { type: 'share.received', sourceKind: 'url' };
    } else if (/\bbookmark|link|url|youtube|youtu\.be|arxiv|github\b/.test(lower)) {
      trigger = { type: 'item.created', itemTypes: ['bookmark'] };
    }
  } else if (/\b(note|notes)\b/.test(lower) && /\b(update|edit|change)\b/.test(lower)) {
    trigger = { type: 'item.updated', itemTypes: ['note'] };
  } else if (/\b(note|notes)\b/.test(lower)) {
    trigger = { type: 'item.created', itemTypes: ['note'] };
  } else if (/\b(task|tasks|todo)\b/.test(lower)) {
    trigger = { type: 'item.created', itemTypes: ['task'] };
  } else if (/\bpdf\b/.test(lower)) {
    trigger = { type: 'file.indexed', extensions: ['pdf'] };
  }

  if (/\byoutube\b|\byoutu\.be\b/.test(lower)) {
    conditions.push({
      field: 'item.source_uri',
      operator: 'matches_regex',
      value: 'youtube\\.com|youtu\\.be',
    });
  }
  if (/\bgithub\b/.test(lower)) {
    conditions.push({
      field: 'item.source_uri',
      operator: 'contains',
      value: 'github.com',
    });
  }
  if (/\barxiv\b/.test(lower)) {
    conditions.push({
      field: 'item.source_uri',
      operator: 'contains',
      value: 'arxiv.org',
    });
  }

  const kwMatches = raw.matchAll(
    /\b(?:containing|contains|mentions?|mentioning|about|matching|includes?|with)\s+["']?([A-Za-z0-9_.:|\-\s]{2,48}?)["']?(?=\s*(?:,|->|then|tag\b|add\b|link\b|move\b|archive\b|create\b|summarize\b|remember\b|delete\b|$))/gi,
  );
  for (const m of kwMatches) {
    const kw = (m[1] ?? '').trim();
    if (!kw || /^(a|an|the|it|this|that|pdf|note|bookmark|link)$/i.test(kw)) continue;
    const isRegex = kw.includes('|');
    const field = trigger.type === 'file.indexed' ? 'item.title' : 'item.body_md';
    conditions.push({
      field,
      operator: isRegex ? 'matches_regex' : 'contains',
      value: kw,
    });
    if (trigger.type === 'file.indexed') {
      conditions.push({
        field: 'item.extracted_text',
        operator: isRegex ? 'matches_regex' : 'contains',
        value: kw,
      });
    }
    break;
  }

  if (/\btodo:/i.test(raw) && !conditions.some((c) => String(c.value ?? '').toLowerCase().includes('todo:'))) {
    conditions.push({
      field: 'item.body_md',
      operator: 'contains',
      value: 'TODO:',
    });
  }

  const actions: ActionStepSpec[] = [];

  const seenTags = new Set<string>();
  for (const m of raw.matchAll(/#([A-Za-z0-9_-]{2,40})/g)) {
    const tag = cleanTag(m[1] ?? '');
    if (tag && !seenTags.has(tag)) {
      seenTags.add(tag);
      actions.push({ type: 'add_tag', tag });
    }
  }
  if (seenTags.size === 0) {
    const plainTag = raw.match(/\btag\s+(?:it\s+)?(?:as\s+|with\s+)?([A-Za-z0-9_-]{2,32})\b/i);
    if (plainTag?.[1]) {
      const tag = cleanTag(plainTag[1]);
      if (tag) actions.push({ type: 'add_tag', tag });
    }
  }

  const seenContexts = new Set<string>();
  for (const m of raw.matchAll(/@([A-Za-z0-9_-]{2,40})/g)) {
    const slug = cleanSlug(m[1] ?? '');
    if (slug && !seenContexts.has(slug)) {
      seenContexts.add(slug);
      actions.push({ type: 'link_context', contextSlug: slug, createIfMissing: true });
    }
  }

  if (/\b(create|make|add)\s+(a\s+)?task\b/i.test(raw)) {
    const quotedTitle = raw.match(/\btask\s+["']([^"']{2,140})["']/i);
    const titleTemplate = quotedTitle?.[1]
      ? quotedTitle[1]
      : /\byoutube|watch\b/i.test(raw)
        ? 'Watch: {{item.title}}'
        : 'Follow up: {{item.title}}';
    actions.push({ type: 'create_task', titleTemplate });
  }

  if (/\b(create|make)\s+(a\s+)?note\b/i.test(raw)) {
    const quotedTitle = raw.match(/\bnote\s+["']([^"']{2,140})["']/i);
    actions.push({
      type: 'create_note',
      titleTemplate: quotedTitle?.[1] ?? 'Summary Note: {{item.title}}',
    });
  }

  if (/\barchive\b/i.test(raw)) {
    actions.push({ type: 'set_status', status: 'archived' });
  } else if (/\bpromote\s+to\s+active\b|\bmark\s+active\b/i.test(raw)) {
    actions.push({ type: 'set_status', status: 'active' });
  }

  const rememberMatch = raw.match(/\bremember\s+["']?([^"'\n]{3,200})["']?/i);
  if (rememberMatch?.[1]) {
    actions.push({ type: 'propose_memory', factTemplate: rememberMatch[1].trim() });
  }

  if (/\bsummarize\b|\bsummary\b/i.test(raw)) {
    actions.push({ type: 'summarize_with_ai', appendToItem: true });
  }

  if (/\b(soft[- ]?delete|delete|trash|remove)\s+(it|the\s+item|item|file|note)?\b/i.test(raw)) {
    actions.push({ type: 'soft_delete_item', reason: 'Matched automation rule' });
  }

  if (/\b(trigger|run|start)\s+(lan\s+)?sync\b/i.test(raw)) {
    actions.push({ type: 'trigger_lan_sync' });
  }

  if (actions.length === 0) {
    actions.push({ type: 'add_tag', tag: 'automated' });
    warnings.push('No explicit action was detected; defaulted to adding #automated so you can edit it.');
  }

  const requiresApproval =
    registry.hasGatedAction(actions) || /\b(ask|confirm|approval|approve)\b/i.test(raw);

  if (requiresApproval) {
    warnings.push('Approval gate enabled: this rule will pause in the Approval Queue before executing gated actions.');
  }

  const conciseName =
    raw.length > 0
      ? raw.slice(0, 56).replace(/\s+/g, ' ').trim() + (raw.length > 56 ? '…' : '')
      : 'New Automation Rule';

  const draft = AutomationDraftSchema.parse({
    name: conciseName,
    description: raw,
    enabled: true,
    trigger,
    conditions: {
      match: trigger.type === 'file.indexed' && conditions.length > 1 ? 'any' : 'all',
      rules: conditions,
    },
    actions,
    requiresApproval,
  });

  const confidence: 'high' | 'medium' | 'low' =
    actions.length > 0 && conditions.length > 0 && warnings.length <= 1
      ? 'high'
      : actions.length > 0
        ? 'medium'
        : 'low';

  return {
    draft,
    source: 'offline_parser',
    confidence,
    warnings,
  };
}

export async function buildAutomationDraftWithAi(
  prompt: string,
  aiAdapter: AiJsonCompleter | null | undefined,
  availableContextSlugs: string[] = [],
  registry: ActionRegistry = createDefaultActionRegistry(),
): Promise<BuiltAutomationDraftResult> {
  if (!aiAdapter) {
    return buildAutomationDraftOffline(prompt, registry);
  }

  const systemPrompt = [
    'You are the PROJECT NEXUS Automation Rule Compiler.',
    'Convert the user request into a strict JSON object matching the AutomationDraft schema.',
    'Allowed trigger types: item.created, item.updated, file.indexed, share.received, sync.completed, schedule.tick, manual.command.',
    'Allowed action types: add_tag, link_context, set_status, create_task, create_note, append_to_note, propose_memory, soft_delete_item, summarize_with_ai, trigger_lan_sync.',
    `Available context slugs: ${availableContextSlugs.slice(0, 20).join(', ') || 'none'}.`,
    'Set requiresApproval=true whenever soft_delete_item, summarize_with_ai, or trigger_lan_sync is used.',
    'Return ONLY valid JSON.',
  ].join('\n');

  try {
    const rawDraft = await aiAdapter.completeJson(systemPrompt, prompt, AutomationDraftSchema);
    const validActions = rawDraft.actions.filter((step) => {
      const registered = registry.get(step.type);
      return Boolean(registered && ActionStepSpecSchema.safeParse(step).success);
    });
    if (validActions.length === 0) {
      throw new Error('AI returned no registered actions');
    }
    const requiresApproval = rawDraft.requiresApproval || registry.hasGatedAction(validActions);
    const validated = AutomationDraftSchema.parse({
      ...rawDraft,
      actions: validActions,
      requiresApproval,
    });
    return {
      draft: validated,
      source: 'ai_enhanced',
      confidence: 'high',
      warnings: requiresApproval
        ? ['Approval gate enabled for gated action(s). Review before saving.']
        : [],
    };
  } catch {
    const fallback = buildAutomationDraftOffline(prompt, registry);
    return {
      ...fallback,
      warnings: [
        'Fell back to deterministic offline rule parser (AI unavailable or returned invalid schema).',
        ...fallback.warnings,
      ],
    };
  }
}
