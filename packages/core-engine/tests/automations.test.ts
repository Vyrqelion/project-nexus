import {
  createNexusRepositories,
  runMigrations,
  type NexusRepositories,
} from '@nexus/core-schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeSqliteDriver } from '../../core-schema/tests/nodeSqliteDriver';
import {
  AUTOMATION_STARTER_TEMPLATES,
  AUTOMATION_TEXT_SCAN_LIMIT,
  AutomationRunner,
  NexusEventBus,
  buildAutomationDraftOffline,
  buildAutomationDraftWithAi,
  evaluateConditionGroup,
  type AiJsonCompleter,
} from '../src/index';

describe('Phase 4A Event-Driven Automation Engine (Real SQLite)', () => {
  let driver: NodeSqliteDriver;
  let repos: NexusRepositories;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    repos = createNexusRepositories(driver, { deviceId: 'dev-engine-auto' });
  });

  afterEach(() => {
    driver.close();
  });

  it('evaluates all/any conditions, safely isolates invalid regex, and enforces 16 KB scan cap', async () => {
    const padding = 'a'.repeat(AUTOMATION_TEXT_SCAN_LIMIT + 500);
    const item = await repos.items.create({
      type: 'file',
      title: 'Physics Chapter 4 Syllabus.pdf',
      body_md: 'Notes on optics',
      extracted_text: `${padding}HIDDEN_BEYOND_CAP`,
      mime_type: 'application/pdf',
    });

    const badRegex = evaluateConditionGroup(
      {
        match: 'all',
        rules: [{ field: 'item.title', operator: 'matches_regex', value: '[unclosed(' }],
      },
      { eventType: 'file.indexed', item },
    );
    expect(badRegex.matched).toBe(false);
    expect(badRegex.diagnostics.length).toBeGreaterThan(0);

    const beyondCap = evaluateConditionGroup(
      {
        match: 'all',
        rules: [{ field: 'item.extracted_text', operator: 'contains', value: 'HIDDEN_BEYOND_CAP' }],
      },
      { eventType: 'file.indexed', item },
    );
    expect(beyondCap.matched).toBe(false);

    const anyMatch = evaluateConditionGroup(
      {
        match: 'any',
        rules: [
          { field: 'item.title', operator: 'contains', value: 'chemistry' },
          { field: 'item.title', operator: 'matches_regex', value: 'syllabus|chapter' },
        ],
      },
      { eventType: 'file.indexed', item },
    );
    expect(anyMatch.matched).toBe(true);
  });

  it('executes sequential safe actions and cleanly reverses them in reverse order via undoRun', async () => {
    await repos.automations.create({
      name: 'Organize Study Note',
      trigger_type: 'item.created',
      trigger_json: JSON.stringify({ type: 'item.created', itemTypes: ['note'] }),
      conditions_json: JSON.stringify({
        match: 'all',
        rules: [{ field: 'item.body_md', operator: 'contains', value: 'TODO:' }],
      }),
      actions_json: JSON.stringify([
        { type: 'add_tag', tag: 'actionable' },
        { type: 'link_context', contextSlug: 'exams', createIfMissing: true },
        { type: 'set_status', status: 'active' },
        { type: 'create_task', titleTemplate: 'Follow up: {{item.title}}' },
        { type: 'propose_memory', factTemplate: 'Tracking {{item.title}}' },
      ]),
      requires_approval: false,
    });

    const item = await repos.items.create({
      type: 'note',
      title: 'Optics Revision',
      body_md: 'TODO: solve 15 numericals',
      status: 'inbox',
    });

    const runner = new AutomationRunner({ driver, repos });
    const runs = await runner.handleEvent({
      type: 'item.created',
      itemId: item.id,
      itemType: 'note',
      timestamp: new Date().toISOString(),
      meta: { origin: 'user', depth: 0 },
    });

    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe('succeeded');

    const tagsAfter = await repos.items.getTagsForItem(item.id);
    expect(tagsAfter.map((t) => t.name)).toContain('actionable');

    const ctxAfter = await repos.contexts.getBySlug('exams');
    expect(ctxAfter).not.toBeNull();
    const edgesAfter = await repos.edges.getOutgoing(item.id, 'in_context');
    expect(edgesAfter).toHaveLength(1);

    const itemAfter = await repos.items.getById(item.id);
    expect(itemAfter?.status).toBe('active');

    const tasksAfter = await repos.items.listSummaries({ type: 'task' });
    expect(tasksAfter).toHaveLength(1);
    expect(tasksAfter[0]!.title).toBe('Follow up: Optics Revision');

    const memsAfter = await repos.memories.list({ approvalStatus: 'pending' });
    expect(memsAfter).toHaveLength(1);

    const undone = await runner.undoRun(runs[0]!.id);
    expect(undone.status).toBe('undone');

    expect((await repos.items.getTagsForItem(item.id)).map((t) => t.name)).not.toContain('actionable');
    expect(await repos.edges.getOutgoing(item.id, 'in_context')).toHaveLength(0);
    expect((await repos.items.getById(item.id))?.status).toBe('inbox');
    expect(await repos.items.listSummaries({ type: 'task' })).toHaveLength(0);
    expect(await repos.memories.list({ approvalStatus: 'pending' })).toHaveLength(0);
  });

  it('prevents infinite recursion when item.created -> create_task re-emits an automation event', async () => {
    await repos.automations.create({
      name: 'Auto Task From Any Item',
      trigger_type: 'item.created',
      trigger_json: JSON.stringify({ type: 'item.created' }),
      conditions_json: JSON.stringify({ match: 'all', rules: [] }),
      actions_json: JSON.stringify([
        { type: 'create_task', titleTemplate: 'Follow up: {{item.title}}' },
      ]),
      requires_approval: false,
    });

    const bus = new NexusEventBus();
    const runner = new AutomationRunner({
      driver,
      repos,
      callbacks: {
        onItemCreatedByAutomation: (created, runId) => {
          void bus.emitAndWait({
            type: 'item.created',
            itemId: created.id,
            itemType: created.type,
            meta: { origin: 'automation', depth: 1, sourceAutomationRunId: runId },
          });
        },
      },
    });

    bus.subscribe(async (event) => {
      await runner.handleEvent(event);
    });

    const seed = await repos.items.create({
      type: 'note',
      title: 'Trigger Note',
      body_md: 'hello',
    });

    await bus.emitAndWait({
      type: 'item.created',
      itemId: seed.id,
      itemType: 'note',
      meta: { origin: 'user', depth: 0 },
    });

    const allTasks = await repos.items.listSummaries({ type: 'task' });
    expect(allTasks).toHaveLength(1);
    const allRuns = await repos.automationRuns.listRecent(20);
    expect(allRuns).toHaveLength(1);
  });

  it('pauses approval-gated actions in Approval Queue, executes on approveRun, skips on rejectRun, and handles deleted targets gracefully', async () => {
    await repos.automations.create({
      name: 'Cleanup Temp Notes',
      trigger_type: 'item.created',
      trigger_json: JSON.stringify({ type: 'item.created', itemTypes: ['note'] }),
      conditions_json: JSON.stringify({
        match: 'all',
        rules: [{ field: 'item.title', operator: 'starts_with', value: 'TEMP:' }],
      }),
      actions_json: JSON.stringify([
        { type: 'add_tag', tag: 'flagged-temp' },
        { type: 'soft_delete_item', reason: 'Temporary scratch note' },
      ]),
      requires_approval: false,
    });

    const runner = new AutomationRunner({ driver, repos });

    const temp1 = await repos.items.create({ type: 'note', title: 'TEMP: scratch 1', body_md: '' });
    const [run1] = await runner.handleEvent({
      type: 'item.created',
      itemId: temp1.id,
      itemType: 'note',
      timestamp: new Date().toISOString(),
      meta: { origin: 'user', depth: 0 },
    });

    expect(run1!.status).toBe('awaiting_approval');
    expect((await repos.items.getTagsForItem(temp1.id)).map((t) => t.name)).toContain('flagged-temp');
    expect(await repos.items.getById(temp1.id)).not.toBeNull();

    const approved = await runner.approveRun(run1!.id);
    expect(approved.status).toBe('succeeded');
    expect(await repos.items.getById(temp1.id)).toBeNull();

    const temp2 = await repos.items.create({ type: 'note', title: 'TEMP: scratch 2', body_md: '' });
    const [run2] = await runner.handleEvent({
      type: 'item.created',
      itemId: temp2.id,
      itemType: 'note',
      timestamp: new Date().toISOString(),
      meta: { origin: 'user', depth: 0 },
    });
    expect(run2!.status).toBe('awaiting_approval');
    const rejected = await runner.rejectRun(run2!.id);
    expect(rejected.status).toBe('rejected');
    expect(await repos.items.getById(temp2.id)).not.toBeNull();

    const temp3 = await repos.items.create({ type: 'note', title: 'TEMP: scratch 3', body_md: '' });
    const [run3] = await runner.handleEvent({
      type: 'item.created',
      itemId: temp3.id,
      itemType: 'note',
      timestamp: new Date().toISOString(),
      meta: { origin: 'user', depth: 0 },
    });
    await repos.items.softDelete(temp3.id);
    const failedApprove = await runner.approveRun(run3!.id);
    expect(failedApprove.status).toBe('failed');
    expect(failedApprove.error_text).toContain('deleted before approval');
    expect(JSON.parse(failedApprove.undo_payload_json)).toHaveLength(1);
  });

  it('builds valid Zod rule drafts offline and falls back cleanly when AI returns invalid JSON', async () => {
    const pdfRes = buildAutomationDraftOffline(
      'When a PDF is saved mentioning syllabus, tag #study and link @exams',
    );
    expect(pdfRes.draft.trigger.type).toBe('file.indexed');
    expect(pdfRes.draft.actions.some((a) => a.type === 'add_tag' && a.tag === 'study')).toBe(true);
    expect(pdfRes.draft.actions.some((a) => a.type === 'link_context' && a.contextSlug === 'exams')).toBe(true);
    expect(pdfRes.draft.requiresApproval).toBe(false);

    const ytRes = buildAutomationDraftOffline(
      'When I share a YouTube link, tag #watch and create a task',
    );
    expect(ytRes.draft.trigger.type).toBe('share.received');
    expect(ytRes.draft.actions.some((a) => a.type === 'create_task')).toBe(true);

    const todoRes = buildAutomationDraftOffline(
      'When a note containing TODO: is created, tag #actionable and summarize it',
    );
    expect(todoRes.draft.trigger.type).toBe('item.created');
    expect(todoRes.draft.actions.some((a) => a.type === 'summarize_with_ai')).toBe(true);
    expect(todoRes.draft.requiresApproval).toBe(true);

    const brokenAi: AiJsonCompleter = {
      completeJson: async () => {
        throw new Error('Simulated invalid JSON from LLM');
      },
    };
    const fallbackRes = await buildAutomationDraftWithAi(
      'When a PDF is saved mentioning notes, tag #study',
      brokenAi,
      ['study'],
    );
    expect(fallbackRes.source).toBe('offline_parser');
    expect(fallbackRes.draft.actions.some((a) => a.type === 'add_tag' && a.tag === 'study')).toBe(true);
    expect(AUTOMATION_STARTER_TEMPLATES).toHaveLength(4);
  });
});
