import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  createNexusRepositories,
  runMigrations,
  type NexusSqlDriver,
  type SqlValue,
} from '@nexus/core-schema';
import { applyIncomingChanges, type LocalSyncDeviceInfo } from '../src/index';

class InMemoryNodeSqliteDriver implements NexusSqlDriver {
  private readonly db: DatabaseSync;
  private txDepth = 0;

  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async run(
    sql: string,
    params: SqlValue[] = [],
  ): Promise<{ changes: number; lastInsertRowid?: number }> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...(params as (string | number | null | Uint8Array)[]));
    return {
      changes: Number(res.changes ?? 0),
      lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : undefined,
    };
  }

  async getAll<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...(params as (string | number | null | Uint8Array)[])) as T[];
  }

  async getFirst<T = Record<string, unknown>>(
    sql: string,
    params: SqlValue[] = [],
  ): Promise<T | null> {
    const rows = await this.getAll<T>(sql, params);
    return rows[0] ?? null;
  }

  async withTransaction<T>(fn: (tx: NexusSqlDriver) => Promise<T>): Promise<T> {
    if (this.txDepth > 0) {
      return fn(this);
    }
    this.txDepth += 1;
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this);
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }
}

async function createDeviceDb(deviceId: string) {
  const driver = new InMemoryNodeSqliteDriver();
  await runMigrations(driver);
  const repos = createNexusRepositories(driver, { deviceId });
  return { driver, repos };
}

