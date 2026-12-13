mod db;
mod fs_scanner;
mod secrets;
mod sync_crypto;
mod sync_server;

use db::NexusDbState;
use secrets::NexusSecretsState;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use sync_server::SyncServerState;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const PRIMARY_SHORTCUT: &str = "Alt+Space";
const FALLBACK_SHORTCUT: &str = "Ctrl+Shift+Space";
const SHORTCUT_SECRET_KEY: &str = "companion.global_shortcut";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    pub active_shortcut: Option<String>,
    pub fallback_used: bool,
    pub message: String,
}

#[derive(Clone)]
pub struct ShortcutStateStore {
    inner: Arc<Mutex<ShortcutStatus>>,
}

impl ShortcutStateStore {
    fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(ShortcutStatus {
                active_shortcut: None,
                fallback_used: false,
                message: "Not registered yet".to_string(),
            })),
        }
    }

    fn set(&self, status: ShortcutStatus) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = status;
        }
    }

    fn get(&self) -> ShortcutStatus {
        self.inner
            .lock()
            .map(|g| g.clone())
            .unwrap_or(ShortcutStatus {
                active_shortcut: None,
                fallback_used: false,
                message: "Shortcut state unavailable".to_string(),
            })
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
}

fn toggle_command_window(app: &AppHandle) {
    if let Some(cmd_win) = app.get_webview_window("command") {
        let is_visible = cmd_win.is_visible().unwrap_or(false);
        if is_visible {
            let _ = cmd_win.hide();
        } else {
            let _ = cmd_win.center();
            let _ = cmd_win.show();
            let _ = cmd_win.set_focus();
            let _ = app.emit("nexus://command-opened", ());
        }
    }
}

fn register_shortcut_string(app: &AppHandle, shortcut: &str) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    gs.on_shortcut(shortcut, |app_handle, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            toggle_command_window(app_handle);
        }
    })
    .map_err(|e| format!("Failed to register global shortcut '{shortcut}': {e}"))
}

fn register_initial_shortcut(app: &AppHandle, preferred: Option<String>) -> ShortcutStatus {
    if let Some(custom) = preferred.filter(|s| !s.trim().is_empty()) {
        if register_shortcut_string(app, &custom).is_ok() {
            return ShortcutStatus {
                active_shortcut: Some(custom.clone()),
                fallback_used: false,
                message: format!("Registered custom shortcut {custom}"),
            };
        }
    }

    if register_shortcut_string(app, PRIMARY_SHORTCUT).is_ok() {
        return ShortcutStatus {
            active_shortcut: Some(PRIMARY_SHORTCUT.to_string()),
            fallback_used: false,
            message: format!("Registered {PRIMARY_SHORTCUT}"),
        };
    }

    if register_shortcut_string(app, FALLBACK_SHORTCUT).is_ok() {
        return ShortcutStatus {
            active_shortcut: Some(FALLBACK_SHORTCUT.to_string()),
            fallback_used: true,
            message: format!(
                "{PRIMARY_SHORTCUT} was already claimed by another app; fell back to {FALLBACK_SHORTCUT}"
            ),
        };
    }

    ShortcutStatus {
        active_shortcut: None,
        fallback_used: true,
        message: "Both Alt+Space and Ctrl+Shift+Space were unavailable. Set a custom shortcut in System.".to_string(),
    }
}

#[tauri::command]
fn nexus_get_shortcut_status(state: State<'_, ShortcutStateStore>) -> ShortcutStatus {
    state.get()
}

#[tauri::command]
fn nexus_set_global_shortcut(
    app: AppHandle,
    shortcut_state: State<'_, ShortcutStateStore>,
    secrets_state: State<'_, NexusSecretsState>,
    shortcut: String,
) -> Result<ShortcutStatus, String> {
    let trimmed = shortcut.trim().to_string();
    if trimmed.is_empty() {
        return Err("Shortcut cannot be empty".to_string());
    }
    register_shortcut_string(&app, &trimmed)?;
    let _ = secrets_state.set(SHORTCUT_SECRET_KEY.to_string(), trimmed.clone());
    let status = ShortcutStatus {
        active_shortcut: Some(trimmed.clone()),
        fallback_used: false,
        message: format!("Active shortcut updated to {trimmed}"),
    };
    shortcut_state.set(status.clone());
    Ok(status)
}

#[tauri::command]
fn nexus_toggle_command_window(app: AppHandle) {
    toggle_command_window(&app);
}

#[tauri::command]
fn nexus_show_main_window(app: AppHandle) {
    focus_main_window(&app);
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;

            let db_state = NexusDbState::open(app_data_dir.join("nexus_companion.db"))?;
            let secrets_state = NexusSecretsState::new(app_data_dir.clone())?;
            let shortcut_store = ShortcutStateStore::new();

            // Initialize and spawn Phase 2B Encrypted LAN Sync Server on 0.0.0.0:48192.
            let sync_state = SyncServerState::init(
                app.handle().clone(),
                db_state.clone(),
                &secrets_state,
                app_data_dir,
            )?;
            sync_state.clone().spawn_server();

            // Check if the user previously saved a custom global shortcut.
            let preferred_shortcut = secrets_state.get(SHORTCUT_SECRET_KEY).ok().flatten();
            app.manage(secrets_state);

            let shortcut_status = register_initial_shortcut(app.handle(), preferred_shortcut);
            shortcut_store.set(shortcut_status.clone());

            app.manage(db_state);
            app.manage(shortcut_store);
            app.manage(sync_state);

            // Build native System Tray in Rust (no duplicate trayIcon block in tauri.conf.json).
            let shortcut_label = shortcut_status
                .active_shortcut
                .clone()
                .unwrap_or_else(|| "Unassigned".to_string());
            let open_cmd_item = MenuItem::with_id(
                app,
                "open_command",
                format!("Open Command Bar ({shortcut_label})"),
                true,
                None::<&str>,
            )?;
            let open_main_item = MenuItem::with_id(
                app,
                "open_main",
                "Open NEXUS Workspace",
                true,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit NEXUS", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&open_cmd_item, &open_main_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("nexus-tray")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .tooltip("PROJECT NEXUS Companion")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open_command" => toggle_command_window(app),
                    "open_main" => focus_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        focus_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            // Close-to-tray on "main", hide-on-blur on "command".
            if let Some(main_win) = app.get_webview_window("main") {
                let win_clone = main_win.clone();
                main_win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win_clone.hide();
                    }
                });
            }

            if let Some(cmd_win) = app.get_webview_window("command") {
                let win_clone = cmd_win.clone();
                cmd_win.on_window_event(move |event| {
                    if let WindowEvent::Focused(false) = event {
                        let _ = win_clone.hide();
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db::nexus_sql_exec,
            db::nexus_sql_run,
            db::nexus_sql_query,
            db::nexus_sql_tx_begin,
            db::nexus_sql_tx_commit,
            db::nexus_sql_tx_rollback,
            db::nexus_sql_diagnostics,
            secrets::nexus_secret_get,
            secrets::nexus_secret_set,
            secrets::nexus_secret_delete,
            fs_scanner::nexus_scan_folder,
            fs_scanner::nexus_extract_local_file,
            sync_server::nexus_sync_server_status,
            sync_server::nexus_sync_start_pairing,
            sync_server::nexus_sync_stop_pairing,
            sync_server::nexus_sync_toggle_server,
            nexus_get_shortcut_status,
            nexus_set_global_shortcut,
            nexus_toggle_command_window,
            nexus_show_main_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running NEXUS Companion");
}
