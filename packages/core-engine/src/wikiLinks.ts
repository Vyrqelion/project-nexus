/**
 * Markdown `[[Wiki-Link]]` extractor and edge reconciliation diff engine.
 * Ignores links inside fenced code blocks (``` or ~~~) and inline code spans (`...`).
 */

export interface WikiLinkDiff {
  toAdd: string[];
  toRemove: string[];
}

/**
 * Strips fenced code blocks and inline code spans from Markdown so `[[...]]`
 * inside code examples are not treated as knowledge graph links.
 */
function stripCodeRegions(markdown: string): string {
  // 1. Remove fenced code blocks (``` ... ``` or ~~~ ... ~~~)
  const withoutFenced = markdown.replace(
    /(^|\r?\n)[ \t]*(`{3,}|~{3,})[^\n]*\r?\n[\s\S]*?(?:\r?\n[ \t]*\2[ \t]*(?=\r?\n|$)|$)/g,
    '$1',
  );

  // 2. Remove inline code spans (`...` or ``...``)
  return withoutFenced.replace(/(`+)([\s\S]*?)\1/g, '');
}

/**
 * Extracts unique `[[Target Title]]` references from Markdown text.
 * Supports optional alias syntax `[[Target Title|Display Alias]]` by extracting the target side.
 */
export function extractWikiLinkTargets(markdown: string): string[] {
  if (!markdown || !markdown.includes('[[')) {
    return [];
  }

  const clean = stripCodeRegions(markdown);
  const regex = /\[\[([^[\]\r\n]+?)\]\]/g;
  const seenLower = new Set<string>();
  const targets: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(clean)) !== null) {
    const rawInside = match[1] ?? '';
    const pipeIdx = rawInside.indexOf('|');
    const target = (pipeIdx === -1 ? rawInside : rawInside.slice(0, pipeIdx)).trim();
    if (!target) continue;

    const key = target.toLowerCase();
    if (!seenLower.has(key)) {
      seenLower.add(key);
      targets.push(target);
    }
  }

  return targets;
}

/**
 * Computes which target IDs should be added or removed to reconcile existing outgoing
 * `backlink` edges with the currently referenced target IDs.
 */
export function computeWikiLinkDiff(
  currentTargetIds: readonly string[],
  desiredTargetIds: readonly string[],
): WikiLinkDiff {
  const currentSet = new Set(currentTargetIds);
  const desiredSet = new Set(desiredTargetIds);

  const toAdd: string[] = [];
  for (const id of desiredSet) {
    if (!currentSet.has(id)) {
      toAdd.push(id);
    }
  }

  const toRemove: string[] = [];
  for (const id of currentSet) {
    if (!desiredSet.has(id)) {
      toRemove.push(id);
    }
  }

  return { toAdd, toRemove };
}
