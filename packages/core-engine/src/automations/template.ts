import type { Item } from '@nexus/core-schema';

export interface TemplateRenderContext {
  item?: Item | null;
  now?: Date;
}

export function renderAutomationTemplate(
  template: string,
  ctx: TemplateRenderContext,
): string {
  const now = ctx.now ?? new Date();
  const iso = now.toISOString();
  const dateStr = iso.slice(0, 10);
  const timeStr = iso.slice(11, 16);

  const tokens: Record<string, string> = {
    'item.title': ctx.item?.title ?? 'Untitled',
    'item.source_uri': ctx.item?.source_uri ?? '',
    'item.type': ctx.item?.type ?? 'note',
    date: dateStr,
    time: timeStr,
  };

  return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_match, key: string) => {
    return Object.prototype.hasOwnProperty.call(tokens, key) ? (tokens[key] ?? '') : '';
  });
}
