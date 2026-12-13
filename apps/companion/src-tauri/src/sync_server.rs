use crate::db::NexusDbState;
use crate::secrets::NexusSecretsState;
use crate::sync_crypto::{
    decrypt_and_verify_sync_envelope, encrypt_sync_envelope, generate_device_sync_keypair,
    sign_pairing_proof, verify_pairing_proof, DeviceSyncKeypair, EncryptedSyncEnvelope,
};
use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as BASE64URL, Engine as _};
use chrono::{SecondsFormat, Utc};
use rand::Rng;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, State as TauriState};

pub const DEFAULT_SYNC_PORT: u16 = 48192;
pub const MAX_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;
const SECRET_KEY_DEVICE_ID: &str = "companion.device_id.v1";
const SECRET_KEY_KEYPAIR: &str = "sync.keypair_json";

#[derive(Clone, Debug)]
struct PairingSession {
    token: String,
    expires_at_ms: u64,
}

#[derive(Clone)]
pub struct SyncServerState {
    pub db: NexusDbState,
    pub app: AppHandle,
    pub attachments_dir: PathBuf,
    pub device_id: String,
    pub device_name: String,
    pub keypair: DeviceSyncKeypair,
    pub port: u16,
    pub server_running: Arc<AtomicBool>,
    pub server_enabled: Arc<AtomicBool>,
    pairing: Arc<Mutex<Option<PairingSession>>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncServerStatus {
    pub running: bool,
    pub enabled: bool,
    pub port: u16,
    pub ip: String,
    pub device_id: String,
    pub device_name: String,
    pub ed25519_pub_b64: String,
    pub x25519_pub_b64: String,
    pub pairing_active: bool,
    pub pairing_token: Option<String>,
    pub pairing_expires_at_ms: Option<u64>,
    pub pairing_uri: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    token: String,
    device_id: String,
    name: String,
    platform: String,
    ed25519_pub_b64: String,
    x25519_pub_b64: String,
    proof_b64: String,
    #[serde(default)]
    is_primary: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PairResponse {
    ok: bool,
    device_id: String,
    name: String,
    platform: String,
    ed25519_pub_b64: String,
    x25519_pub_b64: String,
    proof_b64: String,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
struct SyncChangeWire {
    hlc: String,
    device_id: String,
    entity_table: String,
    entity_id: String,
    op: String,
    payload_json: String,
    #[serde(default)]
    created_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExchangeRequestPayload {
    peer_last_received_hlc: Option<String>,
    #[serde(default)]
    changes: Vec<SyncChangeWire>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExchangeResponsePayload {
    changes: Vec<SyncChangeWire>,
    applied_count: usize,
    conflicts_count: usize,
    highest_remote_hlc: Option<String>,
    server_time_ms: u64,
}

fn now_ms() -> u64 {
    Utc::now().timestamp_millis().max(0) as u64
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn detect_lan_ip() -> String {
    match local_ip_address::local_ip() {
        Ok(ip) => ip.to_string(),
        Err(_) => "127.0.0.1".to_string(),
    }
}

fn generate_id(prefix: &str) -> String {
    let mut rng = rand::thread_rng();
    let r1: u64 = rng.gen();
    let r2: u32 = rng.gen();
    format!("{prefix}_{:013x}_{:016x}{:08x}", now_ms(), r1, r2)
}

fn url_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn build_pairing_uri(
    ip: &str,
    port: u16,
    device_id: &str,
    name: &str,
    ed_pub_b64: &str,
    x_pub_b64: &str,
    token: &str,
) -> Option<String> {
    use base64::engine::general_purpose::STANDARD as BASE64;
    let ed_bytes = BASE64.decode(ed_pub_b64).ok()?;
    let x_bytes = BASE64.decode(x_pub_b64).ok()?;
    let ed_url = BASE64URL.encode(ed_bytes);
    let x_url = BASE64URL.encode(x_bytes);
    Some(format!(
        "nexus://pair?v=1&ip={}&port={}&id={}&name={}&ed={}&x={}&tok={}",
        url_encode_component(ip),
        port,
        url_encode_component(device_id),
        url_encode_component(name),
        ed_url,
        x_url,
        token
    ))
}

impl SyncServerState {
    pub fn init(
        app: AppHandle,
        db: NexusDbState,
        secrets: &NexusSecretsState,
        app_data_dir: PathBuf,
    ) -> Result<Self, String> {
        let attachments_dir = app_data_dir.join("sync_attachments");
        std::fs::create_dir_all(&attachments_dir)
            .map_err(|e| format!("Failed to create sync_attachments dir: {e}"))?;

        let device_id = match secrets.get(SECRET_KEY_DEVICE_ID)? {
            Some(id) if !id.trim().is_empty() => id,
            _ => {
                let fresh = generate_id("dev_win");
                secrets.set(SECRET_KEY_DEVICE_ID.to_string(), fresh.clone())?;
                fresh
            }
        };

        let keypair: DeviceSyncKeypair = match secrets.get(SECRET_KEY_KEYPAIR)? {
            Some(raw) => match serde_json::from_str(&raw) {
                Ok(kp) => kp,
                Err(_) => {
                    let kp = generate_device_sync_keypair();
                    secrets.set(
                        SECRET_KEY_KEYPAIR.to_string(),
                        serde_json::to_string(&kp).map_err(|e| e.to_string())?,
                    )?;
                    kp
                }
            },
            None => {
                let kp = generate_device_sync_keypair();
                secrets.set(
                    SECRET_KEY_KEYPAIR.to_string(),
                    serde_json::to_string(&kp).map_err(|e| e.to_string())?,
                )?;
                kp
            }
        };

        let host = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "Windows".to_string());
        let device_name = format!("NEXUS ({host})");

        Ok(Self {
            db,
            app,
            attachments_dir,
            device_id,
            device_name,
            keypair,
            port: DEFAULT_SYNC_PORT,
            server_running: Arc::new(AtomicBool::new(false)),
            server_enabled: Arc::new(AtomicBool::new(true)),
            pairing: Arc::new(Mutex::new(None)),
        })
    }

    pub fn get_status(&self) -> SyncServerStatus {
        let ip = detect_lan_ip();
        let now = now_ms();
        let active_session = {
            let mut guard = self.pairing.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(s) = guard.as_ref() {
                if s.expires_at_ms > now {
                    Some(s.clone())
                } else {
                    *guard = None;
                    None
                }
            } else {
                None
            }
        };

        let (pairing_active, pairing_token, pairing_expires_at_ms, pairing_uri) =
            match active_session {
                Some(s) => {
                    let uri = build_pairing_uri(
                        &ip,
                        self.port,
                        &self.device_id,
                        &self.device_name,
                        &self.keypair.ed25519_pub_b64,
                        &self.keypair.x25519_pub_b64,
                        &s.token,
                    );
                    (true, Some(s.token), Some(s.expires_at_ms), uri)
                }
                None => (false, None, None, None),
            };

        SyncServerStatus {
            running: self.server_running.load(Ordering::Relaxed),
            enabled: self.server_enabled.load(Ordering::Relaxed),
            port: self.port,
            ip,
            device_id: self.device_id.clone(),
            device_name: self.device_name.clone(),
            ed25519_pub_b64: self.keypair.ed25519_pub_b64.clone(),
            x25519_pub_b64: self.keypair.x25519_pub_b64.clone(),
            pairing_active,
            pairing_token,
            pairing_expires_at_ms,
            pairing_uri,
        }
    }

    pub fn start_pairing(&self) -> SyncServerStatus {
        let mut rng = rand::thread_rng();
        let pin: u32 = rng.gen_range(100_000..=999_999);
        let session = PairingSession {
            token: format!("{pin:06}"),
            expires_at_ms: now_ms() + 5 * 60 * 1000,
        };
        if let Ok(mut guard) = self.pairing.lock() {
            *guard = Some(session);
        }
        self.get_status()
    }

    pub fn stop_pairing(&self) -> SyncServerStatus {
        if let Ok(mut guard) = self.pairing.lock() {
            *guard = None;
        }
        self.get_status()
    }

    pub fn set_enabled(&self, enabled: bool) -> SyncServerStatus {
        self.server_enabled.store(enabled, Ordering::Relaxed);
        if !enabled {
            let _ = self.stop_pairing();
        }
        self.get_status()
    }

    pub fn spawn_server(self) {
        tauri::async_runtime::spawn(async move {
            let bind_addr = format!("0.0.0.0:{}", self.port);
            let listener = match tokio::net::TcpListener::bind(&bind_addr).await {
                Ok(l) => {
                    self.server_running.store(true, Ordering::Relaxed);
                    l
                }
                Err(_) => {
                    self.server_running.store(false, Ordering::Relaxed);
                    return;
                }
            };

            let app = Router::new()
                .route("/sync/v1/health", get(handle_health))
                .route("/sync/v1/pair", post(handle_pair))
                .route("/sync/v1/exchange", post(handle_exchange))
                .route(
                    "/sync/v1/attachments/{sha256}",
                    post(handle_upload_attachment).get(handle_download_attachment),
                )
                .layer(DefaultBodyLimit::max(MAX_ATTACHMENT_BYTES + 1024 * 1024))
                .with_state(self.clone());

            let _ = axum::serve(listener, app).await;
            self.server_running.store(false, Ordering::Relaxed);
        });
    }
}

async fn handle_health(State(state): State<SyncServerState>) -> (StatusCode, Json<JsonValue>) {
    if !state.server_enabled.load(Ordering::Relaxed) {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "error": "LAN sync server is paused on desktop" })),
        );
    }
    let status = state.get_status();
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "protocolVersion": "nexus-lan-v1",
            "deviceId": status.device_id,
            "deviceName": status.device_name,
            "platform": "windows",
            "port": status.port,
            "pairingActive": status.pairing_active,
        })),
    )
}

