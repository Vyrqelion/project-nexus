import type { NexusSqlDriver } from '../driver';
import { HlcClock } from '../hlc';
import { ActivityRepository, type RecordActivityInput } from './activityRepository';
import { AiAuditRepository } from './aiAuditRepository';
import { AutomationRepository } from './automationRepository';
import { AutomationRunRepository } from './automationRunRepository';
import { refreshItemFts, type RepositoryContext } from './base';
import {
  ChangeJournalRepository,
  type AppendJournalInput,
} from './changeJournalRepository';
import { ContextRepository, type ListContextsFilter } from './contextRepository';
import { DeviceRepository } from './deviceRepository';
import { EdgeRepository, type OneHopConnections } from './edgeRepository';
import { ItemRepository } from './itemRepository';
import { MemoryRepository } from './memoryRepository';
import { sanitizeFtsQuery, SearchRepository } from './searchRepository';
import { SyncRunRepository } from './syncRunRepository';
import { WatchedFolderRepository } from './watchedFolderRepository';

export {
  ActivityRepository,
  AiAuditRepository,
  AutomationRepository,
  AutomationRunRepository,
  ChangeJournalRepository,
  ContextRepository,
  DeviceRepository,
  EdgeRepository,
  ItemRepository,
  MemoryRepository,
  SearchRepository,
  SyncRunRepository,
  WatchedFolderRepository,
  refreshItemFts,
  sanitizeFtsQuery,
};

export type {
  AppendJournalInput,
  ListContextsFilter,
  OneHopConnections,
  RecordActivityInput,
  RepositoryContext,
};

export interface NexusRepositories {
  items: ItemRepository;
  contexts: ContextRepository;
  edges: EdgeRepository;
  search: SearchRepository;
  journal: ChangeJournalRepository;
  activity: ActivityRepository;
  watchedFolders: WatchedFolderRepository;
  memories: MemoryRepository;
  aiAudit: AiAuditRepository;
  devices: DeviceRepository;
  syncRuns: SyncRunRepository;
  automations: AutomationRepository;
  automationRuns: AutomationRunRepository;
  clock: HlcClock;
  deviceId: string;
}

export interface CreateRepositoriesOptions {
  deviceId: string;
  clock?: HlcClock;
}

export function createNexusRepositories(
  driver: NexusSqlDriver,
  options: CreateRepositoriesOptions,
): NexusRepositories {
  const clock = options.clock ?? new HlcClock(options.deviceId);
  const ctx: RepositoryContext = {
    driver,
    deviceId: options.deviceId,
    clock,
  };

  const journal = new ChangeJournalRepository(ctx);
  const activity = new ActivityRepository(ctx);
  const items = new ItemRepository(ctx, journal, activity);
  const contexts = new ContextRepository(ctx, journal, activity);
  const edges = new EdgeRepository(ctx, journal, activity);
  const search = new SearchRepository(ctx);
  const watchedFolders = new WatchedFolderRepository(ctx, activity);
  const memories = new MemoryRepository(ctx, journal, activity);
  const aiAudit = new AiAuditRepository(ctx);
  const devices = new DeviceRepository(ctx);
  const syncRuns = new SyncRunRepository(ctx);
  const automations = new AutomationRepository(ctx, journal, activity);
  const automationRuns = new AutomationRunRepository(ctx);

  return {
    items,
    contexts,
    edges,
    search,
    journal,
    activity,
    watchedFolders,
    memories,
    aiAudit,
    devices,
    syncRuns,
    automations,
    automationRuns,
    clock,
    deviceId: options.deviceId,
  };
}
