import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { z } from 'zod';

function utf8Encode(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const offset = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
    }
  }
  return out;
}

const encoder = { encode: utf8Encode };
const decoder = { decode: utf8Decode };

export const SYNC_PROTOCOL_VERSION = 'nexus-lan-v1' as const;
export const SYNC_HKDF_SALT = encoder.encode('nexus-lan-sync-salt-v1');
export const SYNC_HKDF_INFO = encoder.encode('nexus-lan-sync-aead-v1');
export const MAX_TIMESTAMP_SKEW_MS = 5 * 60 * 1000; // ±5 minutes anti-replay window

export type RandomBytesFn = (length: number) => Uint8Array;

export interface DeviceSyncKeypair {
  ed25519PrivB64: string;
  ed25519PubB64: string;
  x25519PrivB64: string;
  x25519PubB64: string;
}

export const EncryptedSyncEnvelopeSchema = z.object({
  v: z.literal(1),
  senderDeviceId: z.string().min(1),
  timestampMs: z.number().int().nonnegative(),
  nonceB64: z.string().min(1),
  ciphertextB64: z.string().min(1),
  signatureB64: z.string().min(1),
});

export type EncryptedSyncEnvelope = z.infer<typeof EncryptedSyncEnvelopeSchema>;

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Pure-JS standard Base64 encoder (Hermes + WebView2 + Node safe, no Buffer dependency). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triplet >> 18) & 63];
    out += B64_CHARS[(triplet >> 12) & 63];
    out += i + 1 < bytes.length ? B64_CHARS[(triplet >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[triplet & 63] : '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, '');
  if (clean.length % 4 !== 0) {
    throw new Error('Invalid Base64 length');
  }
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const outLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i]!);
    const c1 = B64_CHARS.indexOf(clean[i + 1]!);
    const c2 = clean[i + 2] === '=' ? 0 : B64_CHARS.indexOf(clean[i + 2]!);
    const c3 = clean[i + 3] === '=' ? 0 : B64_CHARS.indexOf(clean[i + 3]!);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error('Invalid Base64 character');
    }
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < outLen) out[outIdx++] = (triplet >> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triplet >> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triplet & 0xff;
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(b64url: string): Uint8Array {
  const std = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = std.length % 4 === 0 ? '' : '='.repeat(4 - (std.length % 4));
  return base64ToBytes(std + pad);
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export function sha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export function keyFingerprint(ed25519PubB64: string): string {
  const hash = sha256Hex(base64ToBytes(ed25519PubB64));
  return hash.slice(0, 16).toUpperCase().match(/.{1,4}/g)?.join('-') ?? hash.slice(0, 16);
}

/**
 * Generates fresh Ed25519 + X25519 keypairs using an explicit CSPRNG.
 * CRITICAL: Never call without passing `expo-crypto.getRandomBytes` on Android Hermes.
 */
export function generateDeviceSyncKeypair(randomBytes: RandomBytesFn): DeviceSyncKeypair {
  const edPriv = randomBytes(32);
  const xPriv = randomBytes(32);
  if (edPriv.length !== 32 || xPriv.length !== 32) {
    throw new Error('CSPRNG must return exact requested byte length');
  }
  const edPub = ed25519.getPublicKey(edPriv);
  const xPub = x25519.getPublicKey(xPriv);
  return {
    ed25519PrivB64: bytesToBase64(edPriv),
    ed25519PubB64: bytesToBase64(edPub),
    x25519PrivB64: bytesToBase64(xPriv),
    x25519PubB64: bytesToBase64(xPub),
  };
}

/** Derives the 32-byte ChaCha20-Poly1305 AEAD key via X25519 ECDH + HKDF-SHA256. */
export function deriveSyncAeadKey(myX25519Priv: Uint8Array, peerX25519Pub: Uint8Array): Uint8Array {
  const sharedSecret = x25519.getSharedSecret(myX25519Priv, peerX25519Pub);
  return hkdf(sha256, sharedSecret, SYNC_HKDF_SALT, SYNC_HKDF_INFO, 32);
}

function uint64Be(value: number): Uint8Array {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  const big = BigInt(value);
  view.setBigUint64(0, big, false);
  return buf;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Canonical signing digest matched byte-for-byte in Rust `sync_crypto.rs`:
 * SHA256(utf8(senderDeviceId) || uint64BE(timestampMs) || nonce(12) || ciphertext)
 */
export function computeEnvelopeSignatureDigest(
  senderDeviceId: string,
  timestampMs: number,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
): Uint8Array {
  const idBytes = encoder.encode(senderDeviceId);
  const tsBytes = uint64Be(timestampMs);
  return sha256(concatBytes(idBytes, tsBytes, nonce, ciphertext));
}

export function signPairingProof(
  deviceId: string,
  token: string,
  x25519PubB64: string,
  ed25519PrivB64: string,
): string {
  const msg = sha256(encoder.encode(`nexus-pair-v1:${deviceId}:${token}:${x25519PubB64}`));
  const sig = ed25519.sign(msg, base64ToBytes(ed25519PrivB64));
  return bytesToBase64(sig);
}

export function verifyPairingProof(
  deviceId: string,
  token: string,
  x25519PubB64: string,
  ed25519PubB64: string,
  signatureB64: string,
): boolean {
  try {
    const msg = sha256(encoder.encode(`nexus-pair-v1:${deviceId}:${token}:${x25519PubB64}`));
    return ed25519.verify(base64ToBytes(signatureB64), msg, base64ToBytes(ed25519PubB64));
  } catch {
    return false;
  }
}

export interface EncryptEnvelopeParams {
  senderDeviceId: string;
  myEd25519PrivB64: string;
  myX25519PrivB64: string;
  peerX25519PubB64: string;
  plaintext: Uint8Array | string;
  randomBytes: RandomBytesFn;
  timestampMs?: number;
}

export function encryptSyncEnvelope(params: EncryptEnvelopeParams): EncryptedSyncEnvelope {
  const timestampMs = params.timestampMs ?? Date.now();
  const nonce = params.randomBytes(12);
  if (nonce.length !== 12) {
    throw new Error('ChaCha20-Poly1305 requires a 12-byte nonce');
  }
  const key = deriveSyncAeadKey(
    base64ToBytes(params.myX25519PrivB64),
    base64ToBytes(params.peerX25519PubB64),
  );
  const aad = encoder.encode(`${params.senderDeviceId}:${timestampMs}`);
  const plainBytes =
    typeof params.plaintext === 'string' ? encoder.encode(params.plaintext) : params.plaintext;

  const ciphertext = chacha20poly1305(key, nonce, aad).encrypt(plainBytes);
  const digest = computeEnvelopeSignatureDigest(
    params.senderDeviceId,
    timestampMs,
    nonce,
    ciphertext,
  );
  const signature = ed25519.sign(digest, base64ToBytes(params.myEd25519PrivB64));

  return {
    v: 1,
    senderDeviceId: params.senderDeviceId,
    timestampMs,
    nonceB64: bytesToBase64(nonce),
    ciphertextB64: bytesToBase64(ciphertext),
    signatureB64: bytesToBase64(signature),
  };
}

export interface DecryptEnvelopeParams {
  envelope: unknown;
  myX25519PrivB64: string;
  peerEd25519PubB64: string;
  peerX25519PubB64: string;
  nowMs?: number;
  maxSkewMs?: number;
}

export function decryptAndVerifySyncEnvelope(params: DecryptEnvelopeParams): {
  senderDeviceId: string;
  timestampMs: number;
  plaintext: Uint8Array;
  plaintextText: string;
} {
  const parsed = EncryptedSyncEnvelopeSchema.parse(params.envelope);
  const nowMs = params.nowMs ?? Date.now();
  const maxSkew = params.maxSkewMs ?? MAX_TIMESTAMP_SKEW_MS;

  if (Math.abs(nowMs - parsed.timestampMs) > maxSkew) {
    throw new Error(
      `Clock skew exceeded (${Math.round(Math.abs(nowMs - parsed.timestampMs) / 1000)}s > ${Math.round(maxSkew / 1000)}s). Check device clocks.`,
    );
  }

  const nonce = base64ToBytes(parsed.nonceB64);
  if (nonce.length !== 12) {
    throw new Error('Invalid nonce length');
  }
  const ciphertext = base64ToBytes(parsed.ciphertextB64);
  const signature = base64ToBytes(parsed.signatureB64);

  const digest = computeEnvelopeSignatureDigest(
    parsed.senderDeviceId,
    parsed.timestampMs,
    nonce,
    ciphertext,
  );
  const validSig = ed25519.verify(signature, digest, base64ToBytes(params.peerEd25519PubB64));
  if (!validSig) {
    throw new Error('Invalid Ed25519 envelope signature');
  }

  const key = deriveSyncAeadKey(
    base64ToBytes(params.myX25519PrivB64),
    base64ToBytes(params.peerX25519PubB64),
  );
  const aad = encoder.encode(`${parsed.senderDeviceId}:${parsed.timestampMs}`);
  const plaintext = chacha20poly1305(key, nonce, aad).decrypt(ciphertext);

  return {
    senderDeviceId: parsed.senderDeviceId,
    timestampMs: parsed.timestampMs,
    plaintext,
    plaintextText: decoder.decode(plaintext),
  };
}
