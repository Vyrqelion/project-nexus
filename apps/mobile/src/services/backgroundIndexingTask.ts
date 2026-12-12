import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { NexusSaf } from '../../modules/nexus-saf/src';
import { getNexusEngine, type NexusEngine } from '../db/nexusClient';
import { isScanInProgress, scanAllEnabledFolders } from './safIndexingService';

export const SAF_BACKGROUND_TASK_NAME = 'NEXUS_SAF_BACKGROUND_INDEX';
const FOREGROUND_CATCHUP_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

// Register WorkManager background task at module top-level
if (!TaskManager.isTaskDefined(SAF_BACKGROUND_TASK_NAME)) {
  TaskManager.defineTask(SAF_BACKGROUND_TASK_NAME, async () => {
    if (!NexusSaf.isNativeAvailable) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    try {
      const engine = await getNexusEngine();
      await scanAllEnabledFolders(engine);
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

/**
 * Registers the periodic Android WorkManager catch-up indexing task (~30 min minimum interval).
 * Safely no-ops when the native SAF module is unavailable or background tasks are restricted.
 */
export async function registerSafBackgroundTask(): Promise<boolean> {
  if (!NexusSaf.isNativeAvailable) return false;

  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
      return false;
    }

    const alreadyRegistered = await TaskManager.isTaskRegisteredAsync(SAF_BACKGROUND_TASK_NAME);
    if (!alreadyRegistered) {
      await BackgroundTask.registerTaskAsync(SAF_BACKGROUND_TASK_NAME, {
        minimumInterval: 30,
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs a gentle foreground delta catch-up scan if any enabled watched folder
 * has not been scanned within the last 10 minutes.
 */
export async function maybeRunForegroundDeltaCatchUp(engine: NexusEngine): Promise<void> {
  if (!NexusSaf.isNativeAvailable || isScanInProgress()) return;

  try {
    const folders = await engine.repos.watchedFolders.list(true);
    if (folders.length === 0) return;

    const now = Date.now();
    const needsScan = folders.some((folder) => {
      if (!folder.last_scanned_at) return true;
      const elapsed = now - new Date(folder.last_scanned_at).getTime();
      return Number.isNaN(elapsed) || elapsed > FOREGROUND_CATCHUP_INTERVAL_MS;
    });

    if (needsScan) {
      await scanAllEnabledFolders(engine);
    }
  } catch {
    // Non-fatal foreground catch-up
  }
}
