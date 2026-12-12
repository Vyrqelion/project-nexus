import {
  ITEM_STATUSES,
  ITEM_TYPES,
  type ItemStatus,
  type ItemType,
} from '@nexus/core-schema';
import {
  findCommandByName,
  matchCommands,
  type NexusCommandDefinition,
} from './commandRegistry';

export interface CaptureCommand {
  mode: 'capture';
  raw: string;
  itemType: 'note' | 'task';
  title: string;
  body: string;
  contexts: string[];
  tags: string[];
}

export interface ContextJumpCommand {
  mode: 'context';
  raw: string;
  contextQuery: string;
}

export interface SlashCommand {
  mode: 'command';
  raw: string;
  commandName: string;
  args: string;
  exactMatch: NexusCommandDefinition | null;
  matches: NexusCommandDefinition[];
}

export interface AiQueryCommand {
  mode: 'ai_query';
  raw: string;
  question: string;
  fallbackKeywords: string;
}

export interface SearchCommand {
  mode: 'search';
  raw: string;
  searchQuery: string;
  typeFilter: ItemType | null;
  statusFilter: ItemStatus | null;
  tagFilter: string | null;
  contextFilter: string | null;
}

export type ParsedCommand =
  | CaptureCommand
  | ContextJumpCommand
  | SlashCommand
  | AiQueryCommand
  | SearchCommand;

const VALID_TYPES = new Set<string>(ITEM_TYPES);
const VALID_STATUSES = new Set<string>(ITEM_STATUSES);

const STOP_WORDS = new Set<string>([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'what', 'where', 'when', 'who', 'why', 'how', 'which', 'did', 'do', 'does',
  'i', 'me', 'my', 'we', 'our', 'you', 'your', 'it', 'its', 'this', 'that',
  'about', 'for', 'from', 'in', 'into', 'of', 'on', 'to', 'with', 'at', 'by',
  'and', 'or', 'but', 'if', 'then', 'so', 'as', 'can', 'could', 'should', 'would',
]);

export function slugifyContextName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function dedupePreserveOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of values) {
    if (!seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

function parseCaptureInput(raw: string): CaptureCommand {
  let content = raw.trim().slice(1).trim();
  let itemType: 'note' | 'task' = 'note';

  // Detect optional task prefix: `[]` or `[ ]` at the start of capture text
  const taskPrefixMatch = /^\[\s*\]\s*/.exec(content);
  if (taskPrefixMatch) {
    itemType = 'task';
    content = content.slice(taskPrefixMatch[0].length);
  }

  const contexts: string[] = [];
  const tags: string[] = [];

  // Extract inline `@contextSlug` mentions (preceded by start or whitespace)
  content = content.replace(/(^|\s)@([a-zA-Z0-9][a-zA-Z0-9_-]*)/g, (_m, lead: string, slug: string) => {
    const normalized = slugifyContextName(slug);
    if (normalized) {
      contexts.push(normalized);
    }
    return lead;
  });

  // Extract inline `#tag` tokens (preceded by start or whitespace)
  content = content.replace(/(^|\s)#([a-zA-Z0-9][a-zA-Z0-9_-]*)/g, (_m, lead: string, tag: string) => {
    const normalized = tag.trim().toLowerCase();
    if (normalized) {
      tags.push(normalized);
    }
    return lead;
  });

  // Clean up extra spaces while preserving explicit newlines for multi-line body capture
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1));

  const title = lines[0] ?? '';
  const body = lines.slice(1).join('\n').trim();

  return {
    mode: 'capture',
    raw,
    itemType,
    title,
    body,
    contexts: dedupePreserveOrder(contexts),
    tags: dedupePreserveOrder(tags),
  };
}

function parseSearchInput(raw: string): SearchCommand {
  let remaining = raw.trim();
  let typeFilter: ItemType | null = null;
  let statusFilter: ItemStatus | null = null;
  let tagFilter: string | null = null;
  let contextFilter: string | null = null;

  // Extract `type:<value>`
  remaining = remaining.replace(/(^|\s)type:([a-zA-Z]+)/gi, (full, lead: string, val: string) => {
    const lower = val.toLowerCase();
    if (VALID_TYPES.has(lower)) {
      typeFilter = lower as ItemType;
      return lead;
    }
    return full;
  });

  // Extract `status:<value>`
  remaining = remaining.replace(/(^|\s)status:([a-zA-Z]+)/gi, (full, lead: string, val: string) => {
    const lower = val.toLowerCase();
    if (VALID_STATUSES.has(lower)) {
      statusFilter = lower as ItemStatus;
      return lead;
    }
    return full;
  });

  // Extract `#tag`
  remaining = remaining.replace(/(^|\s)#([a-zA-Z0-9][a-zA-Z0-9_-]*)/g, (_m, lead: string, val: string) => {
    if (!tagFilter) {
      tagFilter = val.toLowerCase();
    }
    return lead;
  });

  // Extract `@context`
  remaining = remaining.replace(/(^|\s)@([a-zA-Z0-9][a-zA-Z0-9_-]*)/g, (_m, lead: string, val: string) => {
    const slug = slugifyContextName(val);
    if (!contextFilter && slug) {
      contextFilter = slug;
    }
    return lead;
  });

  const searchQuery = remaining.replace(/\s+/g, ' ').trim();

  return {
    mode: 'search',
    raw,
    searchQuery,
    typeFilter,
    statusFilter,
    tagFilter,
    contextFilter,
  };
}

function extractAiFallbackKeywords(question: string): string {
  const words = question
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

  return dedupePreserveOrder(words).join(' ');
}

/**
 * Parses raw Command Bar input into a discriminated union `ParsedCommand`.
 */
export function parseCommandInput(raw: string): ParsedCommand {
  const trimmed = raw.trim();

  if (trimmed.startsWith('+')) {
    return parseCaptureInput(raw);
  }

  if (trimmed.startsWith('@')) {
    return {
      mode: 'context',
      raw,
      contextQuery: trimmed.slice(1).trim(),
    };
  }

  if (trimmed.startsWith('/')) {
    const withoutSlash = trimmed.slice(1).trim();
    const spaceIdx = withoutSlash.search(/\s/);
    const commandName = spaceIdx === -1 ? withoutSlash : withoutSlash.slice(0, spaceIdx);
    const args = spaceIdx === -1 ? '' : withoutSlash.slice(spaceIdx + 1).trim();

    return {
      mode: 'command',
      raw,
      commandName: commandName.toLowerCase(),
      args,
      exactMatch: findCommandByName(commandName),
      matches: matchCommands(commandName),
    };
  }

  if (trimmed.startsWith('?')) {
    const question = trimmed.slice(1).trim();
    return {
      mode: 'ai_query',
      raw,
      question,
      fallbackKeywords: extractAiFallbackKeywords(question),
    };
  }

  return parseSearchInput(raw);
}
