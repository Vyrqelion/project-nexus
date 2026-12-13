import { ITEM_STATUSES, ITEM_TYPES, type Item } from '@nexus/core-schema';
import { z } from 'zod';

export const AUTOMATION_TEXT_SCAN_LIMIT = 16_000;
export const AUTOMATION_REGEX_MAX_LEN = 120;

export const TriggerSpecSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('item.created'),
    itemTypes: z.array(z.enum(ITEM_TYPES)).optional(),
  }),
  z.object({
    type: z.literal('item.updated'),
    itemTypes: z.array(z.enum(ITEM_TYPES)).optional(),
  }),
  z.object({
    type: z.literal('file.indexed'),
    extensions: z.array(z.string().min(1).max(24)).optional(),
  }),
  z.object({
    type: z.literal('share.received'),
    sourceKind: z.enum(['url', 'text', 'file', 'any']).optional(),
  }),
  z.object({
    type: z.literal('sync.completed'),
    minPulledCount: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('schedule.tick'),
    intervalMinutes: z.number().int().min(1).max(60 * 24 * 30),
  }),
  z.object({
    type: z.literal('manual.command'),
    commandAlias: z.string().min(1).max(64).optional(),
  }),
]);

export type TriggerSpec = z.infer<typeof TriggerSpecSchema>;
export type AutomationTriggerType = TriggerSpec['type'];

export const CONDITION_FIELDS = [
  'item.type',
  'item.title',
  'item.body_md',
  'item.extracted_text',
  'item.source_uri',
  'item.mime_type',
  'item.status',
  'item.extension',
  'item.tag',
  'item.context_slug',
  'event.type',
] as const;

export type ConditionField = (typeof CONDITION_FIELDS)[number];

export const CONDITION_OPERATORS = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'starts_with',
  'matches_regex',
  'in',
  'is_empty',
  'is_not_empty',
] as const;

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const ConditionRuleSchema = z.object({
  field: z.enum(CONDITION_FIELDS),
  operator: z.enum(CONDITION_OPERATORS),
  value: z.union([z.string(), z.array(z.string())]).optional(),
  caseSensitive: z.boolean().optional(),
});

export type ConditionRule = z.infer<typeof ConditionRuleSchema>;

export const ConditionGroupSchema = z.object({
  match: z.enum(['all', 'any']).default('all'),
  rules: z.array(ConditionRuleSchema).default([]),
});

export type ConditionGroup = z.infer<typeof ConditionGroupSchema>;

export const ActionStepSpecSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('add_tag'),
    tag: z.string().trim().min(1).max(64),
  }),
  z.object({
    type: z.literal('link_context'),
    contextSlug: z.string().trim().min(1).max(64),
    createIfMissing: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('set_status'),
    status: z.enum(ITEM_STATUSES),
  }),
  z.object({
    type: z.literal('create_task'),
    titleTemplate: z.string().trim().min(1).max(240),
    bodyTemplate: z.string().max(4000).optional(),
    contextSlug: z.string().trim().min(1).max(64).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
  }),
  z.object({
    type: z.literal('create_note'),
    titleTemplate: z.string().trim().min(1).max(240),
    bodyTemplate: z.string().max(8000).optional(),
    contextSlug: z.string().trim().min(1).max(64).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
  }),
  z.object({
    type: z.literal('append_to_note'),
    targetItemId: z.string().trim().min(1).optional(),
    targetTitle: z.string().trim().min(1).max(240).optional(),
    textTemplate: z.string().min(1).max(4000),
  }),
  z.object({
    type: z.literal('propose_memory'),
    factTemplate: z.string().trim().min(1).max(500),
  }),
  z.object({
    type: z.literal('soft_delete_item'),
    reason: z.string().max(240).optional(),
  }),
  z.object({
    type: z.literal('summarize_with_ai'),
    appendToItem: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('trigger_lan_sync'),
    peerDeviceId: z.string().trim().min(1).optional(),
  }),
]);

export type ActionStepSpec = z.infer<typeof ActionStepSpecSchema>;
export type ActionRiskLevel = 'safe' | 'requires_approval';

export const AutomationDraftSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  trigger: TriggerSpecSchema,
  conditions: ConditionGroupSchema.default({ match: 'all', rules: [] }),
  actions: z.array(ActionStepSpecSchema).min(1).max(12),
  requiresApproval: z.boolean().default(false),
});

export type AutomationDraft = z.infer<typeof AutomationDraftSchema>;

export interface ConditionEvalContext {
  eventType: string;
  item?: Item | null;
  itemTags?: string[];
  itemContextSlugs?: string[];
  extension?: string | null;
}

export interface ConditionEvalResult {
  matched: boolean;
  diagnostics: string[];
}

