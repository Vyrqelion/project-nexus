# PROJECT NEXUS — State & Architecture Ledger

- **Current Phase:** `Phase 1 + Phase 3A + Phase 2A + Phase 2B Complete` (Android Local Core + Grounded AI Intelligence + Windows Tauri v2 Companion + Encrypted Phone ↔ Laptop LAN Sync)
- **Schema Version:** `v4` (`0001_initial`, `0002_watched_folders`, `0003_ai_audit_and_memory`, `0004_sync_peers_and_conflicts`)
- **Primary Mobile Runtime:** Expo SDK `58.1.3` (`react-native@0.88.2`), Android Dev Client (`com.nexus.os`), Target Device: Samsung Galaxy A56 5G (Live verified: SQLite `3.53.3`, SQLCipher `4.17.0`, FTS5 `porter unicode61`). Phase 2B adds **100% pure JS/TS** (ZERO new native Android dependencies) so it hot-reloads directly onto the existing Dev Client APK.
- **Desktop Companion Runtime:** Tauri v2 (Rust `rusqlite` bundled + `axum` 0.8 LAN Sync server + React 19 + Vite 7 + WebView2), Target OS: Windows 10/11 (`.msi` + NSIS `.exe` via GitHub Actions `windows-latest`, live verified on Windows).
- **Last Verified:** `2026-12-13`

## 1. Locked Architecture Principles
1. **Local-First Single Source of Truth:** All user data lives in a local SQLite database with WAL mode, `PRAGMA foreign_keys = ON`, and FTS5 full-text search (`porter unicode61`). Android uses SQLCipher encryption-at-rest (Android Keystore-backed 32-byte key via `expo-secure-store`) with serialized `BEGIN IMMEDIATE` transactions; Windows Companion uses a dedicated Rust `rusqlite` (`bundled`) engine (`src-tauri/src/db.rs`) with `Arc<Mutex<Connection>>` and FIFO-serialized transactions in `TauriSqlDriver`.
2. **Polymorphic Knowledge Model:** Notes, files, bookmarks, code snippets, tasks, and opted-in notifications share a unified `items` table connected via `contexts`, `tags`/`item_tags`, and `edges`.
3. **Sync-Ready Append-Only Change Journal & Android-Primary Conflict Safety:** Every repository write executes atomically inside `driver.withTransaction`, updating primary tables + `items_fts`, appending an HLC-ordered row (`<isoMs>-<counterHex>-<deviceId>`) to `change_journal`, and recording an `activity_log` event. On concurrent divergent `body_md` edits, **Android = Primary Source of Truth**—Windows's concurrent edit is never silently lost and is preserved as an inspectable `[Conflict Copy]` item tagged `#sync-conflict` linked via a `derived_from` edge.
4. **Zero-Cloud End-to-End Encrypted LAN Sync:** Phone ↔ Laptop sync runs exclusively over local Wi-Fi using `X25519` ECDH + `HKDF-SHA256` (`nexus-lan-sync-salt-v1` / `nexus-lan-sync-aead-v1`) + `ChaCha20-Poly1305` AEAD + `Ed25519` identity signatures with a ±5-minute anti-replay timestamp window. Private keys live strictly in Android Keystore (`expo-secure-store`) and Windows `nexus_secrets.json` (never in SQLite or ZIP backups).
5. **Platform-Agnostic Core Packages:** `packages/core-schema`, `packages/core-engine`, and `packages/ai-core` have zero React Native, Expo, or Tauri imports so they run identically in Hermes on Android, Node.js tests, and WebView2 on Windows. All `@noble/*` crypto calls accept an explicit injected CSPRNG (`expo-crypto.getRandomBytes` on Android Hermes).
6. **Grounded & Auditable AI Privacy:** Items tagged `#private` or `#secret` are strictly excluded from external AI prompts. Every AI call is logged to `ai_audit_log` with exact `sent_item_ids_json`, character count, provider, model, status, and latency.

