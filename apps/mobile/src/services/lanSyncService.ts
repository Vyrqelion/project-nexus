import { emitMobileAutomationEvent } from './automationRuntime';
import {
  applyIncomingChanges,
  bytesToBase64,
  decryptAndVerifySyncEnvelope,
  encryptSyncEnvelope,
  sha256Hex,
  signPairingProof,
  verifyPairingProof,
  type IncomingSyncChange,
} from '@nexus/core-engine';
import type { SyncPeerDevice } from '@nexus/core-schema';
import * as FileSystem from 'expo-file-system/legacy';
import type { NexusEngine } from '../db/nexusClient';
import { getOrCreateMobileSyncKeypair, mobileRandomBytes } from './syncKeyService';

const MOBILE_DEVICE_NAME = 'Galaxy A56 5G';
const REQUEST_TIMEOUT_MS = 12_000;

/** Auto-sync attachment binaries up to 2 MB; larger files download on-demand from Item Detail. */
export const AUTO_SYNC_ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;

export interface SyncPerformanceTelemetry {
  peerName: string;
  encryptMs: number;
  networkMs: number;
  decryptMs: number;
  dbMergeMs: number;
  attachmentMs: number;
  payloadBytes: number;
  completedAt: string;
}

let lastSyncTelemetry: SyncPerformanceTelemetry | null = null;

export function getLastSyncTelemetry(): SyncPerformanceTelemetry | null {
  return lastSyncTelemetry;
}

/** Yields control back to the React Native UI / gesture thread between heavy sync phases. */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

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
  telemetry: SyncPerformanceTelemetry;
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

  if (
    !resp.ok ||
    !data.ok ||
    !data.deviceId ||
    !data.ed25519PubB64 ||
    !data.x25519PubB64 ||
    !data.proofB64
  ) {
    throw new Error(data.error || `Pairing failed (HTTP ${resp.status})`);
  }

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
 * Downloads a single encrypted attachment binary on-demand from a paired desktop peer,
 * verifies its SHA-256 hash, persists it locally, and updates `item_attachments.local_path`.
 */
export async function downloadAttachmentFromPeer(
  attachmentId: string,
  sha256Digest: string,
  engine: NexusEngine,
  peerOverride?: SyncPeerDevice,
): Promise<string> {
  const peers = peerOverride ? [peerOverride] : await engine.repos.devices.listActivePeers();
  const peer = peers.find(
    (p) => p.last_seen_ip && p.last_seen_port && p.ed25519_pub_b64 && p.x25519_pub_b64,
  );
  if (!peer || !peer.last_seen_ip || !peer.last_seen_port || !peer.ed25519_pub_b64 || !peer.x25519_pub_b64) {
    throw new Error('No reachable paired desktop device available to download this file.');
  }

  const keypair = await getOrCreateMobileSyncKeypair();
  const url = `http://${peer.last_seen_ip}:${peer.last_seen_port}/sync/v1/attachments/${sha256Digest}`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: { 'x-nexus-device-id': engine.deviceId },
    },
    30_000,
  );

  if (!resp.ok) {
    const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(errJson.error || `Attachment download failed (HTTP ${resp.status})`);
  }

  const respEnvelope = (await resp.json()) as unknown;
  await yieldToUi();

  const decrypted = decryptAndVerifySyncEnvelope({
    envelope: respEnvelope,
    myX25519PrivB64: keypair.x25519PrivB64,
    peerEd25519PubB64: peer.ed25519_pub_b64,
    peerX25519PubB64: peer.x25519_pub_b64,
  });

  const actualHash = sha256Hex(decrypted.plaintext);
  if (actualHash.toLowerCase() !== sha256Digest.toLowerCase()) {
    throw new Error('Downloaded attachment failed SHA-256 integrity check.');
  }

  await yieldToUi();

  const baseDir = `${FileSystem.documentDirectory ?? ''}nexus_attachments/`;
  await FileSystem.makeDirectoryAsync(baseDir, { intermediates: true });
  const destPath = `${baseDir}${actualHash.toLowerCase()}`;
  await FileSystem.writeAsStringAsync(destPath, bytesToBase64(decrypted.plaintext), {
    encoding: FileSystem.EncodingType.Base64,
  });

  await engine.driver.run(
    'UPDATE item_attachments SET local_path = ?, synced_mask = synced_mask | 1 WHERE id = ?',
    [destPath, attachmentId],
  );

  return destPath;
}

