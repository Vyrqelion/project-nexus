# PROJECT NEXUS — State & Architecture Ledger

- **Current Phase:** `Phase 1 + Phase 3A + Phase 2A + Phase 2B + Phase 4A Complete` (Android Local Core + Grounded AI Intelligence + Windows Tauri v2 Companion + Encrypted Phone ↔ Laptop LAN Sync + Event-Driven Automation Engine)
- **Schema Version:** `v5` (`0001_initial`, `0002_watched_folders`, `0003_ai_audit_and_memory`, `0004_sync_peers_and_conflicts`, `0005_automation_engine`)
- **Primary Mobile Runtime:** Expo SDK `58.1.3` (`react-native@0.88.2`), Android Dev Client (`com.nexus.os`), Target Device: Samsung Galaxy A56 5G (Live verified: SQLite `3.53.3`, SQLCipher `4.17.0`, FTS5 `porter unicode61`). Phase 2B + Performance Pass + Phase 4A are **100% pure JS/TS** (ZERO new native Android dependencies) so everything hot-reloads directly onto the existing Dev Client APK.
- **Desktop Companion Runtime:** Tauri v2 (Rust `rusqlite` bundled + `axum` 0.8 LAN Sync server + React 19 + Vite 7 + WebView2), Target OS: Windows 10/11 (`.msi` + NSIS `.exe` via GitHub Actions `windows-latest`, ZERO new Rust crates in Phase 4A).
- **Remaining Native Milestone:** `Phase 4B` — Android `NotificationListenerService` Kotlin module (`nexus-notifications`), notification allowlists, and OTP regex redaction (requires next Android Dev Client APK rebuild).
- **Last Verified:** `2026-12-13`

## 1. Locked Architecture Principles
1. **Local-First Single Source of Truth:** All user data lives in a local SQLite database with WAL mode, `PRAGMA foreign_keys = ON`, and FTS5 full-text search (`porter unicode61`). Android uses SQLCipher encryption-at-rest (Android Keystore-backed 32-byte key via `expo-secure-store`) with serialized `BEGIN IMMEDIATE` transactions; Windows Companion uses a dedicated Rust `rusqlite` (`bundled`) engine (`src-tauri/src/db.rs`) with `Arc<Mutex<Connection>>` and FIFO-serialized transactions in `TauriSqlDriver`.
2. **Polymorphic Knowledge Model:** Notes, files, bookmarks, code snippets, tasks, and opted-in notifications share a unified `items` table connected via `contexts`, `tags`/`item_tags`, and `edges`.
3. **Sync-Ready Append-Only Change Journal & Android-Primary Conflict Safety:** Every repository write executes atomically inside `driver.withTransaction`, updating primary tables + `items_fts`, appending an HLC-ordered row (`<isoMs>-<counterHex>-<deviceId>`) to `change_journal`, and recording an `activity_log` event. On concurrent divergent `body_md` edits, **Android = Primary Source of Truth**—Windows's concurrent edit is never silently lost and is preserved as an inspectable `[Conflict Copy]` item tagged `#sync-conflict` linked via a `derived_from` edge.
4. **Zero-Cloud End-to-End Encrypted LAN Sync:** Phone ↔ Laptop sync runs exclusively over local Wi-Fi using `X25519` ECDH + `HKDF-SHA256` (`nexus-lan-sync-salt-v1` / `nexus-lan-sync-aead-v1`) + `ChaCha20-Poly1305` AEAD + `Ed25519` identity signatures with a ±5-minute anti-replay timestamp window. Private keys live strictly in Android Keystore (`expo-secure-store`) and Windows `nexus_secrets.json` (never in SQLite or ZIP backups).
5. **Safe, Undoable Event-Driven Automations (Phase 4A):** Automation rules are strictly Zod-validated, evaluate conditions with a 16 KB scan cap and safe regex isolation, block infinite recursion (`meta.origin === 'automation' || meta.depth >= 1`), pause risk-gated actions (`soft_delete_item`, `summarize_with_ai`, `trigger_lan_sync`) in an explicit Approval Queue, and record reverse-order `undo_payload_json` steps for safe actions. Rules sync across Phone ↔ Laptop via `change_journal`, while `automation_runs` stay strictly device-local.
6. **Platform-Agnostic Core Packages:** `packages/core-schema`, `packages/core-engine`, and `packages/ai-core` have zero React Native, Expo, or Tauri imports so they run identically in Hermes on Android, Node.js tests, and WebView2 on Windows.
7. **Grounded & Auditable AI Privacy:** Items tagged `#private` or `#secret` are strictly excluded from external AI prompts and AI automation actions. Every AI call is logged to `ai_audit_log`.

## 2. SQLite Schema (`v5` — 17 Tables + `items_fts`)
1. `_migrations` — versioned idempotent migration ledger (`v1`–`v5`)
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
14. `automations` — Phase 4A automation rule definitions extended in `v5` with `trigger_json`, `requires_approval`, `next_run_at`, `run_count`, `idx_automations_enabled_trigger`
15. `automation_runs` — Phase 4A device-local execution & approval ledger rebuilt in `v5` with `automation_name`, `trigger_event_type`, expanded `status` (`queued|running|awaiting_approval|succeeded|failed|skipped|rejected|undone`), `input_json`, `output_json`, `pending_step_index`, `pending_actions_json`, `undo_payload_json`, `error_text`, `duration_ms`
16. `devices` — LAN sync peer registry extended in `v4` with `ed25519_pub_b64`, `x25519_pub_b64`, `last_seen_ip`, `last_seen_port`, `last_sent_hlc`, `last_received_hlc`, `last_sync_at`, `is_primary`, `revoked_at`
17. `sync_runs` — LAN sync audit history (`v4`)
- **Virtual Table:** `items_fts` (`USING fts5(item_id UNINDEXED, title, body_md, extracted_text, tags_flat, tokenize='porter unicode61')`).

