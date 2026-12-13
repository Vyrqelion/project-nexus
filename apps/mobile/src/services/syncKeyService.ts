import {
  generateDeviceSyncKeypair,
  type DeviceSyncKeypair,
} from '@nexus/core-engine';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const SYNC_KEYPAIR_STORE_ID = 'nexus.sync.keypair.v1';

/**
 * Synchronous CSPRNG wrapper backed by expo-crypto (Hermes-safe).
 */
export function mobileRandomBytes(length: number): Uint8Array {
  return Crypto.getRandomBytes(length);
}

/**
 * Retrieves or generates the device's persistent Ed25519 + X25519 LAN Sync keypair
 * stored strictly in Android Keystore / iOS Keychain (never in SQLite or ZIP backups).
 */
export async function getOrCreateMobileSyncKeypair(): Promise<DeviceSyncKeypair> {
  const existing = await SecureStore.getItemAsync(SYNC_KEYPAIR_STORE_ID, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as Partial<DeviceSyncKeypair>;
      if (
        parsed.ed25519PrivB64 &&
        parsed.ed25519PubB64 &&
        parsed.x25519PrivB64 &&
        parsed.x25519PubB64
      ) {
        return parsed as DeviceSyncKeypair;
      }
    } catch {
      // Regenerate if corrupted
    }
  }

  const fresh = generateDeviceSyncKeypair(mobileRandomBytes);
  await SecureStore.setItemAsync(SYNC_KEYPAIR_STORE_ID, JSON.stringify(fresh), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
  return fresh;
}