/**
 * Runs an encrypted bidirectional HLC delta exchange with a single paired Windows peer,
 * yielding between phases to keep the Android UI responsive and recording timing telemetry.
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

  const runEntry = await engine.repos.syncRuns.recordStart({
    peer_device_id: peer.id,
    direction: 'bidirectional',
  });
  const keypair = await getOrCreateMobileSyncKeypair();

  try {
    // Phase 1: Collect outbound journal
    const outbound = await engine.repos.journal.getChangesSince(
      peer.last_sent_hlc,
      peer.id,
      500,
    );
    await yieldToUi();

    // Phase 2: Serialize & Encrypt
    const tEncrypt0 = Date.now();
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
    const encryptMs = Date.now() - tEncrypt0;
    const outboundJson = JSON.stringify(envelope);
    await yieldToUi();

    // Phase 3: Network Exchange
    const tNet0 = Date.now();
    const url = `http://${peer.last_seen_ip}:${peer.last_seen_port}/sync/v1/exchange`;
    const resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: outboundJson,
    });

    if (!resp.ok) {
      const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `Sync failed (HTTP ${resp.status})`);
    }

    const respText = await resp.text();
    const networkMs = Date.now() - tNet0;
    const payloadBytes = outboundJson.length + respText.length;
    await yieldToUi();

    // Phase 4: Decrypt & Verify
    const tDecrypt0 = Date.now();
    const respEnvelope = JSON.parse(respText) as unknown;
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
    const decryptMs = Date.now() - tDecrypt0;
    await yieldToUi();

    // Phase 5: SQLite Transactional Merge
    const tDb0 = Date.now();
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
    const dbMergeMs = Date.now() - tDb0;
    await yieldToUi();

    // Phase 6: Smart Auto-Sync Small Attachments (<= 2 MB); larger stay on-demand
    const tAtt0 = Date.now();
    let attachmentsTransferred = 0;
    const pendingSmall = await engine.driver.getAll<{
      id: string;
      sha256: string;
      byte_size: number;
    }>(
      `SELECT id, sha256, byte_size
       FROM item_attachments
       WHERE sha256 IS NOT NULL
         AND (local_path IS NULL OR local_path = '')
         AND byte_size > 0
         AND byte_size <= ?
       LIMIT 5`,
      [AUTO_SYNC_ATTACHMENT_MAX_BYTES],
    );
    for (const att of pendingSmall) {
      try {
        await downloadAttachmentFromPeer(att.id, att.sha256, engine, peer);
        attachmentsTransferred += 1;
        await yieldToUi();
      } catch {
        // Non-fatal: file can still be downloaded on-demand from Item Detail
      }
    }
    const attachmentMs = Date.now() - tAtt0;

    const telemetry: SyncPerformanceTelemetry = {
      peerName: peer.name,
      encryptMs,
      networkMs,
      decryptMs,
      dbMergeMs,
      attachmentMs,
      payloadBytes,
      completedAt: new Date().toISOString(),
    };
    lastSyncTelemetry = telemetry;

    await engine.repos.syncRuns.recordFinish(runEntry.id, {
      pushed_count: outbound.length,
      pulled_count: mergeRes.appliedCount,
      conflicts_count: mergeRes.conflictsCount,
      attachments_transferred: attachmentsTransferred,
      status: 'success',
    });

    emitMobileAutomationEvent({
      type: 'sync.completed',
      pulledCount: mergeRes.appliedCount,
      meta: { origin: 'system', depth: 0 },
    });

    return {
      peerId: peer.id,
      peerName: peer.name,
      pushedCount: outbound.length,
      pulledCount: mergeRes.appliedCount,
      conflictsCount: mergeRes.conflictsCount,
      attachmentsTransferred,
      telemetry,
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
