import { describe, expect, it } from 'vitest';
import {
  ALL_MIGRATIONS,
  createNexusRepositories,
  runMigrations,
} from '../src/index';
import { NodeSqliteDriver } from './nodeSqliteDriver';

describe('Schema v4 — DeviceRepository, SyncRunRepository & Peer-Excluded Journal', () => {
  it('migrates cleanly from v3 to v4 and supports peer lifecycle + sync runs', async () => {
    const driver = new NodeSqliteDriver(':memory:');
    // Run v1..v3 first
    const v3 = await runMigrations(driver, ALL_MIGRATIONS.slice(0, 3));
    expect(v3.currentVersion).toBe(3);

    // Upgrade v3 -> v4
    const v4 = await runMigrations(driver);
    expect(v4.currentVersion).toBeGreaterThanOrEqual(4);
    expect(v4.appliedVersions).toContain(4);

    const repos = createNexusRepositories(driver, { deviceId: 'android-dev-1' });
    const peer = await repos.devices.upsertPeer({
      id: 'windows-dev-1',
      name: 'Samarth Windows Laptop',
      platform: 'windows',
      ed25519_pub_b64: 'edPub123==',
      x25519_pub_b64: 'xPub456==',
      last_seen_ip: '192.168.1.42',
      last_seen_port: 48192,
      is_primary: false,
    });
    expect(peer.trusted).toBe(true);
    expect(peer.last_seen_ip).toBe('192.168.1.42');

    const active = await repos.devices.listActivePeers();
    expect(active).toHaveLength(1);

    const updated = await repos.devices.updateSyncCursors('windows-dev-1', {
      last_sent_hlc: '2026-12-13T07:00:00.000Z-0001-android-dev-1',
      last_received_hlc: '2026-12-13T07:00:01.000Z-0000-windows-dev-1',
    });
    expect(updated?.last_sent_hlc).toBe('2026-12-13T07:00:00.000Z-0001-android-dev-1');

    const run = await repos.syncRuns.recordStart({ peer_device_id: 'windows-dev-1' });
    expect(run.status).toBe('running');
    const finished = await repos.syncRuns.recordFinish(run.id, {
      status: 'success',
      pushed_count: 3,
      pulled_count: 2,
      conflicts_count: 1,
      attachments_transferred: 1,
    });
    expect(finished?.status).toBe('success');
    expect(finished?.conflicts_count).toBe(1);

    const recentRuns = await repos.syncRuns.listRecent(10);
    expect(recentRuns).toHaveLength(1);

    // Revoke peer
    const revoked = await repos.devices.revokePeer('windows-dev-1');
    expect(revoked?.trusted).toBe(false);
    expect(revoked?.revoked_at).not.toBeNull();
    expect(await repos.devices.listActivePeers()).toHaveLength(0);
  });

  it('excludes peer-authored journal entries in getChangesSince to prevent echo loops', async () => {
    const driver = new NodeSqliteDriver(':memory:');
    await runMigrations(driver);
    const repos = createNexusRepositories(driver, { deviceId: 'android-dev-1' });

    const localEntry = await repos.journal.append({
      entity_table: 'items',
      entity_id: 'item-local',
      op: 'upsert',
      payload: { id: 'item-local' },
    });
    const remoteEntry = await repos.journal.append({
      entity_table: 'items',
      entity_id: 'item-remote',
      op: 'upsert',
      payload: { id: 'item-remote' },
      device_id: 'windows-dev-1',
    });

    const forWindows = await repos.journal.getChangesSince(null, 'windows-dev-1');
    expect(forWindows.map((e) => e.entity_id)).toEqual(['item-local']);
    expect(await repos.journal.countChangesSince(null, 'windows-dev-1')).toBe(1);

    const allSinceLocal = await repos.journal.getChangesSince(localEntry.hlc);
    expect(allSinceLocal.map((e) => e.entity_id)).toEqual([remoteEntry.entity_id]);

    const origins = await repos.journal.getLatestOriginForEntities('items', [
      'item-local',
      'item-remote',
    ]);
    expect(origins['item-local']).toBe('android-dev-1');
    expect(origins['item-remote']).toBe('windows-dev-1');
  });
});