async fn handle_pair(
    State(state): State<SyncServerState>,
    Json(req): Json<PairRequest>,
) -> Result<Json<PairResponse>, (StatusCode, Json<JsonValue>)> {
    if !state.server_enabled.load(Ordering::Relaxed) {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "LAN sync server is paused" })),
        ));
    }

    let now = now_ms();
    let valid_token = {
        let mut guard = state.pairing.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some(s) if s.expires_at_ms > now && s.token == req.token.trim() => {
                let tok = s.token.clone();
                *guard = None; // Single-use PIN consumed
                Some(tok)
            }
            _ => None,
        }
    };

    let Some(token) = valid_token else {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Invalid or expired pairing PIN" })),
        ));
    };

    if !verify_pairing_proof(
        &req.device_id,
        &token,
        &req.x25519_pub_b64,
        &req.ed25519_pub_b64,
        &req.proof_b64,
    ) {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Invalid Ed25519 pairing signature" })),
        ));
    }

    let iso = now_iso();
    {
        let conn = state.db.conn.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Database lock failed" })),
            )
        })?;

        let is_primary = if req.is_primary || req.platform == "android" {
            1i64
        } else {
            0i64
        };
        conn.execute(
            "INSERT INTO devices (
                id, name, platform, public_key, ed25519_pub_b64, x25519_pub_b64,
                is_primary, trusted, revoked_at, last_seen_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, 1, NULL, ?7, ?7, ?7)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                platform = excluded.platform,
                public_key = excluded.public_key,
                ed25519_pub_b64 = excluded.ed25519_pub_b64,
                x25519_pub_b64 = excluded.x25519_pub_b64,
                is_primary = excluded.is_primary,
                trusted = 1,
                revoked_at = NULL,
                last_seen_at = excluded.last_seen_at,
                updated_at = excluded.updated_at",
            params![
                req.device_id,
                req.name,
                req.platform,
                req.ed25519_pub_b64,
                req.x25519_pub_b64,
                is_primary,
                iso
            ],
        )
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to save paired device: {e}") })),
            )
        })?;
    }

    let server_proof = sign_pairing_proof(
        &state.device_id,
        &token,
        &state.keypair.x25519_pub_b64,
        &state.keypair.ed25519_priv_b64,
    )
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;

    let _ = state.app.emit("nexus://data-changed", "pair");

    Ok(Json(PairResponse {
        ok: true,
        device_id: state.device_id.clone(),
        name: state.device_name.clone(),
        platform: "windows".to_string(),
        ed25519_pub_b64: state.keypair.ed25519_pub_b64.clone(),
        x25519_pub_b64: state.keypair.x25519_pub_b64.clone(),
        proof_b64: server_proof,
    }))
}

