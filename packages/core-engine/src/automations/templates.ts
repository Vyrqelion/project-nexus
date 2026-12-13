import type { AutomationDraft } from './schema';

export interface AutomationStarterTemplate {
  id: string;
  badge: string;
  draft: AutomationDraft;
}

export const AUTOMATION_STARTER_TEMPLATES: readonly AutomationStarterTemplate[] = [
  {
    id: 'study-pdfs',
    badge: 'Safe · Files',
    draft: {
      name: 'Auto-Organize Study PDFs',
      description: 'Tag indexed study PDFs with #study and link them to @study.',
      enabled: true,
      trigger: { type: 'file.indexed', extensions: ['pdf'] },
      conditions: {
        match: 'any',
        rules: [
          {
            field: 'item.title',
            operator: 'matches_regex',
            value: 'syllabus|notes|exam|chapter',
          },
          {
            field: 'item.extracted_text',
            operator: 'matches_regex',
            value: 'syllabus|notes|exam|chapter',
          },
        ],
      },
      actions: [
        { type: 'add_tag', tag: 'study' },
        { type: 'link_context', contextSlug: 'study', createIfMissing: true },
      ],
      requiresApproval: false,
    },
  },
  {
    id: 'youtube-watchlist',
    badge: 'Safe · Share',
    draft: {
      name: 'YouTube Watchlist',
      description: 'Tag shared YouTube links #watch and create a Watch task.',
      enabled: true,
      trigger: { type: 'share.received', sourceKind: 'url' },
      conditions: {
        match: 'all',
        rules: [
          {
            field: 'item.source_uri',
            operator: 'matches_regex',
            value: 'youtube\\.com|youtu\\.be',
          },
        ],
      },
      actions: [
        { type: 'add_tag', tag: 'watch' },
        { type: 'create_task', titleTemplate: 'Watch: {{item.title}}' },
      ],
      requiresApproval: false,
    },
  },
  {
    id: 'actionable-note',
    badge: 'Safe · Notes',
    draft: {
      name: 'Actionable Note Capture',
      description: 'When a note contains TODO:, tag #actionable and create a follow-up task.',
      enabled: true,
      trigger: { type: 'item.created', itemTypes: ['note'] },
      conditions: {
        match: 'all',
        rules: [
          {
            field: 'item.body_md',
            operator: 'contains',
            value: 'TODO:',
          },
        ],
      },
      actions: [
        { type: 'add_tag', tag: 'actionable' },
        { type: 'create_task', titleTemplate: 'Follow up: {{item.title}}' },
      ],
      requiresApproval: false,
    },
  },
  {
    id: 'research-ai-summary',
    badge: 'Approval-Gated · AI',
    draft: {
      name: 'AI Summary on Tagged Research',
      description: 'Queue an approval-gated AI summary when an item mentions research or paper.',
      enabled: true,
      trigger: { type: 'item.created' },
      conditions: {
        match: 'any',
        rules: [
          {
            field: 'item.title',
            operator: 'matches_regex',
            value: 'research|paper',
          },
          {
            field: 'item.body_md',
            operator: 'matches_regex',
            value: 'research|paper',
          },
        ],
      },
      actions: [{ type: 'summarize_with_ai', appendToItem: true }],
      requiresApproval: true,
    },
  },
];
