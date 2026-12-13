import { describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  findCommandByName,
  matchCommands,
  parseCommandInput,
  slugifyContextName,
} from '../src/index';

describe('Command Bar Parser', () => {
  it('parses + quick capture notes with multiple @contexts and #tags (deduped & lowercased)', () => {
    const parsed = parseCommandInput(
      '+ Draft Phase 1B spec @NexusCore @mobile-app #Architecture #SQLite #sqlite',
    );
    expect(parsed.mode).toBe('capture');
    if (parsed.mode !== 'capture') return;

    expect(parsed.itemType).toBe('note');
    expect(parsed.title).toBe('Draft Phase 1B spec');
    expect(parsed.body).toBe('');
    expect(parsed.contexts).toEqual(['nexuscore', 'mobile-app']);
    expect(parsed.tags).toEqual(['architecture', 'sqlite']);
  });

  it('detects [] and [ ] task prefixes in + capture mode and supports multi-line bodies', () => {
    const t1 = parseCommandInput('+ [] Buy USB-C cable @hardware #errands');
    expect(t1.mode).toBe('capture');
    if (t1.mode === 'capture') {
      expect(t1.itemType).toBe('task');
      expect(t1.title).toBe('Buy USB-C cable');
      expect(t1.contexts).toEqual(['hardware']);
      expect(t1.tags).toEqual(['errands']);
    }

    const t2 = parseCommandInput('+ [ ] Review SQLCipher PRAGMA order\nVerify on Galaxy A56 #security');
    expect(t2.mode).toBe('capture');
    if (t2.mode === 'capture') {
      expect(t2.itemType).toBe('task');
      expect(t2.title).toBe('Review SQLCipher PRAGMA order');
      expect(t2.body).toBe('Verify on Galaxy A56');
      expect(t2.tags).toEqual(['security']);
    }
  });

  it('parses @ context jump mode', () => {
    const parsed = parseCommandInput('  @project-nexus  ');
    expect(parsed).toEqual({
      mode: 'context',
      raw: '  @project-nexus  ',
      contextQuery: 'project-nexus',
    });
  });

  it('parses / command mode with registry matching and args', () => {
    const parsed = parseCommandInput('/new-task Ship swipe triage');
    expect(parsed.mode).toBe('command');
    if (parsed.mode !== 'command') return;

    expect(parsed.commandName).toBe('new-task');
    expect(parsed.args).toBe('Ship swipe triage');
    expect(parsed.exactMatch?.id).toBe('new-task');
    expect(parsed.matches.map((m) => m.id)).toContain('new-task');

    const bareSlash = parseCommandInput('/');
    expect(bareSlash.mode).toBe('command');
    if (bareSlash.mode === 'command') {
      expect(bareSlash.matches).toHaveLength(COMMAND_REGISTRY.length);
    }
  });

  it('parses ? ai_query mode and extracts FTS5 fallback keywords', () => {
    const parsed = parseCommandInput('? What did I write about SQLite FTS5 ranking?');
    expect(parsed.mode).toBe('ai_query');
    if (parsed.mode !== 'ai_query') return;

    expect(parsed.question).toBe('What did I write about SQLite FTS5 ranking?');
    expect(parsed.fallbackKeywords).toBe('write sqlite fts5 ranking');
  });

  it('parses default search mode with inline type:, status:, #tag, and @context filters', () => {
    const parsed = parseCommandInput(
      'local-first type:note status:active #sqlite @nexus-os',
    );
    expect(parsed).toEqual({
      mode: 'search',
      raw: 'local-first type:note status:active #sqlite @nexus-os',
      searchQuery: 'local-first',
      typeFilter: 'note',
      statusFilter: 'active',
      tagFilter: 'sqlite',
      contextFilter: 'nexus-os',
    });
  });

  it('handles empty, whitespace, and bare prefix edge cases safely', () => {
    expect(parseCommandInput('   ')).toEqual({
      mode: 'search',
      raw: '   ',
      searchQuery: '',
      typeFilter: null,
      statusFilter: null,
      tagFilter: null,
      contextFilter: null,
    });

    const barePlus = parseCommandInput('+   ');
    expect(barePlus.mode).toBe('capture');
    if (barePlus.mode === 'capture') {
      expect(barePlus.title).toBe('');
      expect(barePlus.itemType).toBe('note');
    }

    expect(slugifyContextName('  Project NEXUS v2! ')).toBe('project-nexus-v2');
    expect(findCommandByName('diagnostics')?.id).toBe('diagnostics');
    expect(matchCommands('fts5').map((c) => c.id)).toContain('diagnostics');
  });

  it('resolves Phase 3A /memory and /ai commands in CommandRegistry', () => {
    const mem = parseCommandInput('/memory');
    expect(mem.mode).toBe('command');
    if (mem.mode === 'command') {
      expect(mem.exactMatch?.id).toBe('memory');
    }

    const ai = parseCommandInput('/ai');
    expect(ai.mode).toBe('command');
    if (ai.mode === 'command') {
      expect(ai.exactMatch?.id).toBe('ai');
    }
  });
});