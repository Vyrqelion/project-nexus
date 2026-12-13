import type { NexusSqlDriver } from '../driver';
import { HlcClock } from '../hlc';
import { ActivityRepository, type RecordActivityInput } from './activityRepository';
import { AiAuditRepository } from './aiAuditRepository';
import { refreshItemFts, type RepositoryContext } from './base';
import {
  ChangeJournalRepository,
  type AppendJournalInput,
} from './changeJournalRepository';
import { ContextRepository, type ListContextsFilter } from './contextRepository';
import { EdgeRepository, type OneHopConnections } from './edgeRepository';
import { ItemRepository } from './itemRepository';
import { MemoryRepository } from './memoryRepository';
import { sanitizeFtsQuery, SearchRepository } from './searchRepository';
import { WatchedFolderRepository } from './watchedFolderRepository';

export {
  ActivityRepository,
  AiAuditRepository,
  ChangeJournalRepository,
  ContextRepository,
  EdgeRepository,
  ItemRepository,
  MemoryRepository,
  SearchRepository,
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
  clock: HlcClock;
  deviceId: string;
}

export interface CreateRepositoriesOptions {
  deviceId: string;
  clock?: HlcClock;
}

/**
 * Instantiates all NEXUS repositories sharing a single driver, deviceId, and HLC clock.
 */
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
    clock,
    deviceId: options.deviceId,
  };
}
