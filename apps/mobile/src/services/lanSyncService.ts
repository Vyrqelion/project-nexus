import {
  applyIncomingChanges,
  decryptAndVerifySyncEnvelope,
  encryptSyncEnvelope,
  signPairingProof,
  verifyPairingProof,
  type IncomingSyncChange,
} from '@nexus/core-engine';
import type { SyncPeerDevice } from '@nexus/core-schema';
import type { NexusEngine } from '../db/nexusClient';
import { getOrCreateMobileSyncKeypair, mobileRandomBytes } from './syncKeyService';

const MOBILE_DEVICE_NAME = 'Galaxy A56 5G';
const REQUEST_TIMEOUT_MS = 12_000;

export interface PairDesktopInput {
  ip: string;
  port: number;
  token: string;
  expectedEd25519PubB64?: string;
  expectedX25519PubB64?: string;
}

export interface PeerSyncSummary {
  peerId: string;
  peerName: string;
  pushedCount: number;
  pulledCount: number;
  conflictsCount: number;
  attachmentsTransferred: number;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(
        `Timed out reaching ${url}. Ensure both devices are on the same Wi-Fi and Windows Firewall allows port 48192.`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Performs mutual Ed25519-authenticated pairing with the Windows Companion LAN server.
 */
export async function pairWithDesktop(
  input: PairDesktopInput,
  engine: NexusEngine,
): Promise<SyncPeerDevice> {
  const ip = input.ip.trim();
  const token = input.token.trim();
  if (!ip) throw new Error('Desktop LAN IP is required');
  if (!/^\d{6}$/.test(token)) throw new Error('Pairing PIN must be 6 digits');

  const keypair = await getOrCreateMobileSyncKeypair();
  const proofB64 = signPairingProof(
    engine.deviceId,
    token,
    keypair.x25519PubB64,
    keypair.ed25519PrivB64,
  );

  const url = `http://${ip}:${input.port}/sync/v1/pair`;
  const resp = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token,
      deviceId: engine.deviceId,
      name: MOBILE_DEVICE_NAME,
      platform: 'android',
      ed25519PubB64: keypair.ed25519PubB64,
      x25519PubB64: keypair.x25519PubB64,
      proofB64,
      isPrimary: true,
    }),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    deviceId?: string;
    name?: string;
    ed25519PubB64?: string;
    x25519PubB64?: string;
    proofB64?: string;
  };

  if (!resp.ok || !data.ok || !data.deviceId || !data.ed25519PubB64 || !data.x25519PubB64 || !data.proofB64) {
    throw new Error(data.error || `Pairing failed (HTTP ${resp.status})`);
  }

  // If paired via QR code, verify the server's public keys match the QR code byte-for-byte
  if (input.expectedEd25519PubB64 && data.ed25519PubB64 !== input.expectedEd25519PubB64) {
    throw new Error('Desktop Ed25519 public key did not match QR code. Aborting pairing.');
  }
  if (input.expectedX25519PubB64 && data.x25519PubB64 !== input.expectedX25519PubB64) {
    throw new Error('Desktop X25519 public key did not match QR code. Aborting pairing.');
  }

  const verified = verifyPairingProof(
    data.deviceId,
    token,
    data.x25519PubB64,
    data.ed25519PubB64,
    data.proofB64,
  );
  if (!verified) {
    throw new Error('Desktop returned an invalid Ed25519 pairing signature.');
  }

  const peer = await engine.repos.devices.upsertPeer({
    id: data.deviceId,
    name: data.name || 'NEXUS Windows',
    platform: 'windows',
    ed25519_pub_b64: data.ed25519PubB64,
    x25519_pub_b64: data.x25519PubB64,
    last_seen_ip: ip,
    last_seen_port: input.port,
    is_primary: false,
  });

  await engine.repos.activity.record({
    event_type: 'sync.paired',
    summary: `Paired with ${peer.name} (${ip}:${input.port})`,
    metadata: { peerDeviceId: peer.id, ip, port: input.port },
  });

  return peer;
}

/**
 * Runs an encrypted bidirectional HLC delta exchange with a single paired Windows peer.
 */
