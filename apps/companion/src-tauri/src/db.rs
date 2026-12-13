use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rusqlite::{params_from_iter, types::Value as SqlVal, types::ValueRef, Connection};
use serde::Serialize;
use serde_json::{Map, Value as JsonValue};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::State;

pub const BLOB_ENVELOPE_KEY: &str = "__nexus_blob_b64";

#[derive(Clone)]
pub struct NexusDbState {
    pub conn: Arc<Mutex<Connection>>,
    pub db_path: PathBuf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlRunResponse {
    pub changes: usize,
    pub last_insert_rowid: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlDiagnostics {
    pub sqlite_version: String,
    pub fts5_enabled: bool,
    pub db_path: String,
    pub db_size_bytes: u64,
}

impl NexusDbState {
    pub fn open(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create DB directory: {e}"))?;
        }
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite database at {}: {e}", db_path.display()))?;
        configure_connection(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            db_path,
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory SQLite database: {e}"))?;
        configure_connection(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            db_path: PathBuf::from(":memory:"),
        })
    }
}

fn configure_connection(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("Failed to apply SQLite PRAGMAs: {e}"))?;

    // Verify FTS5 availability up front.
    let fts5_ok = check_fts5(conn);
    if !fts5_ok {
        return Err("Bundled SQLite was compiled without FTS5 support".to_string());
    }
    Ok(())
}

fn check_fts5(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT sqlite_compileoption_used('ENABLE_FTS5')",
        [],
        |row| row.get::<_, i64>(0),
    )
    .map(|v| v == 1)
    .unwrap_or(false)
}

fn json_to_sql(value: &JsonValue) -> Result<SqlVal, String> {
    match value {
        JsonValue::Null => Ok(SqlVal::Null),
        JsonValue::Bool(b) => Ok(SqlVal::Integer(if *b { 1 } else { 0 })),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(SqlVal::Integer(i))
            } else if let Some(f) = n.as_f64() {
                Ok(SqlVal::Real(f))
            } else {
                Err(format!("Unsupported SQL numeric parameter: {n}"))
            }
        }
        JsonValue::String(s) => Ok(SqlVal::Text(s.clone())),
        JsonValue::Object(map) => {
            if let Some(JsonValue::String(b64)) = map.get(BLOB_ENVELOPE_KEY) {
                let bytes = BASE64
                    .decode(b64)
                    .map_err(|e| format!("Invalid base64 blob parameter: {e}"))?;
                Ok(SqlVal::Blob(bytes))
            } else {
                Ok(SqlVal::Text(value.to_string()))
            }
        }
        JsonValue::Array(_) => Ok(SqlVal::Text(value.to_string())),
    }
}

fn sql_ref_to_json(val: ValueRef<'_>) -> JsonValue {
    match val {
        ValueRef::Null => JsonValue::Null,
        ValueRef::Integer(i) => JsonValue::from(i),
        ValueRef::Real(f) => JsonValue::from(f),
        ValueRef::Text(bytes) => JsonValue::String(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(bytes) => {
            let mut obj = Map::new();
            obj.insert(
                BLOB_ENVELOPE_KEY.to_string(),
                JsonValue::String(BASE64.encode(bytes)),
            );
            JsonValue::Object(obj)
        }
    }
}

fn bind_params(params: &[JsonValue]) -> Result<Vec<SqlVal>, String> {
    params.iter().map(json_to_sql).collect()
}

pub fn exec_sync(conn_arc: &Arc<Mutex<Connection>>, sql: &str) -> Result<(), String> {
    let conn = conn_arc
        .lock()
        .map_err(|_| "SQLite mutex poisoned".to_string())?;
    conn.execute_batch(sql)
        .map_err(|e| format!("SQLite exec error: {e}"))
}

pub fn run_sync(
    conn_arc: &Arc<Mutex<Connection>>,
    sql: &str,
    params: &[JsonValue],
) -> Result<SqlRunResponse, String> {
    let bound = bind_params(params)?;
    let conn = conn_arc
        .lock()
        .map_err(|_| "SQLite mutex poisoned".to_string())?;
    let changes = conn
        .execute(sql, params_from_iter(bound))
        .map_err(|e| format!("SQLite run error: {e}"))?;
    let last_insert_rowid = conn.last_insert_rowid();
    Ok(SqlRunResponse {
        changes,
        last_insert_rowid,
    })
}

pub fn query_sync(
    conn_arc: &Arc<Mutex<Connection>>,
    sql: &str,
    params: &[JsonValue],
) -> Result<Vec<Map<String, JsonValue>>, String> {
    let bound = bind_params(params)?;
    let conn = conn_arc
        .lock()
        .map_err(|_| "SQLite mutex poisoned".to_string())?;
    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| format!("SQLite prepare error: {e}"))?;
    let col_names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();

    let rows_iter = stmt
        .query_map(params_from_iter(bound), |row| {
            let mut map = Map::with_capacity(col_names.len());
            for (idx, name) in col_names.iter().enumerate() {
                let raw = row.get_ref(idx)?;
                map.insert(name.clone(), sql_ref_to_json(raw));
            }
            Ok(map)
        })
        .map_err(|e| format!("SQLite query error: {e}"))?;

    let mut results = Vec::new();
    for row in rows_iter {
        results.push(row.map_err(|e| format!("SQLite row decode error: {e}"))?);
    }
    Ok(results)
}

#[tauri::command]
pub async fn nexus_sql_exec(state: State<'_, NexusDbState>, sql: String) -> Result<(), String> {
    let conn = state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || exec_sync(&conn, &sql))
        .await
        .map_err(|e| format!("SQLite worker join error: {e}"))?
}

