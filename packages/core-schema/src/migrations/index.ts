import { migration0001Initial, type Migration } from './0001_initial';
import { migration0002WatchedFolders } from './0002_watched_folders';
import { migration0003AiAuditAndMemory } from './0003_ai_audit_and_memory';
import { migration0004SyncPeersAndConflicts } from './0004_sync_peers_and_conflicts';
import { migration0005AutomationEngine } from './0005_automation_engine';

export type { Migration };
export {
  migration0001Initial,
  migration0002WatchedFolders,
  migration0003AiAuditAndMemory,
  migration0004SyncPeersAndConflicts,
  migration0005AutomationEngine,
};

export const ALL_MIGRATIONS: readonly Migration[] = [
  migration0001Initial,
  migration0002WatchedFolders,
  migration0003AiAuditAndMemory,
  migration0004SyncPeersAndConflicts,
  migration0005AutomationEngine,
];
