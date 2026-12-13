import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import {
  base64ToBytes,
  bytesToBase64,
  sha256Hex,
  bytesToHex,
  decryptAndVerifySyncEnvelope,
  deriveSyncAeadKey,
  encodePairingUri,
  encryptSyncEnvelope,
  generateDeviceSyncKeypair,
  keyFingerprint,
  parsePairingUri,
  signPairingProof,
  verifyPairingProof,
} from '../src/index';

const csprng = (len: number) => new Uint8Array(nodeRandomBytes(len));

describe('LAN Sync Crypto & Pairing Protocol', () => {
  it('generates valid Ed25519 + X25519 keypairs and round-trips encrypted envelopes', () => {
    const phoneKeys = generateDeviceSyncKeypair(csprng);
    const laptopKeys = generateDeviceSyncKeypair(csprng);
    const now = 1765580000000;

    const payload = JSON.stringify({ hello: 'nexus-lan', count: 42 });
    const envelope = encryptSyncEnvelope({
      senderDeviceId: 'dev_android_a56',
      myEd25519PrivB64: phoneKeys.ed25519PrivB64,
      myX25519PrivB64: phoneKeys.x25519PrivB64,
      peerX25519PubB64: laptopKeys.x25519PubB64,
      plaintext: payload,
      randomBytes: csprng,
      timestampMs: now,
    });

    const decrypted = decryptAndVerifySyncEnvelope({
      envelope,
      myX25519PrivB64: laptopKeys.x25519PrivB64,
      peerEd25519PubB64: phoneKeys.ed25519PubB64,
      peerX25519PubB64: phoneKeys.x25519PubB64,
      nowMs: now + 5000,
    });

    expect(decrypted.senderDeviceId).toBe('dev_android_a56');
    expect(decrypted.plaintextText).toBe(payload);
    expect(keyFingerprint(phoneKeys.ed25519PubB64)).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  });

  it('rejects tampered ciphertext, wrong sender signature, and stale replay timestamps', () => {
    const phoneKeys = generateDeviceSyncKeypair(csprng);
    const laptopKeys = generateDeviceSyncKeypair(csprng);
    const attackerKeys = generateDeviceSyncKeypair(csprng);
    const now = 1765580000000;

    const envelope = encryptSyncEnvelope({
      senderDeviceId: 'dev_android_a56',
      myEd25519PrivB64: phoneKeys.ed25519PrivB64,
      myX25519PrivB64: phoneKeys.x25519PrivB64,
      peerX25519PubB64: laptopKeys.x25519PubB64,
      plaintext: 'secret-delta',
      randomBytes: csprng,
      timestampMs: now,
    });

    const tampered = {
      ...envelope,
      ciphertextB64:
        envelope.ciphertextB64.slice(0, -4) +
        (envelope.ciphertextB64.endsWith('AAAA') ? 'BBBB' : 'AAAA'),
    };
    expect(() =>
      decryptAndVerifySyncEnvelope({
        envelope: tampered,
        myX25519PrivB64: laptopKeys.x25519PrivB64,
        peerEd25519PubB64: phoneKeys.ed25519PubB64,
        peerX25519PubB64: phoneKeys.x25519PubB64,
        nowMs: now,
      }),
    ).toThrow(/signature/i);

    expect(() =>
      decryptAndVerifySyncEnvelope({
        envelope,
        myX25519PrivB64: laptopKeys.x25519PrivB64,
        peerEd25519PubB64: attackerKeys.ed25519PubB64,
        peerX25519PubB64: phoneKeys.x25519PubB64,
        nowMs: now,
      }),
    ).toThrow(/signature/i);

    expect(() =>
      decryptAndVerifySyncEnvelope({
        envelope,
        myX25519PrivB64: laptopKeys.x25519PrivB64,
        peerEd25519PubB64: phoneKeys.ed25519PubB64,
        peerX25519PubB64: phoneKeys.x25519PubB64,
        nowMs: now + 6 * 60 * 1000,
      }),
    ).toThrow(/Clock skew exceeded/i);
  });

  it('encodes and parses nexus://pair URIs and verifies pairing proofs', () => {
    const laptopKeys = generateDeviceSyncKeypair(csprng);
    const uri = encodePairingUri({
      v: 1,
      ip: '192.168.1.42',
      port: 48192,
      deviceId: 'dev_win_laptop',
      name: 'NEXUS Windows',
      ed25519PubB64: laptopKeys.ed25519PubB64,
      x25519PubB64: laptopKeys.x25519PubB64,
      token: '482913',
    });

    expect(uri.startsWith('nexus://pair?')).toBe(true);
    const parsed = parsePairingUri(uri);
    expect(parsed.ip).toBe('192.168.1.42');
    expect(parsed.port).toBe(48192);
    expect(parsed.token).toBe('482913');
    expect(parsed.ed25519PubB64).toBe(laptopKeys.ed25519PubB64);
    expect(parsed.x25519PubB64).toBe(laptopKeys.x25519PubB64);

    const proof = signPairingProof(
      'dev_win_laptop',
      '482913',
      laptopKeys.x25519PubB64,
      laptopKeys.ed25519PrivB64,
    );
    expect(
      verifyPairingProof(
        'dev_win_laptop',
        '482913',
        laptopKeys.x25519PubB64,
        laptopKeys.ed25519PubB64,
        proof,
      ),
    ).toBe(true);
    expect(
      verifyPairingProof(
        'dev_win_laptop',
        '000000',
        laptopKeys.x25519PubB64,
        laptopKeys.ed25519PubB64,
        proof,
      ),
    ).toBe(false);
  });

  it('matches the deterministic cross-runtime Rust <-> JS test vector byte-for-byte', () => {
    // Fixed 32-byte private keys mirrored identically in apps/companion/src-tauri/src/sync_crypto.rs
    const phoneEdPriv = new Uint8Array(32).fill(0x11);
    const phoneXPriv = new Uint8Array(32).fill(0x22);
    const laptopEdPriv = new Uint8Array(32).fill(0x33);
    const laptopXPriv = new Uint8Array(32).fill(0x44);
    const fixedNonce = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    const phoneEdPub = ed25519.getPublicKey(phoneEdPriv);
    const phoneXPub = x25519.getPublicKey(phoneXPriv);
    const laptopEdPub = ed25519.getPublicKey(laptopEdPriv);
    const laptopXPub = x25519.getPublicKey(laptopXPriv);

    expect(bytesToBase64(phoneEdPub)).toBe('0EqyMnQrtKs6E2i9RhXk5tAiSrcaAWuvhSCjMsl3hzc=');
    expect(bytesToBase64(phoneXPub)).toBe('D6poTtKIZ7l/Smot7l34zpdOdrcBjj8iocTPJnhXDyA=');
    expect(bytesToBase64(laptopEdPub)).toBe('F8t5+ytBIPKx7GXkGY1uCLKOgT/rAeSkAIObheGAgM4=');
    expect(bytesToBase64(laptopXPub)).toBe('/y7kVgHsG2cxDHeQQEWFrmlzMe7hwfjPJBlzHB//Pms=');

    const keyFromPhone = deriveSyncAeadKey(phoneXPriv, laptopXPub);
    const keyFromLaptop = deriveSyncAeadKey(laptopXPriv, phoneXPub);
    expect(bytesToHex(keyFromPhone)).toBe(
      'e59ab79b22ad4aa8e6ff1cb8305bd2822a36caf18c4db16089b3ad7a99db239d',
    );
    expect(bytesToHex(keyFromLaptop)).toBe(
      'e59ab79b22ad4aa8e6ff1cb8305bd2822a36caf18c4db16089b3ad7a99db239d',
    );

    const envelope = encryptSyncEnvelope({
      senderDeviceId: 'dev_android_vector',
      myEd25519PrivB64: bytesToBase64(phoneEdPriv),
      myX25519PrivB64: bytesToBase64(phoneXPriv),
      peerX25519PubB64: bytesToBase64(laptopXPub),
      plaintext: '{"vector":"nexus-phase2b-v1"}',
      randomBytes: () => fixedNonce,
      timestampMs: 1765584000000,
    });

    expect(envelope.nonceB64).toBe('AQIDBAUGBwgJCgsM');
    expect(envelope.ciphertextB64).toBe(
      'UV2ccFlrt5y+RO3p0Gz4Bi/6790klBVMAQ/yzSnnIYhJE6okXBlW+EKrG3CG',
    );
    expect(envelope.signatureB64).toBe(
      'n597uZ2F+6sOk+GU2PgPKfnjnXihmrZp9UreogcKxk7MwBwAyXSMvhAkmppe13q8MHV+kF/JeegN+3P1Lr6RBQ==',
    );

    const decrypted = decryptAndVerifySyncEnvelope({
      envelope,
      myX25519PrivB64: bytesToBase64(laptopXPriv),
      peerEd25519PubB64: bytesToBase64(phoneEdPub),
      peerX25519PubB64: bytesToBase64(phoneXPub),
      nowMs: 1765584000000,
    });
    expect(decrypted.plaintextText).toBe('{"vector":"nexus-phase2b-v1"}');
  });

  it('round-trips a 1 MB binary buffer through chunked Base64 + AEAD without corruption', () => {
    const phoneKeys = generateDeviceSyncKeypair(csprng);
    const laptopKeys = generateDeviceSyncKeypair(csprng);
    const now = 1765584000000;

    // 1 MB deterministic binary payload
    const oneMb = new Uint8Array(1024 * 1024);
    for (let i = 0; i < oneMb.length; i += 1) {
      oneMb[i] = (i * 31 + 17) & 0xff;
    }
    const expectedHash = sha256Hex(oneMb);

    // Direct Base64 chunked round-trip
    const b64 = bytesToBase64(oneMb);
    const decoded = base64ToBytes(b64);
    expect(decoded.length).toBe(oneMb.length);
    expect(sha256Hex(decoded)).toBe(expectedHash);

    // Full ChaCha20-Poly1305 + Ed25519 envelope round-trip on 1 MB
    const envelope = encryptSyncEnvelope({
      senderDeviceId: 'dev_android_a56',
      myEd25519PrivB64: phoneKeys.ed25519PrivB64,
      myX25519PrivB64: phoneKeys.x25519PrivB64,
      peerX25519PubB64: laptopKeys.x25519PubB64,
      plaintext: oneMb,
      randomBytes: csprng,
      timestampMs: now,
    });
    const decrypted = decryptAndVerifySyncEnvelope({
      envelope,
      myX25519PrivB64: laptopKeys.x25519PrivB64,
      peerEd25519PubB64: phoneKeys.ed25519PubB64,
      peerX25519PubB64: phoneKeys.x25519PubB64,
      nowMs: now,
    });
    expect(decrypted.plaintext.length).toBe(oneMb.length);
    expect(sha256Hex(decrypted.plaintext)).toBe(expectedHash);
  });
});