struct TrustedPeer {
    id: String,
    name: String,
    ed25519_pub_b64: String,
    x25519_pub_b64: String,
    last_sent_hlc: Option<String>,
}

fn load_trusted_peer(conn: &Connection, device_id: &str) -> Result<Option<TrustedPeer>, String> {
    conn.query_row(
        "SELECT id, name, ed25519_pub_b64, x25519_pub_b64, last_sent_hlc
         FROM devices
         WHERE id = ?1 AND trusted = 1 AND revoked_at IS NULL",
        params![device_id],
        |row| {
            Ok(TrustedPeer {
                id: row.get(0)?,
                name: row.get(1)?,
                ed25519_pub_b64: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                x25519_pub_b64: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                last_sent_hlc: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(|e| format!("Failed to query peer device: {e}"))
}

fn refresh_item_fts_sync(conn: &Connection, item_id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM items_fts WHERE item_id = ?1", params![item_id])
        .map_err(|e| e.to_string())?;
    let row: Option<(String, String, String, Option<String>)> = conn
        .query_row(
            "SELECT title, body_md, extracted_text, deleted_at FROM items WHERE id = ?1",
            params![item_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((title, body_md, extracted_text, deleted_at)) = row {
        if deleted_at.is_none() {
            let mut stmt = conn
                .prepare(
                    "SELECT t.name FROM tags t
                     INNER JOIN item_tags it ON it.tag_id = t.id
                     WHERE it.item_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let tags: Vec<String> = stmt
                .query_map(params![item_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            conn.execute(
                "INSERT INTO items_fts (item_id, title, body_md, extracted_text, tags_flat)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![item_id, title, body_md, extracted_text, tags.join(" ")],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn ensure_conflict_tag_sync(conn: &Connection, item_id: &str, now: &str) -> Result<(), String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM tags WHERE name = 'sync-conflict'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let tag_id = match existing {
        Some(id) => id,
        None => {
            let id = generate_id("tag");
            conn.execute(
                "INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?1, 'sync-conflict', ?2)",
                params![id, now],
            )
            .map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT id FROM tags WHERE name = 'sync-conflict'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?
        }
    };
    conn.execute(
        "INSERT OR IGNORE INTO item_tags (item_id, tag_id, origin, created_at)
         VALUES (?1, ?2, 'rule', ?3)",
        params![item_id, tag_id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn json_str<'a>(v: &'a JsonValue, key: &str, fallback: &'a str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| fallback.to_string())
}

fn json_opt_str(v: &JsonValue, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn json_bool_int(v: &JsonValue, key: &str) -> i64 {
    match v.get(key) {
        Some(JsonValue::Bool(true)) => 1,
        Some(JsonValue::Number(n)) if n.as_i64() == Some(1) => 1,
        _ => 0,
    }
}

async fn handle_exchange(
    State(state): State<SyncServerState>,
    Json(envelope): Json<EncryptedSyncEnvelope>,
) -> Result<Json<EncryptedSyncEnvelope>, (StatusCode, Json<JsonValue>)> {
    if !state.server_enabled.load(Ordering::Relaxed) {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "LAN sync server is paused" })),
        ));
    }

    let peer = {
        let conn = state.db.conn.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Database lock failed" })),
            )
        })?;
        load_trusted_peer(&conn, &envelope.sender_device_id).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e })),
            )
        })?
    };

    let Some(peer) = peer else {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Unknown or revoked peer device" })),
        ));
    };

    let plaintext = decrypt_and_verify_sync_envelope(
        &envelope,
        &state.keypair.x25519_priv_b64,
        &peer.ed25519_pub_b64,
        &peer.x25519_pub_b64,
        now_ms(),
    )
    .map_err(|e| (StatusCode::UNAUTHORIZED, Json(json!({ "error": e }))))?;

    let req_payload: ExchangeRequestPayload = serde_json::from_slice(&plaintext).map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid decrypted sync payload: {e}") })),
        )
    })?;

    let started_at = now_iso();
    let (outbound_changes, applied_count, conflicts_count, highest_remote_hlc) = {
        let conn = state.db.conn.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Database lock failed" })),
            )
        })?;

        conn.execute_batch("BEGIN IMMEDIATE;").map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e.to_string() })),
            )
        })?;

        let tx_res = (|| -> Result<(Vec<SyncChangeWire>, usize, usize, Option<String>), String> {
            let mut sorted = req_payload.changes;
            sorted.sort_by(|a, b| a.hlc.cmp(&b.hlc));

            let mut applied = 0usize;
            let mut conflicts = 0usize;
            let mut highest_hlc: Option<String> = None;
            let mut touched_items: HashSet<String> = HashSet::new();
            let now = now_iso();

            for change in sorted {
                if highest_hlc
                    .as_ref()
                    .map(|h| change.hlc > *h)
                    .unwrap_or(true)
                {
                    highest_hlc = Some(change.hlc.clone());
                }

                if change.device_id == state.device_id {
                    continue;
                }

                let exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM change_journal
                         WHERE hlc = ?1 AND device_id = ?2 AND entity_id = ?3",
                        params![change.hlc, change.device_id, change.entity_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if exists > 0 {
                    continue;
                }

                let Ok(payload): Result<JsonValue, _> = serde_json::from_str(&change.payload_json)
                else {
                    continue;
                };

                match change.entity_table.as_str() {
                    "contexts" => {
                        let id = json_str(&payload, "id", &change.entity_id);
                        let deleted_at = if change.op == "delete" {
                            Some(json_opt_str(&payload, "deleted_at").unwrap_or_else(|| now.clone()))
                        } else {
                            json_opt_str(&payload, "deleted_at")
                        };
                        conn.execute(
                            "INSERT INTO contexts (
                                id, name, slug, description, color_token, icon, status,
                                last_opened_at, created_at, updated_at, deleted_at
                             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                             ON CONFLICT(id) DO UPDATE SET
                                name = excluded.name,
                                slug = excluded.slug,
                                description = excluded.description,
                                color_token = excluded.color_token,
                                icon = excluded.icon,
                                status = excluded.status,
                                last_opened_at = COALESCE(excluded.last_opened_at, contexts.last_opened_at),
                                updated_at = excluded.updated_at,
                                deleted_at = excluded.deleted_at",
                            params![
                                id,
                                json_str(&payload, "name", "Synced Context"),
                                json_str(&payload, "slug", &format!("ctx-{}", &id[..id.len().min(8)])),
                                json_str(&payload, "description", ""),
                                json_str(&payload, "color_token", "#6366F1"),
                                json_opt_str(&payload, "icon"),
                                json_str(&payload, "status", "active"),
                                json_opt_str(&payload, "last_opened_at"),
                                json_str(&payload, "created_at", &now),
                                json_str(&payload, "updated_at", &now),
                                deleted_at
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    "tags" => {
                        let id = json_str(&payload, "id", &change.entity_id);
                        let name = json_str(&payload, "name", "");
                        if !name.is_empty() {
                            conn.execute(
                                "INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?1, ?2, ?3)",
                                params![id, name, json_str(&payload, "created_at", &now)],
                            )
                            .map_err(|e| e.to_string())?;
                        }
                    }
                    "items" => {
                        let id = json_str(&payload, "id", &change.entity_id);
                        let incoming_title = json_str(&payload, "title", "Untitled");
                        let incoming_body = json_str(&payload, "body_md", "");
                        let incoming_deleted_at = if change.op == "delete" {
                            Some(json_opt_str(&payload, "deleted_at").unwrap_or_else(|| now.clone()))
                        } else {
                            json_opt_str(&payload, "deleted_at")
                        };

                        let existing: Option<(String, String)> = conn
                            .query_row(
                                "SELECT type, body_md FROM items WHERE id = ?1",
                                params![id],
                                |r| Ok((r.get(0)?, r.get(1)?)),
                            )
                            .optional()
                            .map_err(|e| e.to_string())?;

                        let mut divergent = false;
                        if let Some((_, ref local_body)) = existing {
                            if change.op == "upsert"
                                && incoming_deleted_at.is_none()
                                && local_body != &incoming_body
                            {
                                let local_hlc: Option<String> = conn
                                    .query_row(
                                        "SELECT hlc FROM change_journal
                                         WHERE entity_table = 'items' AND entity_id = ?1 AND device_id = ?2
                                         ORDER BY hlc DESC, seq DESC LIMIT 1",
                                        params![id, state.device_id],
                                        |r| r.get(0),
                                    )
                                    .optional()
                                    .map_err(|e| e.to_string())?;
                                if let Some(lh) = local_hlc {
                                    let after_sent = peer
                                        .last_sent_hlc
                                        .as_ref()
                                        .map(|s| lh > *s)
                                        .unwrap_or(true);
                                    if after_sent {
                                        divergent = true;
                                    }
                                }
                            }
                        }

                        if divergent {
                            if let Some((existing_type, local_body)) = existing {
                                conflicts += 1;
                                // Windows adopts Android primary body_md on original item
                                conn.execute(
                                    "UPDATE items
                                     SET title = ?1, body_md = ?2, extracted_text = ?3, status = ?4,
                                         pinned = ?5, updated_at = ?6, deleted_at = NULL
                                     WHERE id = ?7",
                                    params![
                                        incoming_title,
                                        incoming_body,
                                        json_str(&payload, "extracted_text", ""),
                                        json_str(&payload, "status", "active"),
                                        json_bool_int(&payload, "pinned"),
                                        json_str(&payload, "updated_at", &now),
                                        id
                                    ],
                                )
                                .map_err(|e| e.to_string())?;

                                // Preserve Windows local edit as a linked [Conflict Copy] item
                                let conflict_id = generate_id("item_conf");
                                let conflict_title = format!("[Conflict Copy] {incoming_title}");
                                conn.execute(
                                    "INSERT INTO items (
                                        id, type, title, body_md, extracted_text, source_uri, source_app,
                                        mime_type, content_hash, status, pinned, created_at, updated_at, deleted_at
                                     ) VALUES (?1, ?2, ?3, ?4, '', NULL, ?5, NULL, NULL, 'inbox', 0, ?6, ?6, NULL)",
                                    params![
                                        conflict_id,
                                        existing_type,
                                        conflict_title,
                                        local_body,
                                        format!("sync-conflict:{}", peer.name),
                                        now
                                    ],
                                )
                                .map_err(|e| e.to_string())?;
                                ensure_conflict_tag_sync(&conn, &conflict_id, &now)?;

                                let edge_id = generate_id("edge_conf");
                                conn.execute(
                                    "INSERT INTO edges (
                                        id, from_id, to_id, relation_type, weight, created_by, created_at, deleted_at
                                     ) VALUES (?1, ?2, ?3, 'derived_from', 1.0, 'sync', ?4, NULL)",
                                    params![edge_id, conflict_id, id, now],
                                )
                                .map_err(|e| e.to_string())?;

                                touched_items.insert(id.clone());
                                touched_items.insert(conflict_id);
                            }
                        } else {
                            conn.execute(
                                "INSERT INTO items (
                                    id, type, title, body_md, extracted_text, source_uri, source_app,
                                    mime_type, content_hash, status, pinned, created_at, updated_at, deleted_at
                                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                                 ON CONFLICT(id) DO UPDATE SET
                                    type = excluded.type,
                                    title = excluded.title,
                                    body_md = excluded.body_md,
                                    extracted_text = excluded.extracted_text,
                                    source_uri = excluded.source_uri,
                                    source_app = excluded.source_app,
                                    mime_type = excluded.mime_type,
                                    content_hash = excluded.content_hash,
                                    status = excluded.status,
                                    pinned = excluded.pinned,
                                    updated_at = excluded.updated_at,
                                    deleted_at = excluded.deleted_at",
                                params![
                                    id,
                                    json_str(&payload, "type", "note"),
                                    incoming_title,
                                    incoming_body,
                                    json_str(&payload, "extracted_text", ""),
                                    json_opt_str(&payload, "source_uri"),
                                    json_opt_str(&payload, "source_app"),
                                    json_opt_str(&payload, "mime_type"),
                                    json_opt_str(&payload, "content_hash"),
                                    json_str(&payload, "status", "active"),
                                    json_bool_int(&payload, "pinned"),
                                    json_str(&payload, "created_at", &now),
                                    json_str(&payload, "updated_at", &now),
                                    incoming_deleted_at
                                ],
                            )
                            .map_err(|e| e.to_string())?;
                            touched_items.insert(id);
                        }
                    }
                    "item_tags" => {
                        let item_id = json_str(&payload, "item_id", "");
                        let tag_id = json_str(&payload, "tag_id", "");
                        if !item_id.is_empty() && !tag_id.is_empty() {
                            if let Some(tag_name) = json_opt_str(&payload, "tag_name") {
                                conn.execute(
                                    "INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?1, ?2, ?3)",
                                    params![tag_id, tag_name, now],
                                )
                                .map_err(|e| e.to_string())?;
                            }
                            if change.op == "delete" {
                                conn.execute(
                                    "DELETE FROM item_tags WHERE item_id = ?1 AND tag_id = ?2",
                                    params![item_id, tag_id],
                                )
                                .map_err(|e| e.to_string())?;
                            } else {
                                conn.execute(
                                    "INSERT OR IGNORE INTO item_tags (item_id, tag_id, origin, created_at)
                                     VALUES (?1, ?2, ?3, ?4)",
                                    params![
                                        item_id,
                                        tag_id,
                                        json_str(&payload, "origin", "user"),
                                        json_str(&payload, "created_at", &now)
                                    ],
                                )
                                .map_err(|e| e.to_string())?;
                            }
                            touched_items.insert(item_id);
                        }
                    }
                    "edges" => {
                        let id = json_str(&payload, "id", &change.entity_id);
                        let from_id = json_str(&payload, "from_id", "");
                        let to_id = json_str(&payload, "to_id", "");
                        if !from_id.is_empty() && !to_id.is_empty() {
                            let deleted_at = if change.op == "delete" {
                                Some(
                                    json_opt_str(&payload, "deleted_at")
                                        .unwrap_or_else(|| now.clone()),
                                )
                            } else {
                                json_opt_str(&payload, "deleted_at")
                            };
                            conn.execute(
                                "INSERT INTO edges (
                                    id, from_id, to_id, relation_type, weight, created_by, created_at, deleted_at
                                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                                 ON CONFLICT(id) DO UPDATE SET
                                    weight = excluded.weight,
                                    deleted_at = excluded.deleted_at",
                                params![
                                    id,
                                    from_id,
                                    to_id,
                                    json_str(&payload, "relation_type", "references"),
                                    payload
                                        .get("weight")
                                        .and_then(|v| v.as_f64())
                                        .unwrap_or(1.0),
                                    json_str(&payload, "created_by", "sync"),
                                    json_str(&payload, "created_at", &now),
                                    deleted_at
                                ],
                            )
                            .map_err(|e| e.to_string())?;
                        }
                    }
                    "ai_memories" => {
                        let id = json_str(&payload, "id", &change.entity_id);
                        let deleted_at = if change.op == "delete" {
                            Some(json_opt_str(&payload, "deleted_at").unwrap_or_else(|| now.clone()))
                        } else {
                            json_opt_str(&payload, "deleted_at")
                        };
                        conn.execute(
                            "INSERT INTO ai_memories (
                                id, category, content, tier, approval_status, confidence,
                                source_item_ids_json, pinned, created_at, updated_at, deleted_at
                             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                             ON CONFLICT(id) DO UPDATE SET
                                category = excluded.category,
                                content = excluded.content,
                                tier = excluded.tier,
                                approval_status = excluded.approval_status,
                                confidence = excluded.confidence,
                                source_item_ids_json = excluded.source_item_ids_json,
                                pinned = excluded.pinned,
                                updated_at = excluded.updated_at,
                                deleted_at = excluded.deleted_at",
                            params![
                                id,
                                json_str(&payload, "category", "general"),
                                json_str(&payload, "content", ""),
                                json_str(&payload, "tier", "explicit"),
                                json_str(&payload, "approval_status", "approved"),
                                payload
                                    .get("confidence")
                                    .and_then(|v| v.as_f64())
                                    .unwrap_or(1.0),
                                json_str(&payload, "source_item_ids_json", "[]"),
                                json_bool_int(&payload, "pinned"),
                                json_str(&payload, "created_at", &now),
                                json_str(&payload, "updated_at", &now),
                                deleted_at
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    "item_attachments" => {
                        let id = json_str(&payload, "id", &change.entity_id);
                        let item_id = json_str(&payload, "item_id", "");
                        if !item_id.is_empty() {
                            conn.execute(
                                "INSERT INTO item_attachments (
                                    id, item_id, local_path, saf_uri, byte_size, sha256,
                                    ocr_status, synced_mask, saf_last_modified, watched_folder_id, created_at
                                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10)
                                 ON CONFLICT(id) DO UPDATE SET
                                    byte_size = excluded.byte_size,
                                    sha256 = COALESCE(excluded.sha256, item_attachments.sha256),
                                    ocr_status = excluded.ocr_status",
                                params![
                                    id,
                                    item_id,
                                    json_opt_str(&payload, "local_path"),
                                    json_opt_str(&payload, "saf_uri"),
                                    payload
                                        .get("byte_size")
                                        .and_then(|v| v.as_i64())
                                        .unwrap_or(0),
                                    json_opt_str(&payload, "sha256"),
                                    json_str(&payload, "ocr_status", "none"),
                                    payload
                                        .get("synced_mask")
                                        .and_then(|v| v.as_i64())
                                        .unwrap_or(0),
                                    payload.get("saf_last_modified").and_then(|v| v.as_i64()),
                                    json_str(&payload, "created_at", &now)
                                ],
                            )
                            .map_err(|e| e.to_string())?;
                        }
                    }
                    _ => continue,
                }

                // Store remote entry preserving remote device_id so it is never echoed back
                conn.execute(
                    "INSERT INTO change_journal (hlc, device_id, entity_table, entity_id, op, payload_json, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        change.hlc,
                        change.device_id,
                        change.entity_table,
                        change.entity_id,
                        change.op,
                        change.payload_json,
                        change.created_at.unwrap_or_else(|| now.clone())
                    ],
                )
                .map_err(|e| e.to_string())?;

                applied += 1;
            }

            for item_id in touched_items {
                refresh_item_fts_sync(&conn, &item_id)?;
            }

            // Collect Windows outbound changes excluding peer's own entries
            let mut outbound: Vec<SyncChangeWire> = Vec::new();
            if let Some(ref since) = req_payload.peer_last_received_hlc {
                let mut stmt = conn
                    .prepare(
                        "SELECT hlc, device_id, entity_table, entity_id, op, payload_json, created_at
                         FROM change_journal
                         WHERE hlc > ?1 AND device_id != ?2
                         ORDER BY hlc ASC, seq ASC LIMIT 500",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![since, peer.id], |r| {
                        Ok(SyncChangeWire {
                            hlc: r.get(0)?,
                            device_id: r.get(1)?,
                            entity_table: r.get(2)?,
                            entity_id: r.get(3)?,
                            op: r.get(4)?,
                            payload_json: r.get(5)?,
                            created_at: r.get(6)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for row in rows.flatten() {
                    outbound.push(row);
                }
            } else {
                let mut stmt = conn
                    .prepare(
                        "SELECT hlc, device_id, entity_table, entity_id, op, payload_json, created_at
                         FROM change_journal
                         WHERE device_id != ?1
                         ORDER BY hlc ASC, seq ASC LIMIT 500",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![peer.id], |r| {
                        Ok(SyncChangeWire {
                            hlc: r.get(0)?,
                            device_id: r.get(1)?,
                            entity_table: r.get(2)?,
                            entity_id: r.get(3)?,
                            op: r.get(4)?,
                            payload_json: r.get(5)?,
                            created_at: r.get(6)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for row in rows.flatten() {
                    outbound.push(row);
                }
            }

            let new_sent_hlc = outbound.last().map(|c| c.hlc.clone());
            let finished_at = now_iso();
            conn.execute(
                "UPDATE devices
                 SET last_received_hlc = COALESCE(?1, last_received_hlc),
                     last_sent_hlc = COALESCE(?2, last_sent_hlc),
                     last_sync_at = ?3,
                     last_seen_at = ?3,
                     updated_at = ?3
                 WHERE id = ?4",
                params![highest_hlc, new_sent_hlc, finished_at, peer.id],
            )
            .map_err(|e| e.to_string())?;

            let run_id = generate_id("srun");
            conn.execute(
                "INSERT INTO sync_runs (
                    id, peer_device_id, direction, pushed_count, pulled_count,
                    conflicts_count, attachments_transferred, status, error_text, started_at, finished_at
                 ) VALUES (?1, ?2, 'bidirectional', ?3, ?4, ?5, 0, 'success', NULL, ?6, ?7)",
                params![
                    run_id,
                    peer.id,
                    outbound.len() as i64,
                    applied as i64,
                    conflicts as i64,
                    started_at,
                    finished_at
                ],
            )
            .map_err(|e| e.to_string())?;

            if applied > 0 || !outbound.is_empty() {
                let act_id = generate_id("act");
                let summary = format!(
                    "LAN sync with {}: pulled {}, pushed {}{}",
                    peer.name,
                    applied,
                    outbound.len(),
                    if conflicts > 0 {
                        format!(" ({conflicts} conflict copy)")
                    } else {
                        String::new()
                    }
                );
                conn.execute(
                    "INSERT INTO activity_log (id, event_type, device_id, summary, metadata_json, created_at)
                     VALUES (?1, 'sync.completed', ?2, ?3, ?4, ?5)",
                    params![
                        act_id,
                        state.device_id,
                        summary,
                        json!({
                            "peerDeviceId": peer.id,
                            "pulled": applied,
                            "pushed": outbound.len(),
                            "conflicts": conflicts
                        })
                        .to_string(),
                        finished_at
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            Ok((outbound, applied, conflicts, highest_hlc))
        })();

        match tx_res {
            Ok(val) => {
                conn.execute_batch("COMMIT;").map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": e.to_string() })),
                    )
                })?;
                val
            }
            Err(err_msg) => {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": err_msg })),
                ));
            }
        }
    };

    let resp_payload = ExchangeResponsePayload {
        changes: outbound_changes,
        applied_count,
        conflicts_count,
        highest_remote_hlc,
        server_time_ms: now_ms(),
    };
    let resp_bytes = serde_json::to_vec(&resp_payload).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        )
    })?;

    let resp_envelope = encrypt_sync_envelope(
        &state.device_id,
        &state.keypair.ed25519_priv_b64,
        &state.keypair.x25519_priv_b64,
        &peer.x25519_pub_b64,
        &resp_bytes,
        now_ms(),
    )
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;

    let _ = state.app.emit("nexus://data-changed", "sync");
    Ok(Json(resp_envelope))
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

async fn handle_upload_attachment(
    State(state): State<SyncServerState>,
    Path(sha256_hex): Path<String>,
    Json(envelope): Json<EncryptedSyncEnvelope>,
) -> Result<Json<JsonValue>, (StatusCode, Json<JsonValue>)> {
    if !is_valid_sha256_hex(&sha256_hex) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Invalid SHA-256 hex digest" })),
        ));
    }

    let peer = {
        let conn = state.db.conn.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Database lock failed" })),
            )
        })?;
        load_trusted_peer(&conn, &envelope.sender_device_id).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e })),
            )
        })?
    };

    let Some(peer) = peer else {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Unknown or revoked peer device" })),
        ));
    };

    let bytes = decrypt_and_verify_sync_envelope(
        &envelope,
        &state.keypair.x25519_priv_b64,
        &peer.ed25519_pub_b64,
        &peer.x25519_pub_b64,
        now_ms(),
    )
    .map_err(|e| (StatusCode::UNAUTHORIZED, Json(json!({ "error": e }))))?;

    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({ "error": "Attachment exceeds 25 MB limit" })),
        ));
    }

    let actual_hex = hex::encode(Sha256::digest(&bytes));
    if actual_hex.to_lowercase() != sha256_hex.to_lowercase() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "SHA-256 integrity mismatch" })),
        ));
    }

    let dest = state.attachments_dir.join(actual_hex.to_lowercase());
    std::fs::write(&dest, &bytes).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Failed to persist attachment: {e}") })),
        )
    })?;

    Ok(Json(json!({
        "ok": true,
        "sha256": actual_hex,
        "byteSize": bytes.len()
    })))
}

