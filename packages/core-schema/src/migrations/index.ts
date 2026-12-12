import { migration0001Initial, type Migration } from './0001_initial';
import { migration0002WatchedFolders } from './0002_watched_folders';

export type { Migration };
export { migration0001Initial, migration0002WatchedFolders };

export const ALL_MIGRATIONS: readonly Migration[] = [
  migration0001Initial,
  migration0002WatchedFolders,
];