## 3. Implemented Modules

### `packages/core-schema` (`@nexus/core-schema`) — Schema `v5`
- `src/migrations/`: `0001_initial.ts` through `0005_automation_engine.ts`.
- `src/repositories/`: `ItemRepository` (with projected `listSummaries()`), `WatchedFolderRepository`, `ContextRepository` (with `getItemSummariesInContext()`), `EdgeRepository`, `SearchRepository`, `ChangeJournalRepository`, `ActivityRepository`, `MemoryRepository`, `AiAuditRepository`, `DeviceRepository`, `SyncRunRepository`, `AutomationRepository`, `AutomationRunRepository`.
- `tests/` — 8 Vitest integration test files (**25/25 passed** against real Node SQLite + FTS5).

### `packages/core-engine` (`@nexus/core-engine`)
- `commandParser.ts`, `commandRegistry.ts` (includes `/sync`, `/pair`, `/automations`), `wikiLinks.ts`, `shareNormalizer.ts`, `backupEngine.ts`, `safDeltaPlanner.ts`, `syncCrypto.ts`, `syncPairing.ts`, `syncMergeEngine.ts` (now also syncs `automations` upserts/deletes).
- **Phase 4A (`src/automations/`):** `schema.ts` (Zod schemas + 16 KB / regex-safe condition evaluator), `template.ts` (zero-`eval` `{{...}}` interpolation), `eventBus.ts` (`NexusEventBus` with recursion guard & async dispatch), `actionRegistry.ts` (7 safe undoable actions + 3 approval-gated actions), `runner.ts` (`AutomationRunner` with approval pause/resume, bounded 1-retry, and reverse-order Undo), `nlRuleBuilder.ts` (100% offline deterministic parser + optional Zod-validated AI enhancement with fallback), `templates.ts` (4 opt-in starter presets).
- `tests/` — 8 Vitest unit & real-SQLite integration test files (**33/33 passed**).

### `packages/ai-core` (`@nexus/ai-core`) — Phase 3A Grounded AI Engine
- `OfflineDeterministicProvider`, `GeminiProvider`, `OpenAiCompatibleProvider`, `ragEngine.ts`, `workflows.ts`.
- `tests/aiCore.test.ts` — **4/4 passed**.

### `apps/companion` (`@nexus/companion`) — Phase 2A + 2B + 4A Windows Companion (Tauri v2)
- **Rust Backend (`apps/companion/src-tauri/`):** `db.rs`, `secrets.rs`, `fs_scanner.rs`, `lib.rs`, `sync_crypto.rs`, `sync_server.rs` (ZERO new Rust crates in Phase 4A).
- **Desktop Frontend (`apps/companion/src/`):** Added `services/automationRuntime.ts`, `views/AutomationsView.tsx`, sidebar `Automations` link with live amber pending-approval badge, `/automations` in `CommandOverlay.tsx`, and `file.indexed` event emission in `windowsFolderService.ts`.
- `tests/tauriSqlDriver.test.ts` — **3/3 passed**.

### `apps/mobile` (`@nexus/mobile`) — Phase 1 + 3A + 2B + 4A (ZERO New Native Android Deps)
- **Phase 4A Pure JS/TS Additions:** `src/services/automationRuntime.ts`, `src/components/MobileAutomationsCard.tsx` (mounted in `System`), `app/automations.tsx` (`Rules` / `Approvals` / `Runs` with NL Builder, Rule Editor, Starter Templates, Approval Queue, and Undo), `/automations` wired in `app/command.tsx`, and live event emissions for `item.created`, `item.updated`, `share.received`, `file.indexed`, `sync.completed`, and foreground `schedule.tick` catch-up.

## 4. Verified Checks (Phase 4A Final Gate)
- [x] `pnpm --filter @nexus/core-schema test` — 8 test files, **25/25 passed**.
- [x] `pnpm --filter @nexus/core-engine test` — 8 test files, **33/33 passed** (including real-SQLite condition/regex/16 KB cap, recursion guard, approval queue, reverse-order undo, and NL builder tests).
- [x] `pnpm --filter @nexus/ai-core test` — 1 test file, **4/4 passed**.
- [x] `pnpm --filter @nexus/companion test` — 1 test file, **3/3 passed**.
- [x] `pnpm typecheck` — **0 TypeScript errors** across all 5 packages (`core-schema`, `core-engine`, `ai-core`, `mobile`, `companion`).
- [x] `pnpm --filter @nexus/companion build` — Vite `7.3.8` production bundle succeeded (`1881 modules`, `602.94 kB` / `176.28 kB` gzip, 0 errors).
- [x] `cd apps/mobile && npx expo export --platform android` — Hermes Android bundle succeeded (ZERO new native Android dependencies).
- [ ] **Rust CI verification:** `cargo` / `rustc` is not installed in this Linux sandbox; `cargo test` and `tauri build` run on `windows-latest` via `.github/workflows/windows-companion.yml` (zero Rust changes in Phase 4A).