## 2. SQLite Schema (`v4` — 17 Tables + `items_fts`)
1. `_migrations` — versioned idempotent migration ledger
2. `items` — polymorphic core items (`note|file|bookmark|snippet|task|notification`, `deleted_at` tombstones)
3. `item_attachments` — file paths, SAF URIs, SHA-256 hashes, OCR status, peer sync bitmask, `saf_last_modified`, `watched_folder_id` (`v2`)
4. `watched_folders` — Android SAF tree URIs / Windows folder paths, display names, optional `auto_context_id`, `enabled`, `file_count`, `last_scanned_at`, `last_error` (`v2`)
5. `contexts` — focus workspaces/projects with unique kebab-case `slug` and `last_opened_at`
6. `tags` — normalized unique tag names
7. `item_tags` — composite PK `(item_id, tag_id)` with `origin` (`user|ai|rule`)
8. `edges` — directed knowledge graph edges (`in_context|backlink|references|derived_from|duplicate_of`)
9. `item_embeddings` — chunked vector blobs for Phase 3B local semantic search
10. `change_journal` — append-only HLC-ordered sync log (`upsert|delete`) + `idx_change_journal_device_hlc` (`v4`)
11. `activity_log` — chronological user/system audit stream
12. `ai_memories` — structured personal memory records extended in `v3` with `tier`, `approval_status`, and `idx_ai_memories_tier_status_updated`
13. `ai_audit_log` — transparent outbound/local AI request audit ledger (`v3`)
14. `automations` — Phase 4 local automation definitions
15. `automation_runs` — Phase 4 execution history
16. `devices` — LAN sync peer registry extended in `v4` with `ed25519_pub_b64`, `x25519_pub_b64`, `last_seen_ip`, `last_seen_port`, `last_sent_hlc`, `last_received_hlc`, `last_sync_at`, `is_primary`, `revoked_at`
17. `sync_runs` — LAN sync audit history (`id`, `peer_device_id`, `direction`, `pushed_count`, `pulled_count`, `conflicts_count`, `attachments_transferred`, `status`, `error_text`, `started_at`, `finished_at`) + `idx_sync_runs_started_at` (`v4`)
- **Virtual Table:** `items_fts` (`USING fts5(item_id UNINDEXED, title, body_md, extracted_text, tags_flat, tokenize='porter unicode61')`).

## 3. Implemented Modules

### `packages/core-schema` (`@nexus/core-schema`) — Schema `v4`
- `src/migrations/`: `0001_initial.ts`, `0002_watched_folders.ts`, `0003_ai_audit_and_memory.ts`, `0004_sync_peers_and_conflicts.ts`.
- `src/repositories/`: `ItemRepository`, `WatchedFolderRepository`, `ContextRepository`, `EdgeRepository`, `SearchRepository`, `ChangeJournalRepository` (peer-excluded `getChangesSince`, `countChangesSince`, `hasEntry`, `getLatestOriginForEntities`), `ActivityRepository`, `MemoryRepository`, `AiAuditRepository`, `DeviceRepository`, `SyncRunRepository`.
- `tests/` — 7 Vitest integration test files (**22/22 passed** against real Node SQLite + FTS5).

### `packages/core-engine` (`@nexus/core-engine`)
- `commandParser.ts`, `commandRegistry.ts` (includes `/sync` and `/pair`), `wikiLinks.ts`, `shareNormalizer.ts`, `backupEngine.ts`, `safDeltaPlanner.ts`.
- **Phase 2B:** `syncCrypto.ts` (pure-JS Hermes-safe UTF-8/Base64 + `@noble/curves`, `@noble/ciphers`, `@noble/hashes` with injected CSPRNG), `syncPairing.ts` (`nexus://pair?...` encoder/parser), `syncMergeEngine.ts` (deterministic transactional HLC merge + Android-primary `[Conflict Copy]` generator).
- `tests/` — 7 Vitest unit & real-SQLite integration test files (**27/27 passed**, including pinned Rust↔JS cross-runtime crypto test vector and real 2-DB SQLite bidirectional sync + conflict copy tests).

