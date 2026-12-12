import { describe, expect, it } from 'vitest';
import { computeWikiLinkDiff, extractWikiLinkTargets } from '../src/index';

describe('Wiki-Link Parser & Edge Diff', () => {
  it('extracts unique [[Title]] targets and supports [[Title|Alias]] syntax', () => {
    const md = `
# Architecture
See [[SQLite Engine]] and [[Command Bar|Universal Bar]].
Duplicate reference to [[sqlite engine]] should be deduplicated.
Also check [[Phase 1B Plan]].
`;
    expect(extractWikiLinkTargets(md)).toEqual([
      'SQLite Engine',
      'Command Bar',
      'Phase 1B Plan',
    ]);
  });

  it('ignores wiki-links inside fenced code blocks and inline code spans', () => {
    const md = [
      'Real link: [[Valid Target]].',
      'Inline code: `[[Inline Ignored]]` and ``[[Double Backtick Ignored]]``.',
      '```ts',
      'const example = "[[Fenced Backtick Ignored]]";',
      '```',
      '~~~md',
      '[[Fenced Tilde Ignored]]',
      '~~~',
      'Another real link: [[Second Valid]].',
    ].join('\n');

    expect(extractWikiLinkTargets(md)).toEqual([
      'Valid Target',
      'Second Valid',
    ]);
  });

  it('handles empty or malformed bracket sequences gracefully', () => {
    expect(extractWikiLinkTargets('')).toEqual([]);
    expect(extractWikiLinkTargets('[[]] [[   ]] [single] [[unclosed')).toEqual([]);
  });

  it('computes exact toAdd and toRemove diffs for backlink edge reconciliation', () => {
    const diff = computeWikiLinkDiff(['id-a', 'id-b', 'id-c'], ['id-b', 'id-d', 'id-e']);
    expect(diff.toAdd).toEqual(['id-d', 'id-e']);
    expect(diff.toRemove).toEqual(['id-a', 'id-c']);

    const unchanged = computeWikiLinkDiff(['id-1'], ['id-1']);
    expect(unchanged).toEqual({ toAdd: [], toRemove: [] });
  });
});