#[tauri::command]
pub async fn nexus_sql_run(
    state: State<'_, NexusDbState>,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<SqlRunResponse, String> {
    let conn = state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || run_sync(&conn, &sql, &params))
        .await
        .map_err(|e| format!("SQLite worker join error: {e}"))?
}

#[tauri::command]
pub async fn nexus_sql_query(
    state: State<'_, NexusDbState>,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<Vec<Map<String, JsonValue>>, String> {
    let conn = state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || query_sync(&conn, &sql, &params))
        .await
        .map_err(|e| format!("SQLite worker join error: {e}"))?
}

#[tauri::command]
pub async fn nexus_sql_tx_begin(state: State<'_, NexusDbState>) -> Result<(), String> {
    let conn = state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || exec_sync(&conn, "BEGIN IMMEDIATE"))
        .await
        .map_err(|e| format!("SQLite worker join error: {e}"))?
}

#[tauri::command]
pub async fn nexus_sql_tx_commit(state: State<'_, NexusDbState>) -> Result<(), String> {
    let conn = state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || exec_sync(&conn, "COMMIT"))
        .await
        .map_err(|e| format!("SQLite worker join error: {e}"))?
}

#[tauri::command]
pub async fn nexus_sql_tx_rollback(state: State<'_, NexusDbState>) -> Result<(), String> {
    let conn = state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || exec_sync(&conn, "ROLLBACK"))
        .await
        .map_err(|e| format!("SQLite worker join error: {e}"))?
}

#[tauri::command]
pub async fn nexus_sql_diagnostics(
    state: State<'_, NexusDbState>,
) -> Result<SqlDiagnostics, String> {
    let conn_arc = state.conn.clone();
    let db_path = state.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = conn_arc
            .lock()
            .map_err(|_| "SQLite mutex poisoned".to_string())?;
        let sqlite_version: String = conn
            .query_row("SELECT sqlite_version()", [], |row| row.get(0))
            .map_err(|e| format!("Failed to query sqlite_version: {e}"))?;
        let fts5_enabled = check_fts5(&conn);
        let db_size_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        Ok(SqlDiagnostics {
            sqlite_version,
            fts5_enabled,
            db_path: db_path.to_string_lossy().into_owned(),
            db_size_bytes,
        })
    })
    .await
    .map_err(|e| format!("SQLite worker join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn verifies_fts5_and_parameterized_crud() {
        let state = NexusDbState::open_in_memory().expect("in-memory db");
        exec_sync(
            &state.conn,
            "CREATE TABLE docs (id TEXT PRIMARY KEY, body TEXT NOT NULL, blob_col BLOB);
             CREATE VIRTUAL TABLE docs_fts USING fts5(id UNINDEXED, body, tokenize='porter unicode61');",
        )
        .expect("create schema");

        let blob_param = json!({ BLOB_ENVELOPE_KEY: BASE64.encode([1u8, 2, 3, 4]) });
        let res = run_sync(
            &state.conn,
            "INSERT INTO docs (id, body, blob_col) VALUES (?, ?, ?)",
            &[json!("doc-1"), json!("Running local FTS5 indexing"), blob_param],
        )
        .expect("insert doc");
        assert_eq!(res.changes, 1);

        run_sync(
            &state.conn,
            "INSERT INTO docs_fts (id, body) VALUES (?, ?)",
            &[json!("doc-1"), json!("Running local FTS5 indexing")],
        )
        .expect("insert fts");

        // Stemming check ("run" matches "Running" via porter tokenizer)
        let matches = query_sync(
            &state.conn,
            "SELECT id FROM docs_fts WHERE docs_fts MATCH ?",
            &[json!("run")],
        )
        .expect("fts query");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].get("id"), Some(&json!("doc-1")));

        // Verify BLOB round-trip envelope
        let rows = query_sync(&state.conn, "SELECT blob_col FROM docs WHERE id = ?", &[json!("doc-1")])
            .expect("select blob");
        let b64 = rows[0]
            .get("blob_col")
            .and_then(|v| v.get(BLOB_ENVELOPE_KEY))
            .and_then(|v| v.as_str())
            .expect("blob envelope");
        assert_eq!(BASE64.decode(b64).expect("decode b64"), vec![1u8, 2, 3, 4]);
    }

    #[test]
    fn verifies_acid_transaction_commit_and_rollback() {
        let state = NexusDbState::open_in_memory().expect("in-memory db");
        exec_sync(
            &state.conn,
            "CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);",
        )
        .expect("create table");

        // Committed transaction
        exec_sync(&state.conn, "BEGIN IMMEDIATE").expect("begin 1");
        run_sync(
            &state.conn,
            "INSERT INTO kv (k, v) VALUES (?, ?)",
            &[json!("committed"), json!("yes")],
        )
        .expect("insert 1");
        exec_sync(&state.conn, "COMMIT").expect("commit 1");

        // Rolled back transaction
        exec_sync(&state.conn, "BEGIN IMMEDIATE").expect("begin 2");
        run_sync(
            &state.conn,
            "INSERT INTO kv (k, v) VALUES (?, ?)",
            &[json!("rolled_back"), json!("no")],
        )
        .expect("insert 2");
        exec_sync(&state.conn, "ROLLBACK").expect("rollback 2");

        let rows = query_sync(&state.conn, "SELECT k FROM kv ORDER BY k", &[]).expect("select");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get("k"), Some(&json!("committed")));
    }
}
