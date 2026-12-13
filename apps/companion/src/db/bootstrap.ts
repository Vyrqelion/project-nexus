import {
  createNexusRepositories,
  runMigrations,
  ulid,
  type NexusRepositories,
} from '@nexus/core-schema';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { BROWSER_PREVIEW_NOTICE, isTauriRuntime } from './browserFallbackDriver';
import { TauriSqlDriver, type TauriSqlDiagnostics } from './tauriSqlDriver';

const DEVICE_ID_SECRET_KEY = 'companion.device_id.v1';

export interface CompanionEngine {
  driver: TauriSqlDriver;
  repos: NexusRepositories;
  deviceId: string;
  schemaVersion: number;
  diagnostics: TauriSqlDiagnostics;
}

export interface CompanionStoreState {
  status: 'idle' | 'loading' | 'ready' | 'browser_preview' | 'error';
  error: string | null;
  engine: CompanionEngine | null;
  bootstrap: () => Promise<void>;
}

let bootstrapPromise: Promise<CompanionEngine> | null = null;

export function toContextSlug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `context-${Date.now().toString(36)}`;
}

async function getOrCreateWindowsDeviceId(): Promise<string> {
  const existing = await invoke<string | null>('nexus_secret_get', {
    key: DEVICE_ID_SECRET_KEY,
  });
  if (existing && existing.trim().length > 0) {
    return existing.trim();
  }
  const fresh = ulid();
  await invoke<void>('nexus_secret_set', {
    key: DEVICE_ID_SECRET_KEY,
    value: fresh,
  });
  return fresh;
}

export async function initializeCompanionEngine(): Promise<CompanionEngine> {
  if (bootstrapPromise) return bootstrapPromise;

  bootstrapPromise = (async () => {
    const driver = new TauriSqlDriver();
    const migrationResult = await runMigrations(driver);
    const deviceId = await getOrCreateWindowsDeviceId();
    const repos = createNexusRepositories(driver, { deviceId });
    const diagnostics = await driver.getDiagnostics();

    const existingContexts = await repos.contexts.list();
    if (existingContexts.length === 0) {
      await repos.contexts.create({
        name: 'Workspace Notes',
        slug: 'workspace-notes',
        description: 'Default Windows Companion context',
        color_token: '#6366F1',
      });
    }

    return {
      driver,
      repos,
      deviceId,
      schemaVersion: migrationResult.currentVersion,
      diagnostics,
    };
  })();

  try {
    return await bootstrapPromise;
  } catch (err) {
    bootstrapPromise = null;
    throw err;
  }
}

export async function broadcastDataChanged(entity: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await emit('nexus://data-changed', { entity, ts: Date.now() });
  } catch {
    // Best-effort cross-window event
  }
}

export const useCompanionStore = create<CompanionStoreState>((set, get) => ({
  status: 'idle',
  error: null,
  engine: null,
  bootstrap: async () => {
    const current = get().status;
    if (current === 'loading' || current === 'ready') return;

    if (!isTauriRuntime()) {
      set({
        status: 'browser_preview',
        error: BROWSER_PREVIEW_NOTICE,
        engine: null,
      });
      return;
    }

    set({ status: 'loading', error: null });
    try {
      const engine = await initializeCompanionEngine();
      set({ status: 'ready', engine, error: null });
    } catch (err) {
      set({
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
        engine: null,
      });
    }
  },
}));