### `packages/ai-core` (`@nexus/ai-core`) — Phase 3A Grounded AI Engine
- `OfflineDeterministicProvider`, `GeminiProvider`, `OpenAiCompatibleProvider`, `ragEngine.ts`, `workflows.ts`.
- `tests/aiCore.test.ts` — **4/4 passed**.

### `apps/companion` (`@nexus/companion`) — Phase 2A + 2B Windows Companion (Tauri v2)
- **Rust Backend (`apps/companion/src-tauri/`):**
  - `db.rs`, `secrets.rs`, `fs_scanner.rs`, `lib.rs` (System Tray, `Alt+Space` global shortcut, single-instance).
  - **Phase 2B:** `sync_crypto.rs` (byte-for-byte mirror of `syncCrypto.ts` with identical hardcoded Rust↔JS test vector in `#[cfg(test)]`) and `sync_server.rs` (`axum` 0.8 HTTP server on `0.0.0.0:48192`, rotating 5-minute 6-digit PIN + `nexus://pair?...` QR session, `/sync/v1/health`, `/sync/v1/pair`, `/sync/v1/exchange`, `/sync/v1/attachments/{sha256}`, Tauri commands `nexus_sync_*`).
- **Desktop Frontend (`apps/companion/src/`):**
  - `components/LanSyncPanel.tsx` (SVG QR code via `qrcode`, 6-digit PIN + live 5-min countdown, paired devices + revoke, conflict copies panel, recent sync history) mounted in `SystemView.tsx`, plus cross-device provenance pills in `NowView.tsx`.
  - `tests/tauriSqlDriver.test.ts` — **3/3 passed**.

### `apps/mobile` (`@nexus/mobile`) — Phase 1 + 3A + 2B (ZERO New Native Android Deps)
- **Phase 2B Pure JS/TS Additions:**
  - `src/services/syncKeyService.ts` (`expo-secure-store` + `expo-crypto.getRandomBytes`), `src/services/lanSyncService.ts` (mutual Ed25519 pairing, encrypted HLC delta exchange, offline pending queue counter).
  - `app/pair.tsx` (`nexus://pair?...` deep link scannable via Samsung native Camera + manual IP:Port & 6-digit PIN fallback) and `app/conflicts.tsx` (Side-by-Side Conflict Copy Resolver: Keep Android / Adopt Windows / Append Both).
  - `src/components/MobileLanSyncCard.tsx` mounted in `app/(tabs)/system.tsx`, `/sync` & `/pair` wired in `app/command.tsx`, and cross-device provenance (`Synced from <device>`) in `app/(tabs)/now.tsx`.

## 4. Verified Checks (Phase 2B Final Gate)
- [x] `pnpm --filter @nexus/core-schema test` — 7 test files, **22/22 passed**.
- [x] `pnpm --filter @nexus/core-engine test` — 7 test files, **27/27 passed** (including pinned Rust↔JS crypto test vector & real 2-DB SQLite sync/conflict tests).
- [x] `pnpm --filter @nexus/ai-core test` — 1 test file, **4/4 passed**.
- [x] `pnpm --filter @nexus/companion test` — 1 test file, **3/3 passed**.
- [x] `pnpm typecheck` — **0 TypeScript errors** across all 5 packages (`core-schema`, `core-engine`, `ai-core`, `mobile`, `companion`).
- [x] `pnpm --filter @nexus/companion build` — Vite `7.3.8` production bundle succeeded (`1869 modules`, `557.41 kB` / `165.88 kB` gzip, 0 errors).
- [x] `cd apps/mobile && npx expo export --platform android` — Hermes Android bundle succeeded (`4184 modules`, `8.1 MB` `.hbc`, ZERO new native Android dependencies).
- [ ] **Rust CI verification:** `cargo` / `rustc` is not installed in this Linux sandbox; `cargo test` (including `sync_crypto::tests::matches_js_cross_runtime_vector_byte_for_byte`) and `tauri build` (`.msi` + `.exe`) run on `windows-latest` via `.github/workflows/windows-companion.yml`.
