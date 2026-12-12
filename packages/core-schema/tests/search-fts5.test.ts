import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createNexusRepositories,
  runMigrations,
  sanitizeFtsQuery,
  type NexusRepositories,
} from '../src/index';
import { NodeSqliteDriver } from './nodeSqliteDriver';

describe('FTS5 SearchRepository', () => {
  let driver: NodeSqliteDriver;
  let repos: NexusRepositories;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    repos = createNexusRepositories(driver, { deviceId: 'search-test-dev' });
  });

  afterEach(() => {
    driver.close();
  });

  it('ranks title matches above body matches via weighted BM25 and returns snippet highlights', async () => {
    const bodyMatch = await repos.items.create({
      type: 'note',
      title: 'Weekly Engineering Notes',
      body_md: 'Today we discussed quantum cryptography protocols in detail.',
    });

    const titleMatch = await repos.items.create({
      type: 'note',
      title: 'Quantum Cryptography Protocol',
      body_md: 'Short summary of key exchange design.',
    });

    const results = await repos.search.search('quantum cryptography');
    expect(results).toHaveLength(2);
    expect(results[0]?.item.id).toBe(titleMatch.id);
    expect(results[1]?.item.id).toBe(bodyMatch.id);
    // In SQLite FTS5 bm25(), more negative = better relevance
    expect(results[0]!.rank).toBeLessThan(results[1]!.rank);
    expect(results[0]!.snippet).toContain('<mark>');
  });

  it('supports instant type-ahead prefix search', async () => {
    const item = await repos.items.create({
      type: 'bookmark',
      title: 'TypeScript Monorepo Handbook',
      body_md: 'Configuring pnpm workspaces and Metro bundler.',
    });

    const results = await repos.search.search('monorep');
    expect(results).toHaveLength(1);
    expect(results[0]?.item.id).toBe(item.id);
  });

  it('indexes tags in items_fts and updates searchability when tags are added or removed', async () => {
    const item = await repos.items.create({
      type: 'snippet',
      title: 'PRAGMA WAL Config',
      body_md: 'PRAGMA journal_mode = WAL;',
      tags: ['database', 'performance'],
    });

    const initial = await repos.search.search('performance');
    expect(initial).toHaveLength(1);
    expect(initial[0]?.item.id).toBe(item.id);
    expect(initial[0]?.tags).toContain('performance');

    await repos.items.addTag(item.id, 'sqlcipher');
    const afterAdd = await repos.search.search('sqlcipher');
    expect(afterAdd).toHaveLength(1);
    expect(afterAdd[0]?.item.id).toBe(item.id);

    await repos.items.removeTag(item.id, 'sqlcipher');
    const afterRemove = await repos.search.search('sqlcipher');
    expect(afterRemove).toHaveLength(0);
  });

  it('excludes soft-deleted items from FTS5 search results immediately', async () => {
    const item = await repos.items.create({
      type: 'note',
      title: 'Ephemeral Secret Draft',
      body_md: 'UniqueKeywordZebra99',
    });

    expect(await repos.search.search('UniqueKeywordZebra99')).toHaveLength(1);

    await repos.items.softDelete(item.id);
    expect(await repos.search.search('UniqueKeywordZebra99')).toHaveLength(0);
  });

  it('safely sanitizes hostile FTS5 syntax characters without throwing SQLite errors', async () => {
    await repos.items.create({
      type: 'note',
      title: 'C++ / Rust: Error (404) - "Not Found"',
      body_md: 'Path C:\\Users\\Nexus\\config.toml ^2026 *wildcard* OR NOT NEAR',
    });

    const hostileQueries = [
      '"unclosed quote',
      '-leading-dash',
      '***',
      'title:injection',
      '((nested)) ^caret',
      "it's a /path\\test",
      'OR AND NOT NEAR',
      '   ',
      '"" -- ** :: () ^^ \'\' // \\\\',
      'Rust: "Not Found" (404)',
    ];

    for (const q of hostileQueries) {
      await expect(repos.search.search(q)).resolves.toBeDefined();
    }

    expect(sanitizeFtsQuery('*** --- ()')).toBeNull();
    const matched = await repos.search.search('Rust: "Not Found" (404)');
    expect(matched).toHaveLength(1);
  });
});
