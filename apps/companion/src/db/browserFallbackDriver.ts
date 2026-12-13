/**
 * Detects whether the frontend is running inside a live Tauri v2 WebView2 desktop runtime
 * vs. a standalone browser preview (`pnpm companion:dev` opened in Chrome/Edge).
 */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window;
}

export const BROWSER_PREVIEW_NOTICE =
  'Running in browser preview mode (no Tauri IPC runtime detected). Run inside Tauri Desktop (`pnpm companion:tauri:dev`) or download the Windows .exe/.msi installer from GitHub Actions for local SQLite, Watched Folders, System Tray, and Alt+Space Command Bar.';
