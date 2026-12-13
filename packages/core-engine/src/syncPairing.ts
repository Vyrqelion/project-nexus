import { z } from 'zod';
import {
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  bytesToBase64Url,
} from './syncCrypto';

const IPV4_OR_HOST_REGEX = /^[a-zA-Z0-9._-]+$/;

export const PairingPayloadSchema = z.object({
  v: z.literal(1),
  ip: z.string().min(1).max(128).regex(IPV4_OR_HOST_REGEX, 'Invalid host or IP'),
  port: z.number().int().min(1).max(65535),
  deviceId: z.string().min(4).max(128),
  name: z.string().min(1).max(120),
  ed25519PubB64: z.string().min(40),
  x25519PubB64: z.string().min(40),
  token: z.string().regex(/^\d{6}$/, 'Pairing PIN must be 6 digits'),
});

export type PairingPayload = z.infer<typeof PairingPayloadSchema>;

/**
 * Encodes a pairing session into a `nexus://pair?...` deep link scannable by the native Android camera.
 */
export function encodePairingUri(payload: PairingPayload): string {
  const valid = PairingPayloadSchema.parse(payload);
  const edUrl = bytesToBase64Url(base64ToBytes(valid.ed25519PubB64));
  const xUrl = bytesToBase64Url(base64ToBytes(valid.x25519PubB64));

  const params = new URLSearchParams({
    v: '1',
    ip: valid.ip,
    port: String(valid.port),
    id: valid.deviceId,
    name: valid.name,
    ed: edUrl,
    x: xUrl,
    tok: valid.token,
  });
  return `nexus://pair?${params.toString()}`;
}

/**
 * Parses and strictly validates a `nexus://pair?...` URI.
 */
export function parsePairingUri(rawUri: string): PairingPayload {
  const trimmed = rawUri.trim();
  if (!trimmed.startsWith('nexus://pair?')) {
    throw new Error('Pairing link must start with nexus://pair?');
  }
  const queryStr = trimmed.slice('nexus://pair?'.length);
  const params = new URLSearchParams(queryStr);

  const v = Number(params.get('v'));
  const port = Number(params.get('port'));
  const edRaw = params.get('ed') ?? '';
  const xRaw = params.get('x') ?? '';

  const edBytes = base64UrlToBytes(edRaw);
  const xBytes = base64UrlToBytes(xRaw);
  if (edBytes.length !== 32 || xBytes.length !== 32) {
    throw new Error('Invalid Ed25519 or X25519 public key length in pairing URI');
  }

  return PairingPayloadSchema.parse({
    v,
    ip: params.get('ip') ?? '',
    port,
    deviceId: params.get('id') ?? '',
    name: params.get('name') ?? '',
    ed25519PubB64: bytesToBase64(edBytes),
    x25519PubB64: bytesToBase64(xBytes),
    token: params.get('tok') ?? '',
  });
}
