import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNexusRepositories, runMigrations, type NexusRepositories } from '../src/index';
import { NodeSqliteDriver } from './nodeSqliteDriver';

describe('Migration 0005, AutomationRepository & AutomationRunRepository', () => {
  let driver: NodeSqliteDriver;
  let repos: NexusRepositories;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    repos = createNexusRepositories(driver, { deviceId: 'dev-auto-01' });
  });

  afterEach(() => {
    driver.close();
  });

  it('creates, updates, toggles, records run metadata, and soft-deletes automations with journal + activity entries', async () => {
    const created = await repos.automations.create({
      name: 'Auto-Tag Study PDFs',
      description: 'Tag study PDFs automatically',
      trigger_type: 'file.indexed',
      trigger_json: JSON.stringify({ type: 'file.indexed', extensions: ['pdf'] }),
      conditions_json: JSON.stringify({
        match: 'all',
        rules: [{ field: 'item.title', operator: 'contains', value: 'syllabus' }],
      }),
      actions_json: JSON.stringify([{ type: 'add_tag', tag: 'study' }]),
      requires_approval: false,
    });

    expect(created.enabled).toBe(true);
    expect(created.run_count).toBe(0);
    expect(created.requires_approval).toBe(false);

    const fetched = await repos.automations.getById(created.id);
    expect(fetched?.name).toBe('Auto-Tag Study PDFs');

    const listed = await repos.automations.list({ enabledOnly: true, triggerType: 'file.indexed' });
    expect(listed).toHaveLength(1);

    const toggled = await repos.automations.setEnabled(created.id, false);
    expect(toggled.enabled).toBe(false);
    expect(await repos.automations.list({ enabledOnly: true })).toHaveLength(0);

    const now = new Date().toISOString();
    await repos.automations.recordRunMetadata(created.id, now, null);
    const afterRun = await repos.automations.getById(created.id);
    expect(afterRun?.run_count).toBe(1);
    expect(afterRun?.last_run_at).toBe(now);

    await repos.automations.softDelete(created.id);
    expect(await repos.automations.getById(created.id)).toBeNull();
    const deletedRow = await repos.automations.getById(created.id, true);
    expect(deletedRow?.deleted_at).not.toBeNull();

    const journalRows = await repos.journal.getChangesSince(null);
    const autoJournal = journalRows.filter((j) => j.entity_table === 'automations');
    expect(autoJournal.map((j) => j.op)).toEqual(['upsert', 'upsert', 'delete']);

    const activities = await repos.activity.listRecent(10);
    expect(activities.some((a) => a.event_type === 'automation.created')).toBe(true);
    expect(activities.some((a) => a.event_type === 'automation.deleted')).toBe(true);
  });

  it('tracks device-local automation runs across awaiting_approval, succeeded, rejected, and undone without emitting to change_journal', async () => {
    const rule = await repos.automations.create({
      name: 'Gated Cleanup',
      trigger_type: 'item.created',
      trigger_json: JSON.stringify({ type: 'item.created' }),
      conditions_json: JSON.stringify({ match: 'all', rules: [] }),
      actions_json: JSON.stringify([{ type: 'soft_delete_item', reason: 'stale' }]),
      requires_approval: true,
    });

    const journalCountBefore = (await repos.journal.getChangesSince(null)).length;

    const run1 = await repos.automationRuns.createRun({
      automation_id: rule.id,
      automation_name: rule.name,
      trigger_event_type: 'item.created',
      status: 'awaiting_approval',
      input_json: JSON.stringify({ itemId: 'item-1' }),
      pending_step_index: 0,
      pending_actions_json: rule.actions_json,
    });

    expect((await repos.automationRuns.listPendingApprovals()).map((r) => r.id)).toEqual([run1.id]);

    const updated = await repos.automationRuns.updateRun(run1.id, {
      status: 'undone',
      undo_payload_json: JSON.stringify([{ actionType: 'add_tag', payload: { itemId: 'item-1', tagName: 'study' } }]),
      duration_ms: 19,
      finished_at: new Date().toISOString(),
    });
    expect(updated.status).toBe('undone');
    expect(updated.duration_ms).toBe(19);
    expect(await repos.automationRuns.listPendingApprovals()).toHaveLength(0);

    const run2 = await repos.automationRuns.createRun({
      automation_id: rule.id,
      automation_name: rule.name,
      trigger_event_type: 'manual.command',
      status: 'rejected',
      finished_at: new Date().toISOString(),
    });
    expect(run2.status).toBe('rejected');

    const recent = await repos.automationRuns.listRecent(10);
    expect(recent).toHaveLength(2);
    expect(await repos.automationRuns.listByAutomationId(rule.id, 10)).toHaveLength(2);

    const journalCountAfter = (await repos.journal.getChangesSince(null)).length;
    expect(journalCountAfter).toBe(journalCountBefore);
  });
});
