use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::State;

/// Isolated app-local secret store (never stored in SQLite, never exported in ZIP backups, never logged).
#[derive(Clone)]
pub struct NexusSecretsState {
    path: PathBuf,
    lock: Arc<Mutex<()>>,
}

impl NexusSecretsState {
    pub fn new(app_data_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&app_data_dir)
            .map_err(|e| format!("Failed to create app data dir: {e}"))?;
        Ok(Self {
            path: app_data_dir.join("nexus_secrets.json"),
            lock: Arc::new(Mutex::new(())),
        })
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Secret store mutex poisoned".to_string())?;
        let map = self.read_map()?;
        Ok(map.get(key).cloned())
    }

    pub fn set(&self, key: String, value: String) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Secret store mutex poisoned".to_string())?;
        let mut map = self.read_map()?;
        map.insert(key, value);
        self.write_map(&map)
    }

    pub fn delete(&self, key: &str) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Secret store mutex poisoned".to_string())?;
        let mut map = self.read_map()?;
        map.remove(key);
        self.write_map(&map)
    }

    fn read_map(&self) -> Result<BTreeMap<String, String>, String> {
        if !self.path.exists() {
            return Ok(BTreeMap::new());
        }
        let raw = std::fs::read_to_string(&self.path)
            .map_err(|e| format!("Failed to read secret store: {e}"))?;
        if raw.trim().is_empty() {
            return Ok(BTreeMap::new());
        }
        serde_json::from_str(&raw).map_err(|e| format!("Failed to parse secret store: {e}"))
    }

    fn write_map(&self, map: &BTreeMap<String, String>) -> Result<(), String> {
        let serialized = serde_json::to_string_pretty(map)
            .map_err(|e| format!("Failed to serialize secret store: {e}"))?;
        let tmp_path = self.path.with_extension("json.tmp");
        std::fs::write(&tmp_path, serialized)
            .map_err(|e| format!("Failed to write secret store temp file: {e}"))?;
        std::fs::rename(&tmp_path, &self.path)
            .map_err(|e| format!("Failed to commit secret store: {e}"))?;
        Ok(())
    }
}

#[tauri::command]
pub fn nexus_secret_get(
    state: State<'_, NexusSecretsState>,
    key: String,
) -> Result<Option<String>, String> {
    state.get(&key)
}

#[tauri::command]
pub fn nexus_secret_set(
    state: State<'_, NexusSecretsState>,
    key: String,
    value: String,
) -> Result<(), String> {
    state.set(key, value)
}

#[tauri::command]
pub fn nexus_secret_delete(state: State<'_, NexusSecretsState>, key: String) -> Result<(), String> {
    state.delete(&key)
}
