export type BuiltInCommandId =
  | 'new-note'
  | 'new-task'
  | 'new-context'
  | 'inbox'
  | 'vault'
  | 'diagnostics'
  | 'export'
  | 'scan'
  | 'memory'
  | 'ai'
  | 'sync'
  | 'pair'
  | 'automations';

export interface NexusCommandDefinition {
  id: BuiltInCommandId;
  trigger: string;
  label: string;
  description: string;
  keywords: readonly string[];
}

export const COMMAND_REGISTRY: readonly NexusCommandDefinition[] = [
  {
    id: 'new-note',
    trigger: '/new-note',
    label: 'New Note',
    description: 'Create a blank Markdown note and open the editor',
    keywords: ['note', 'create', 'write', 'markdown', 'new'],
  },
  {
    id: 'new-task',
    trigger: '/new-task',
    label: 'New Task',
    description: 'Create a task in Inbox or active Context',
    keywords: ['task', 'todo', 'action', 'checkbox', 'new'],
  },
  {
    id: 'new-context',
    trigger: '/new-context',
    label: 'New Context',
    description: 'Create a new Context hub for organizing items',
    keywords: ['context', 'workspace', 'project', 'space', 'folder', 'new'],
  },
  {
    id: 'inbox',
    trigger: '/inbox',
    label: 'Open Inbox',
    description: 'Jump to the Now screen Inbox triage queue',
    keywords: ['inbox', 'now', 'triage', 'queue', 'today'],
  },
  {
    id: 'vault',
    trigger: '/vault',
    label: 'Open Vault',
    description: 'Jump to the Vault library and Context hubs',
    keywords: ['vault', 'library', 'all', 'archive', 'browse'],
  },
  {
    id: 'diagnostics',
    trigger: '/diagnostics',
    label: 'System Diagnostics',
    description: 'Jump to System SQLite, SQLCipher, and FTS5 diagnostics',
    keywords: ['diagnostics', 'system', 'sqlite', 'fts5', 'health', 'status'],
  },
  {
    id: 'export',
    trigger: '/export',
    label: 'Export Portable Backup ZIP',
    description: 'Export Markdown, JSON, and attachments to a portable .zip archive',
    keywords: ['export', 'backup', 'zip', 'download', 'archive', 'portable'],
  },
  {
    id: 'scan',
    trigger: '/scan',
    label: 'Scan Watched Folders Now',
    description: 'Run an immediate SAF delta scan across enabled watched folders',
    keywords: ['scan', 'saf', 'folder', 'index', 'pdf', 'files'],
  },
  {
    id: 'memory',
    trigger: '/memory',
    label: 'Personal Memory Manager',
    description: 'Review, add, approve, or edit explicit and AI-derived memories',
    keywords: ['memory', 'memories', 'remember', 'facts', 'ai', 'profile'],
  },
  {
    id: 'ai',
    trigger: '/ai',
    label: 'Intelligence & AI Settings',
    description: 'Configure Offline Engine, Gemini BYOK key, and Outbound Privacy Audit',
    keywords: ['ai', 'intelligence', 'gemini', 'openai', 'model', 'key', 'audit'],
  },
  {
    id: 'sync',
    trigger: '/sync',
    label: 'Sync Now over Wi-Fi',
    description: 'Run encrypted local LAN sync with paired NEXUS devices',
    keywords: ['sync', 'lan', 'wifi', 'devices', 'windows', 'android', 'companion'],
  },
  {
    id: 'pair',
    trigger: '/pair',
    label: 'Pair Device over LAN',
    description: 'Pair phone and laptop via QR code or IP:Port + 6-digit PIN',
    keywords: ['pair', 'qr', 'pin', 'connect', 'device', 'lan', 'link'],
  },
] as const;

/**
 * Filters built-in commands by name/trigger/label/keywords.
 */
export function matchCommands(query: string): NexusCommandDefinition[] {
  const normalized = query.trim().replace(/^\/+/, '').toLowerCase();
  if (!normalized) {
    return [...COMMAND_REGISTRY];
  }

  return COMMAND_REGISTRY.filter((cmd) => {
    const triggerBody = cmd.trigger.slice(1).toLowerCase();
    return (
      triggerBody.includes(normalized) ||
      cmd.id.toLowerCase().includes(normalized) ||
      cmd.label.toLowerCase().includes(normalized) ||
      cmd.description.toLowerCase().includes(normalized) ||
      cmd.keywords.some((kw) => kw.toLowerCase().includes(normalized))
    );
  });
}

export function findCommandByName(name: string): NexusCommandDefinition | null {
  const normalized = name.trim().replace(/^\/+/, '').toLowerCase();
  if (!normalized) return null;
  return (
    COMMAND_REGISTRY.find(
      (cmd) =>
        cmd.id.toLowerCase() === normalized ||
        cmd.trigger.slice(1).toLowerCase() === normalized,
    ) ?? null
  );
}
').toLowerCase();
  if (!normalized) return null;
  return (
    COMMAND_REGISTRY.find(
      (cmd) =>
        cmd.id.toLowerCase() === normalized ||
        cmd.trigger.slice(1).toLowerCase() === normalized,
    ) ?? null
  );
}
