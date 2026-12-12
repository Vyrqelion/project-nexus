import { isValidUlid, ulid } from '@nexus/core-schema';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const MASTER_KEY_STORE_ID = 'nexus.db.master_key.v1';
const DEVICE_ID_STORE_ID = 'nexus.device.id.v1';
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;

export type DatabaseInitErrorCode =
  | 'KEY_STORE_ERROR'
  | 'SQLCIPHER_KEY_ERROR'
  | 'DB_OPEN_ERROR'
  | 'MIGRATION_ERROR';

export class DatabaseInitError extends Error {
  readonly code: DatabaseInitErrorCode;
  readonly causeError?: unknown;

  constructor(code: DatabaseInitErrorCode, message: string, causeError?: unknown) {
    super(message);
    this.name = 'DatabaseInitError';
    this.code = code;
    this.causeError = causeError;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Validates that a candidate SQLCipher hex key is strictly 64 hexadecimal characters (32 bytes).
 */
export function assertValidHexKey(key: string): string {
  if (!HEX_64_REGEX.test(key)) {
    throw new DatabaseInitError(
      'KEY_STORE_ERROR',
      'Stored database encryption key failed format validation.',
    );
  }
  return key;
}

/**
 * Retrieves or generates a 32-byte (64 hex chars) SQLCipher master key backed by Android Keystore / iOS Keychain.
 * SECURITY: Never logs or exposes the key in error messages.
 */
export async function getOrCreateMasterKey(): Promise<string> {
  try {
    const existing = await SecureStore.getItemAsync(MASTER_KEY_STORE_ID, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
    if (existing) {
      return assertValidHexKey(existing);
    }

    const randomBytes = await Crypto.getRandomBytesAsync(32);
    const hexKey = assertValidHexKey(bytesToHex(randomBytes));

    await SecureStore.setItemAsync(MASTER_KEY_STORE_ID, hexKey, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });

    return hexKey;
  } catch (error) {
    if (error instanceof DatabaseInitError) {
      throw error;
    }
    throw new DatabaseInitError(
      'KEY_STORE_ERROR',
      'Failed to initialize hardware-backed database encryption key.',
      error,
    );
  }
}

/**
 * Retrieves or generates a stable local device ULID persisted in SecureStore.
 */
export async function getOrCreateDeviceId(): Promise<string> {
  try {
    const existing = await SecureStore.getItemAsync(DEVICE_ID_STORE_ID);
    if (existing && isValidUlid(existing)) {
      return existing;
    }

    const freshId = ulid();
    await SecureStore.setItemAsync(DEVICE_ID_STORE_ID, freshId);
    return freshId;
  } catch (error) {
    throw new DatabaseInitError(
      'KEY_STORE_ERROR',
      'Failed to initialize persistent device identifier.',
      error,
    );
  }
}
