import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createNexusRepositories,
  runMigrations,
  type NexusRepositories,
} from '../src/index';
import { NodeSqliteDriver } from './nodeSqliteDriver';

describe('WatchedFolderRepository & SAF Attachment Helpers', () => {
  let driver: NodeSqliteDriver;
  let repos: NexusRepositories;

  beforeEach(async () => {
    driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    repos = createNexusRepositories(driver, { deviceId: 'saf-test-dev' });
  });

  afterEach(() => {
    driver.close();
  });

  it('performs WatchedFolder CRUD, scan stats updates, and auto-context assignment', async () => {
    const ctx = await repos.contexts.create({ name: 'Study PDFs', slug: 'study-pdfs' });
    const folder = await repos.watchedFolders.create({
      tree_uri: 'content://com.android.externalstorage.documents/tree/primary%3ADocuments',
      display_name: 'Documents',
      auto_context_id: ctx.id,
    });

    expect(folder.enabled).toBe(true);
    expect(folder.auto_context_id).toBe(ctx.id);
    expect(folder.file_count).toBe(0);

    // Idempotent duplicate tree_uri create returns existing row
    const same = await repos.watchedFolders.create({
      tree_uri: folder.tree_uri,
      display_name: 'Documents',
    });
    expect(same.id).toBe(folder.id);

    const scanned = await repos.watchedFolders.updateScanStats(folder.id, {
      file_count: 14,
      last_error: null,
    });
    expect(scanned.file_count).toBe(14);
    expect(scanned.last_scanned_at).not.toBeNull();

    const disabled = await repos.watchedFolders.setEnabled(folder.id, false);
    expect(disabled.enabled).toBe(false);
    expect(await repos.watchedFolders.list(true)).toHaveLength(0);
    expect(await repos.watchedFolders.list(false)).toHaveLength(1);

    const cleared = await repos.watchedFolders.setAutoContext(folder.id, null);
    expect(cleared.auto_context_id).toBeNull();

    expect(await repos.watchedFolders.remove(folder.id)).toBe(true);
    expect(await repos.watchedFolders.getById(folder.id)).toBeNull();
  });

  it('indexes SAF attachments by saf_uri and updates extracted_text + items_fts transactionally', async () => {
    const folder = await repos.watchedFolders.create({
      tree_uri: 'content://tree/downloads',
      display_name: 'Downloads',
    });

    const fileItem = await repos.items.create({
      type: 'file',
      title: 'Thermodynamics_Notes.pdf',
      source_uri: 'content://tree/downloads/doc/101',
      mime_type: 'application/pdf',
      content_hash: 'deadbeef1234',
      status: 'inbox',
    });

    await repos.items.upsertAttachment({
      item_id: fileItem.id,
      saf_uri: 'content://tree/downloads/doc/101',
      byte_size: 204800,
      sha256: 'deadbeef1234',
      ocr_status: 'done',
      saf_last_modified: 1797082200000,
      watched_folder_id: folder.id,
    });

    const found = await repos.items.findBySafUri('content://tree/downloads/doc/101');
    expect(found?.item.id).toBe(fileItem.id);
    expect(found?.attachment.watched_folder_id).toBe(folder.id);
    expect(found?.attachment.saf_last_modified).toBe(1797082200000);

    // Update extracted text and verify FTS5 indexes it immediately
    await repos.items.updateExtractedText(
      fileItem.id,
      'Entropy and Carnot cycle efficiency equations for adiabatic expansion.',
    );

    const hits = await repos.search.search('adiabatic carnot');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.item.id).toBe(fileItem.id);
  });
});
