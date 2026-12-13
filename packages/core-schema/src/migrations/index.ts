import { migration0001Initial, type Migration } from './0001_initial';
import { migration0002WatchedFolders } from './0002_watched_folders';
import { migration0003AiAuditAndMemory } from './0003_ai_audit_and_memory';

export type { Migration };
export { migration0001Initial, migration0002WatchedFolders, migration0003AiAuditAndMemory };

export const ALL_MIGRATIONS: readonly Migration[] = [
  migration0001Initial,
  migration0002WatchedFolders,
  migration0003AiAuditAndMemory,
];
