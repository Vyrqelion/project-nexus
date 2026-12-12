import {
  createNexusRepositories,
  getCurrentSchemaVersion,
  HlcClock,
  runMigrations,
  type NexusRepositories,
  type NexusSqlDriver,
} from '@nexus/core-schema';
import { openExpoNexusDatabase } from './expoSqliteDriver';
import { DatabaseInitError, getOrCreateDeviceId } from './keyManager';

export interface EngineDiagnostics {
  sqliteVersion: string;
  sqlCipherActive: boolean;
  sqlCipherVersion: string | null;
  fts5Active: boolean;
  schemaVersion: number;
  deviceId: string;
  itemCount: number;
  contextCount: number;
  journalCount: number;
  activityCount: number;
  latestHlc: string | null;
}

export interface NexusEngine {
  driver: NexusSqlDriver;
  repos: NexusRepositories;
  deviceId: string;
  sqliteVersion: string;
  sqlCipherActive: boolean;
  sqlCipherVersion: string | null;
  fts5Active: boolean;
  getDiagnostics: () => Promise<EngineDiagnostics>;
}

let cachedEnginePromise: Promise<NexusEngine> | null = null;

async function bootstrapNexusEngine(): Promise<NexusEngine> {
  const deviceId = await getOrCreateDeviceId();
  const opened = await openExpoNexusDatabase();

  try {
    await runMigrations(opened.driver);
  } catch (error) {
    throw new DatabaseInitError(
      'MIGRATION_ERROR',
      'Failed to apply SQLite schema migrations.',
      error,
    );
  }

  const clock = new HlcClock(deviceId);
  const repos = createNexusRepositories(opened.driver, { deviceId, clock });

  const latestHlc = await repos.journal.getLatestHlc();
  clock.seedFrom(latestHlc);

  const getDiagnostics = async (): Promise<EngineDiagnostics> => {
    const [schemaVersion, itemCount, contextCount, journalCount, activityCount, currentLatestHlc] =
      await Promise.all([
        getCurrentSchemaVersion(opened.driver),
        repos.items.count(false),
        repos.contexts.count(false),
        repos.journal.count(),
        repos.activity.count(),
        repos.journal.getLatestHlc(),
      ]);

    return {
      sqliteVersion: opened.sqliteVersion,
      sqlCipherActive: opened.sqlCipherActive,
      sqlCipherVersion: opened.sqlCipherVersion,
      fts5Active: opened.fts5Active,
      schemaVersion,
      deviceId,
      itemCount,
      contextCount,
      journalCount,
      activityCount,
      latestHlc: currentLatestHlc,
    };
  };

  return {
    driver: opened.driver,
    repos,
    deviceId,
    sqliteVersion: opened.sqliteVersion,
    sqlCipherActive: opened.sqlCipherActive,
    sqlCipherVersion: opened.sqlCipherVersion,
    fts5Active: opened.fts5Active,
    getDiagnostics,
  };
}

export function getNexusEngine(): Promise<NexusEngine> {
  if (!cachedEnginePromise) {
    cachedEnginePromise = bootstrapNexusEngine().catch((error) => {
      cachedEnginePromise = null;
      throw error;
    });
  }
  return cachedEnginePromise;
}
