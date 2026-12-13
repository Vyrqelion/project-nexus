import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { z } from 'zod';

const CHUNK_CHARS = 16_384; // 16 KB slice for Hermes-safe String.fromCharCode.apply

/**
 * Fast, chunked pure-JS UTF-8 encoder (Hermes + WebView2 + Node safe, zero O(n^2) string concat).
 */
function utf8Encode(str: string): Uint8Array {
  const len = str.length;
  // Worst-case 3 UTF-8 bytes per UTF-16 code unit
  const buf = new Uint8Array(len * 3);
  let pos = 0;
  for (let i = 0; i < len; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      buf[pos++] = code;
    } else if (code < 0x800) {
      buf[pos++] = 0xc0 | (code >> 6);
      buf[pos++] = 0x80 | (code & 0x3f);
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i += 1;
        buf[pos++] = 0xf0 | (code >> 18);
        buf[pos++] = 0x80 | ((code >> 12) & 0x3f);
        buf[pos++] = 0x80 | ((code >> 6) & 0x3f);
        buf[pos++] = 0x80 | (code & 0x3f);
      } else {
        buf[pos++] = 0xe0 | (code >> 12);
        buf[pos++] = 0x80 | ((code >> 6) & 0x3f);
        buf[pos++] = 0x80 | (code & 0x3f);
      }
    } else {
      buf[pos++] = 0xe0 | (code >> 12);
      buf[pos++] = 0x80 | ((code >> 6) & 0x3f);
      buf[pos++] = 0x80 | (code & 0x3f);
    }
  }
  return buf.subarray(0, pos);
}

/**
 * Fast, chunked pure-JS UTF-8 decoder operating in 16 KB code-unit slices to avoid Hermes GC stalls.
 */
function utf8Decode(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const codeUnits = new Uint16Array(CHUNK_CHARS);
  let cuLen = 0;
  let i = 0;
  const len = bytes.length;

  const flush = () => {
    if (cuLen === 0) return;
    const slice = cuLen === CHUNK_CHARS ? codeUnits : codeUnits.subarray(0, cuLen);
    chunks.push(String.fromCharCode(...slice));
    cuLen = 0;
  };

  while (i < len) {
    if (cuLen >= CHUNK_CHARS - 2) flush();
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      codeUnits[cuLen++] = b0;
    } else if ((b0 & 0xe0) === 0xc0 && i < len) {
      const b1 = bytes[i++]!;
      codeUnits[cuLen++] = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      codeUnits[cuLen++] = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < len) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const offset = cp - 0x10000;
      codeUnits[cuLen++] = 0xd800 + (offset >> 10);
      codeUnits[cuLen++] = 0xdc00 + (offset & 0x3ff);
    }
  }
  flush();
  return chunks.length === 1 ? chunks[0]! : chunks.join('');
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

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_ENCODE_TABLE = new Uint8Array(64);
const B64_DECODE_TABLE = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i += 1) {
  const code = B64_ALPHABET.charCodeAt(i);
  B64_ENCODE_TABLE[i] = code;
  B64_DECODE_TABLE[code] = i;
}

const HEX_ALPHABET = new Uint8Array(16);
for (let i = 0; i < 16; i += 1) {
  HEX_ALPHABET[i] = '0123456789abcdef'.charCodeAt(i);
}

/**
 * Chunked typed-array Base64 encoder (Hermes + WebView2 + Node safe, zero O(n^2) string concat).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';

  const chunks: string[] = [];
  // Process 12,288 input bytes -> 16,384 output ASCII bytes per slice
  const IN_CHUNK = 12_288;
  const outBuf = new Uint8Array((IN_CHUNK / 3) * 4);

  for (let start = 0; start < len; start += IN_CHUNK) {
    const end = Math.min(start + IN_CHUNK, len);
    let outIdx = 0;
    let i = start;
    const fullEnd = end - ((end - start) % 3);

    while (i < fullEnd) {
      const triplet = (bytes[i++]! << 16) | (bytes[i++]! << 8) | bytes[i++]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[(triplet >> 18) & 63]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[(triplet >> 12) & 63]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[(triplet >> 6) & 63]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[triplet & 63]!;
    }

    const rem = end - i;
    if (rem === 1) {
      const b0 = bytes[i]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[b0 >> 2]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[(b0 & 3) << 4]!;
      outBuf[outIdx++] = 61; // '='
      outBuf[outIdx++] = 61;
    } else if (rem === 2) {
      const b0 = bytes[i]!;
      const b1 = bytes[i + 1]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[b0 >> 2]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[((b0 & 3) << 4) | (b1 >> 4)]!;
      outBuf[outIdx++] = B64_ENCODE_TABLE[(b1 & 15) << 2]!;
      outBuf[outIdx++] = 61;
    }

    const slice = outIdx === outBuf.length ? outBuf : outBuf.subarray(0, outIdx);
    chunks.push(String.fromCharCode(...slice));
  }

  return chunks.length === 1 ? chunks[0]! : chunks.join('');
}

/**
 * Fast O(n) typed-array Base64 decoder using a 128-entry lookup table.
 */
export function base64ToBytes(b64: string): Uint8Array {
  const hasWhitespace = /[\r\n\s]/.test(b64);
  const clean = hasWhitespace ? b64.replace(/[\r\n\s]/g, '') : b64;
  const len = clean.length;
  if (len === 0) return new Uint8Array(0);
  if (len % 4 !== 0) {
    throw new Error('Invalid Base64 length');
  }
  const padding =
    clean.charCodeAt(len - 1) === 61 ? (clean.charCodeAt(len - 2) === 61 ? 2 : 1) : 0;
  const outLen = (len >> 2) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < len; i += 4) {
    const ch0 = clean.charCodeAt(i);
    const ch1 = clean.charCodeAt(i + 1);
    const ch2 = clean.charCodeAt(i + 2);
    const ch3 = clean.charCodeAt(i + 3);

    const c0 = ch0 < 128 ? B64_DECODE_TABLE[ch0]! : -1;
    const c1 = ch1 < 128 ? B64_DECODE_TABLE[ch1]! : -1;
    const c2 = ch2 === 61 ? 0 : ch2 < 128 ? B64_DECODE_TABLE[ch2]! : -1;
    const c3 = ch3 === 61 ? 0 : ch3 < 128 ? B64_DECODE_TABLE[ch3]! : -1;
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

/**
 * Chunked typed-array hex encoder (zero O(n^2) string concatenation).
 */
export function bytesToHex(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const chunks: string[] = [];
  const IN_CHUNK = 8_192;
  const outBuf = new Uint8Array(IN_CHUNK * 2);

  for (let start = 0; start < len; start += IN_CHUNK) {
    const end = Math.min(start + IN_CHUNK, len);
    let outIdx = 0;
    for (let i = start; i < end; i += 1) {
      const b = bytes[i]!;
      outBuf[outIdx++] = HEX_ALPHABET[b >> 4]!;
      outBuf[outIdx++] = HEX_ALPHABET[b & 0x0f]!;
    }
    const slice = outIdx === outBuf.length ? outBuf : outBuf.subarray(0, outIdx);
    chunks.push(String.fromCharCode(...slice));
  }
  return chunks.length === 1 ? chunks[0]! : chunks.join('');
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