export function extractFileExtension(item?: Item | null): string {
  if (!item) return '';
  const candidates = [item.source_uri ?? '', item.title ?? ''];
  for (const raw of candidates) {
    const clean = (raw.split('?')[0] ?? '').split('#')[0] ?? '';
    const match = clean.match(/\.([a-zA-Z0-9]{1,12})$/);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  if (item.mime_type) {
    const mime = item.mime_type.toLowerCase();
    if (mime.includes('pdf')) return 'pdf';
    if (mime.includes('markdown')) return 'md';
    if (mime.includes('plain')) return 'txt';
    if (mime.includes('png')) return 'png';
    if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  }
  return '';
}

function getFieldValues(field: ConditionField, ctx: ConditionEvalContext): string[] {
  switch (field) {
    case 'event.type':
      return [ctx.eventType];
    case 'item.type':
      return ctx.item ? [ctx.item.type] : [];
    case 'item.title':
      return ctx.item ? [ctx.item.title] : [];
    case 'item.body_md':
      return ctx.item ? [ctx.item.body_md.slice(0, AUTOMATION_TEXT_SCAN_LIMIT)] : [];
    case 'item.extracted_text':
      return ctx.item ? [ctx.item.extracted_text.slice(0, AUTOMATION_TEXT_SCAN_LIMIT)] : [];
    case 'item.source_uri':
      return ctx.item?.source_uri ? [ctx.item.source_uri] : [];
    case 'item.mime_type':
      return ctx.item?.mime_type ? [ctx.item.mime_type] : [];
    case 'item.status':
      return ctx.item ? [ctx.item.status] : [];
    case 'item.extension': {
      const ext = (ctx.extension ?? extractFileExtension(ctx.item)).replace(/^\./, '').toLowerCase();
      return ext ? [ext] : [];
    }
    case 'item.tag':
      return (ctx.itemTags ?? []).map((t) => t.replace(/^#/, ''));
    case 'item.context_slug':
      return (ctx.itemContextSlugs ?? []).map((s) => s.replace(/^@/, ''));
    default:
      return [];
  }
}

function evaluateSingleRule(
  rule: ConditionRule,
  ctx: ConditionEvalContext,
  diagnostics: string[],
): boolean {
  const values = getFieldValues(rule.field, ctx);
  const caseSensitive = rule.caseSensitive === true;
  const norm = (s: string) => (caseSensitive ? s : s.toLowerCase());

  if (rule.operator === 'is_empty') {
    return values.length === 0 || values.every((v) => v.trim().length === 0);
  }
  if (rule.operator === 'is_not_empty') {
    return values.some((v) => v.trim().length > 0);
  }

  const rawTarget = rule.value;
  const targetList = Array.isArray(rawTarget)
    ? rawTarget.map((v) => v.trim()).filter(Boolean)
    : typeof rawTarget === 'string'
      ? [rawTarget]
      : [];
  const targetStr = targetList[0] ?? '';

  if (rule.operator === 'equals') {
    return values.some((v) => norm(v) === norm(targetStr));
  }
  if (rule.operator === 'not_equals') {
    return values.every((v) => norm(v) !== norm(targetStr));
  }
  if (rule.operator === 'contains') {
    if (!targetStr) return false;
    return values.some((v) => norm(v).includes(norm(targetStr)));
  }
  if (rule.operator === 'not_contains') {
    if (!targetStr) return true;
    return values.every((v) => !norm(v).includes(norm(targetStr)));
  }
  if (rule.operator === 'starts_with') {
    if (!targetStr) return false;
    return values.some((v) => norm(v).startsWith(norm(targetStr)));
  }
  if (rule.operator === 'in') {
    const allowed = new Set(
      (Array.isArray(rawTarget)
        ? rawTarget
        : targetStr.split(',').map((s) => s.trim())
      )
        .filter(Boolean)
        .map(norm),
    );
    return values.some((v) => allowed.has(norm(v)));
  }
  if (rule.operator === 'matches_regex') {
    if (!targetStr) return false;
    if (targetStr.length > AUTOMATION_REGEX_MAX_LEN) {
      diagnostics.push(
        `Regex on ${rule.field} exceeded ${AUTOMATION_REGEX_MAX_LEN}-char safety cap`,
      );
      return false;
    }
    try {
      const re = new RegExp(targetStr, caseSensitive ? '' : 'i');
      return values.some((v) => re.test(v.slice(0, AUTOMATION_TEXT_SCAN_LIMIT)));
    } catch (err) {
      diagnostics.push(
        `Invalid regex "${targetStr}" on ${rule.field}: ${err instanceof Error ? err.message : 'SyntaxError'}`,
      );
      return false;
    }
  }

  return false;
}

export function evaluateConditionGroup(
  group: ConditionGroup,
  ctx: ConditionEvalContext,
): ConditionEvalResult {
  const diagnostics: string[] = [];
  if (!group.rules || group.rules.length === 0) {
    return { matched: true, diagnostics };
  }

  if (group.match === 'any') {
    for (const rule of group.rules) {
      if (evaluateSingleRule(rule, ctx, diagnostics)) {
        return { matched: true, diagnostics };
      }
    }
    return { matched: false, diagnostics };
  }

  for (const rule of group.rules) {
    if (!evaluateSingleRule(rule, ctx, diagnostics)) {
      return { matched: false, diagnostics };
    }
  }
  return { matched: true, diagnostics };
}