export async function syncWithPeer(
  peer: SyncPeerDevice,
  engine: NexusEngine,
): Promise<PeerSyncSummary> {
  if (!peer.last_seen_ip || !peer.last_seen_port) {
    throw new Error(`Missing LAN IP/Port for ${peer.name}. Re-pair to update address.`);
  }
  if (!peer.ed25519_pub_b64 || !peer.x25519_pub_b64) {
    throw new Error(`Missing encryption keys for ${peer.name}. Re-pair device.`);
  }

  const runEntry = await engine.repos.syncRuns.recordStart({ peer_device_id: peer.id, direction: 'bidirectional' });
  const keypair = await getOrCreateMobileSyncKeypair();

  try {
    const outbound = await engine.repos.journal.getChangesSince(
      peer.last_sent_hlc,
      peer.id,
      500,
    );

    const requestBody = JSON.stringify({
      peerLastReceivedHlc: peer.last_received_hlc,
      changes: outbound.map((c) => ({
        hlc: c.hlc,
        device_id: c.device_id,
        entity_table: c.entity_table,
        entity_id: c.entity_id,
        op: c.op,
        payload_json: c.payload_json,
        created_at: c.created_at,
      })),
    });

    const envelope = encryptSyncEnvelope({
      senderDeviceId: engine.deviceId,
      myEd25519PrivB64: keypair.ed25519PrivB64,
      myX25519PrivB64: keypair.x25519PrivB64,
      peerX25519PubB64: peer.x25519_pub_b64,
      plaintext: requestBody,
      randomBytes: mobileRandomBytes,
    });

    const url = `http://${peer.last_seen_ip}:${peer.last_seen_port}/sync/v1/exchange`;
    const resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
    });

    if (!resp.ok) {
      const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `Sync failed (HTTP ${resp.status})`);
    }

    const respEnvelope = (await resp.json()) as unknown;
    const decrypted = decryptAndVerifySyncEnvelope({
      envelope: respEnvelope,
      myX25519PrivB64: keypair.x25519PrivB64,
      peerEd25519PubB64: peer.ed25519_pub_b64,
      peerX25519PubB64: peer.x25519_pub_b64,
    });

    const respPayload = JSON.parse(decrypted.plaintextText) as {
      changes?: IncomingSyncChange[];
    };
    const incomingChanges = respPayload.changes ?? [];

    const mergeRes = await applyIncomingChanges(
      engine.driver,
      engine.repos,
      { id: engine.deviceId, name: MOBILE_DEVICE_NAME, platform: 'android' },
      peer,
      incomingChanges,
    );

    const newSentHlc =
      outbound.length > 0 ? outbound[outbound.length - 1]!.hlc : peer.last_sent_hlc;
    const newReceivedHlc = mergeRes.highestRemoteHlc ?? peer.last_received_hlc;

    await engine.repos.devices.updateSyncCursors(peer.id, {
      last_sent_hlc: newSentHlc,
      last_received_hlc: newReceivedHlc,
      last_sync_at: new Date().toISOString(),
    });

    await engine.repos.syncRuns.recordFinish(runEntry.id, {
      pushed_count: outbound.length,
      pulled_count: mergeRes.appliedCount,
      conflicts_count: mergeRes.conflictsCount,
      attachments_transferred: 0,
      status: 'success',
    });

    return {
      peerId: peer.id,
      peerName: peer.name,
      pushedCount: outbound.length,
      pulledCount: mergeRes.appliedCount,
      conflictsCount: mergeRes.conflictsCount,
      attachmentsTransferred: 0,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await engine.repos.syncRuns.recordFinish(runEntry.id, {
      pushed_count: 0,
      pulled_count: 0,
      conflicts_count: 0,
      attachments_transferred: 0,
      status: 'error',
      error_text: message,
    });
    throw err;
  }
}

export async function syncAllPairedPeers(engine: NexusEngine): Promise<PeerSyncSummary[]> {
  const peers = await engine.repos.devices.listActivePeers();
  const results: PeerSyncSummary[] = [];
  for (const peer of peers) {
    results.push(await syncWithPeer(peer, engine));
  }
  return results;
}

export async function getOfflinePendingCount(engine: NexusEngine): Promise<number> {
  const peers = await engine.repos.devices.listActivePeers();
  if (peers.length === 0) return 0;
  let total = 0;
  for (const peer of peers) {
    total += await engine.repos.journal.countChangesSince(peer.last_sent_hlc, peer.id);
  }
  return total;
}