describe('Two-Database SQLite HLC Sync & Conflict Copy Engine', () => {
  it('syncs items bidirectionally without echo loops and propagates soft-deletes', async () => {
    const phoneInfo: LocalSyncDeviceInfo = {
      id: 'dev_android_a56',
      name: 'Galaxy A56 5G',
      platform: 'android',
    };
    const laptopInfo: LocalSyncDeviceInfo = {
      id: 'dev_win_laptop',
      name: 'Windows Companion',
      platform: 'windows',
    };

    const phone = await createDeviceDb(phoneInfo.id);
    const laptop = await createDeviceDb(laptopInfo.id);

    await phone.repos.devices.upsertPeer({
      id: laptopInfo.id,
      name: laptopInfo.name,
      platform: 'windows',
      ed25519_pub_b64: 'laptopEdPub',
      x25519_pub_b64: 'laptopXPub',
      is_primary: false,
    });
    const phonePeerOnLaptop = await laptop.repos.devices.upsertPeer({
      id: phoneInfo.id,
      name: phoneInfo.name,
      platform: 'android',
      ed25519_pub_b64: 'phoneEdPub',
      x25519_pub_b64: 'phoneXPub',
      is_primary: true,
    });

    // 1. Phone creates a note
    const note = await phone.repos.items.create({
      type: 'note',
      title: 'Physics Revision',
      body_md: 'Newton laws & gravitation',
      status: 'active',
    });

    // 2. Push Phone -> Laptop
    const phoneOutbound1 = await phone.repos.journal.getChangesSince(null, laptopInfo.id);
    expect(phoneOutbound1.length).toBeGreaterThan(0);

    const laptopApply1 = await applyIncomingChanges(
      laptop.driver,
      laptop.repos,
      laptopInfo,
      phonePeerOnLaptop,
      phoneOutbound1,
    );
    expect(laptopApply1.appliedCount).toBe(phoneOutbound1.length);
    expect(laptopApply1.conflictsCount).toBe(0);

    await laptop.repos.devices.updateSyncCursors(phoneInfo.id, {
      last_received_hlc: laptopApply1.highestRemoteHlc,
    });
    await phone.repos.devices.updateSyncCursors(laptopInfo.id, {
      last_sent_hlc: phoneOutbound1[phoneOutbound1.length - 1]!.hlc,
    });

    // Laptop sees the synced note and FTS5 finds it
    const syncedOnLaptop = await laptop.repos.items.getById(note.id);
    expect(syncedOnLaptop?.title).toBe('Physics Revision');
    expect(syncedOnLaptop?.body_md).toBe('Newton laws & gravitation');
    const ftsHits = await laptop.repos.search.search('gravitation');
    expect(ftsHits.some((h) => h.item.id === note.id)).toBe(true);

    // 3. Echo-loop check: Laptop's outbound changes for Phone should NOT re-send Phone's own entry
    const laptopOutbound1 = await laptop.repos.journal.getChangesSince(null, phoneInfo.id);
    expect(laptopOutbound1.length).toBe(0);

    // 4. Phone soft-deletes the note, syncs to Laptop
    await phone.repos.items.softDelete(note.id);
    const updatedLaptopPeer = (await phone.repos.devices.getById(laptopInfo.id))!;
    const phoneOutbound2 = await phone.repos.journal.getChangesSince(
      updatedLaptopPeer.last_sent_hlc,
      laptopInfo.id,
    );
    expect(phoneOutbound2.some((c) => c.op === 'delete' && c.entity_id === note.id)).toBe(true);

    const updatedPhonePeer = (await laptop.repos.devices.getById(phoneInfo.id))!;
    const laptopApply2 = await applyIncomingChanges(
      laptop.driver,
      laptop.repos,
      laptopInfo,
      updatedPhonePeer,
      phoneOutbound2,
    );
    expect(laptopApply2.appliedCount).toBeGreaterThan(0);

    const deletedOnLaptop = await laptop.repos.items.getById(note.id);
    expect(deletedOnLaptop).toBeNull();
  });

  it('enforces Android = Primary Source of Truth and creates a linked [Conflict Copy] on concurrent body_md edits', async () => {
    const phoneInfo: LocalSyncDeviceInfo = {
      id: 'dev_android_a56',
      name: 'Galaxy A56 5G',
      platform: 'android',
    };
    const laptopInfo: LocalSyncDeviceInfo = {
      id: 'dev_win_laptop',
      name: 'Windows Companion',
      platform: 'windows',
    };

    const phone = await createDeviceDb(phoneInfo.id);
    const laptop = await createDeviceDb(laptopInfo.id);

    await phone.repos.devices.upsertPeer({
      id: laptopInfo.id,
      name: laptopInfo.name,
      platform: 'windows',
      ed25519_pub_b64: 'laptopEdPub',
      x25519_pub_b64: 'laptopXPub',
      is_primary: false,
    });
    const phonePeerOnLaptop = await laptop.repos.devices.upsertPeer({
      id: phoneInfo.id,
      name: phoneInfo.name,
      platform: 'android',
      ed25519_pub_b64: 'phoneEdPub',
      x25519_pub_b64: 'phoneXPub',
      is_primary: true,
    });

    // Initial note synced cleanly to both devices
    const note = await phone.repos.items.create({
      type: 'note',
      title: 'Project Plan',
      body_md: 'Version 1',
      status: 'active',
    });

    const initialChanges = await phone.repos.journal.getChangesSince(null, laptopInfo.id);
    await applyIncomingChanges(
      laptop.driver,
      laptop.repos,
      laptopInfo,
      phonePeerOnLaptop,
      initialChanges,
    );
    const initialWatermark = initialChanges[initialChanges.length - 1]!.hlc;
    await phone.repos.devices.updateSyncCursors(laptopInfo.id, {
      last_sent_hlc: initialWatermark,
    });
    await laptop.repos.devices.updateSyncCursors(phoneInfo.id, {
      last_received_hlc: initialWatermark,
    });

    // Both devices edit body_md offline concurrently
    await phone.repos.items.update(note.id, { body_md: 'Android Primary Edit (Galaxy A56)' });
    await laptop.repos.items.update(note.id, { body_md: 'Windows Secondary Edit (Laptop)' });

    const phonePeerBefore = (await laptop.repos.devices.getById(phoneInfo.id))!;
    const laptopPeerBefore = (await phone.repos.devices.getById(laptopInfo.id))!;

    const phoneDelta = await phone.repos.journal.getChangesSince(
      laptopPeerBefore.last_sent_hlc,
      laptopInfo.id,
    );
    const laptopDelta = await laptop.repos.journal.getChangesSince(
      phonePeerBefore.last_sent_hlc,
      phoneInfo.id,
    );

    // Laptop applies Phone delta -> Laptop adopts Android text on original & saves Windows text as [Conflict Copy]
    const laptopConflictRes = await applyIncomingChanges(
      laptop.driver,
      laptop.repos,
      laptopInfo,
      phonePeerBefore,
      phoneDelta,
    );
    expect(laptopConflictRes.conflictsCount).toBe(1);
    const laptopOriginal = await laptop.repos.items.getById(note.id);
    expect(laptopOriginal?.body_md).toBe('Android Primary Edit (Galaxy A56)');
    const laptopConflictCopy = await laptop.repos.items.getById(
      laptopConflictRes.conflictItemIds[0]!,
    );
    expect(laptopConflictCopy?.title).toContain('[Conflict Copy]');
    expect(laptopConflictCopy?.body_md).toBe('Windows Secondary Edit (Laptop)');

    // Phone applies Laptop delta -> Phone KEEPS Android text on original & saves Windows text as [Conflict Copy]
    const phoneConflictRes = await applyIncomingChanges(
      phone.driver,
      phone.repos,
      phoneInfo,
      laptopPeerBefore,
      laptopDelta,
    );
    expect(phoneConflictRes.conflictsCount).toBe(1);
    const phoneOriginal = await phone.repos.items.getById(note.id);
    expect(phoneOriginal?.body_md).toBe('Android Primary Edit (Galaxy A56)');
    const phoneConflictCopy = await phone.repos.items.getById(
      phoneConflictRes.conflictItemIds[0]!,
    );
    expect(phoneConflictCopy?.title).toContain('[Conflict Copy]');
    expect(phoneConflictCopy?.body_md).toBe('Windows Secondary Edit (Laptop)');

    // Verify derived_from edge links Conflict Copy -> Original item
    const edges = await phone.driver.getAll<{
      from_id: string;
      to_id: string;
      relation_type: string;
    }>('SELECT from_id, to_id, relation_type FROM edges WHERE from_id = ?', [
      phoneConflictCopy!.id,
    ]);
    expect(
      edges.some(
        (e) =>
          e.from_id === phoneConflictCopy!.id &&
          e.to_id === note.id &&
          e.relation_type === 'derived_from',
      ),
    ).toBe(true);
  });
});