async fn handle_download_attachment(
    State(state): State<SyncServerState>,
    Path(sha256_hex): Path<String>,
    headers: HeaderMap,
) -> Result<Json<EncryptedSyncEnvelope>, (StatusCode, Json<JsonValue>)> {
    if !is_valid_sha256_hex(&sha256_hex) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Invalid SHA-256 hex digest" })),
        ));
    }

    let Some(device_id) = headers
        .get("x-nexus-device-id")
        .and_then(|v| v.to_str().ok())
    else {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing x-nexus-device-id header" })),
        ));
    };

    let peer = {
        let conn = state.db.conn.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Database lock failed" })),
            )
        })?;
        load_trusted_peer(&conn, device_id).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e })),
            )
        })?
    };

    let Some(peer) = peer else {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Unknown or revoked peer device" })),
        ));
    };

    let src = state.attachments_dir.join(sha256_hex.to_lowercase());
    if !src.exists() {
        return Err((
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Attachment not found on desktop" })),
        ));
    }

    let bytes = std::fs::read(&src).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Failed to read attachment: {e}") })),
        )
    })?;

    let envelope = encrypt_sync_envelope(
        &state.device_id,
        &state.keypair.ed25519_priv_b64,
        &state.keypair.x25519_priv_b64,
        &peer.x25519_pub_b64,
        &bytes,
        now_ms(),
    )
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;

    Ok(Json(envelope))
}

#[tauri::command]
pub fn nexus_sync_server_status(state: TauriState<'_, SyncServerState>) -> SyncServerStatus {
    state.get_status()
}

#[tauri::command]
pub fn nexus_sync_start_pairing(state: TauriState<'_, SyncServerState>) -> SyncServerStatus {
    state.start_pairing()
}

#[tauri::command]
pub fn nexus_sync_stop_pairing(state: TauriState<'_, SyncServerState>) -> SyncServerStatus {
    state.stop_pairing()
}

#[tauri::command]
pub fn nexus_sync_toggle_server(
    state: TauriState<'_, SyncServerState>,
    enabled: bool,
) -> SyncServerStatus {
    state.set_enabled(enabled)
}
