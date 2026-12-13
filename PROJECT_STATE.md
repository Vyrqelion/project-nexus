# PROJECT NEXUS — State & Architecture Ledger

- **Current Phase:** `Phase 1 UI Polish + Phase 3A + Phase 2A Complete` (Android Local Core + Grounded AI Intelligence & Personal Memory + Windows Tauri v2 Companion — Node, Vite & Hermes Bundles Verified)
- **Schema Version:** `v3` (`0001_initial`, `0002_watched_folders`, `0003_ai_audit_and_memory`)
- **Primary Mobile Runtime:** Expo SDK `58.1.3` (`react-native@0.88.2`), Android Dev Client (`com.nexus.os`), Target Device: Samsung Galaxy A56 5G (Live verified: SQLite `3.53.3`, SQLCipher `4.17.0`, FTS5 `porter unicode61`)
- **Desktop Companion Runtime:** Tauri v2 (Rust `rusqlite` bundled + React 19 + Vite 7 + WebView2), Target OS: Windows 10/11 (`.msi` + NSIS `.exe` via GitHub Actions `windows-latest`)
- **Last Verified:** `2026-12-13`

## 1. Locked Architecture Principles
1. **Local-First Single Source of Truth:** All user data lives in a local SQLite database with WAL mode, `PRAGMA foreign_keys = ON`, and FTS5 full-text search (`porter unicode61`). Android uses SQLCipher encryption-at-rest (Android Keystore-backed 32-byte key via `expo-secure-store`) with serialized `BEGIN IMMEDIATE` transactions; Windows Companion uses a dedicated Rust `rusqlite` (`bundled`) engine (`src-tauri/src/db.rs`) with `Arc<Mutex<Connection>>` and FIFO-serialized transactions in `TauriSqlDriver`.
2. **Polymorphic Knowledge Model:** Notes, files, bookmarks, code snippets, tasks, and opted-in notifications share a unified `items` table connected via `contexts`, `tags`/`item_tags`, and `edges`.
3. **Sync-Ready Append-Only Change Journal:** Every repository write executes atomically inside `driver.withTransaction`, updating primary tables + `items_fts`, appending an HLC-ordered row (`<isoMs>-<counterHex>-<deviceId>`) to `change_journal`, and recording an `activity_log` event.
4. **Platform-Agnostic Core Packages:** `packages/core-schema`, `packages/core-engine`, and `packages/ai-core` have zero React Native, Expo, or Tauri imports so they run identically in Hermes on Android, Node.js tests, and WebView2 on Windows.
5. **Zero Mock Data & Portable Ownership:** Every mobile and desktop screen renders real SQLite telemetry, counts, search snippets, backlinks, watched folder stats, AI audit logs, and personal memories. Portable ZIP backups export Markdown + YAML frontmatter + JSON + optional attachments and interoperate 100% between Android and Windows without ever exporting encryption keys or BYOK AI API keys.
6. **Grounded & Auditable AI Privacy:** Items tagged `#private` or `#secret` are strictly excluded from external AI prompts. Every AI call is logged to `ai_audit_log` with exact `sent_item_ids_json`, character count, provider, model, status, and latency. Hallucinated citations outside the retrieved candidate set are stripped before display. Proposed tasks, tags, and derived memories require explicit 1-tap user approval.

## 2. SQLite Schema (`v3` — 16 Tables + `items_fts`)
1. `_migrations` — versioned idempotent migration ledger
2. `items` — polymorphic core items (`note|file|bookmark|snippet|task|notification`, `deleted_at` tombstones)
3. `item_attachments` — file paths, SAF URIs, SHA-256 hashes, OCR status, peer sync bitmask, `saf_last_modified`, `watched_folder_id` (`v2`)
4. `watched_folders` — Android SAF tree URIs / Windows folder paths, display names, optional `auto_context_id`, `enabled`, `file_count`, `last_scanned_at`, `last_error` (`v2`)
5. `contexts` — focus workspaces/projects with unique kebab-case `slug` and `last_opened_at`
6. `tags` — normalized unique tag names
7. `item_tags` — composite PK `(item_id, tag_id)` with `origin` (`user|ai|rule`)
8. `edges` — directed knowledge graph edges (`in_context|backlink|references|derived_from|duplicate_of`)
9. `item_embeddings` — chunked vector blobs for Phase 3B local semantic search
10. `change_journal` — append-only HLC-ordered sync log (`upsert|delete`)
11. `activity_log` — chronological user/system audit stream
12. `ai_memories` — structured personal memory records extended in `v3` with `tier` (`explicit|derived`), `approval_status` (`approved|pending|rejected`), and `idx_ai_memories_tier_status_updated`
13. `ai_audit_log` — transparent outbound/local AI request audit ledger (`provider`, `model_id`, `task_type`, `prompt_preview`, `sent_item_ids_json`, `sent_char_count`, `status`, `error_text`, `latency_ms`, `created_at`) + `idx_ai_audit_log_created_at` (`v3`)
14. `automations` — Phase 4 local automation definitions
15. `automation_runs` — Phase 4 execution history
16. `devices` — Phase 2B LAN sync peer registry
- **Virtual Table:** `items_fts` (`USING fts5(item_id UNINDEXED, title, body_md, extracted_text, tags_flat, tokenize='porter unicode61')`) kept synchronized via SQLite triggers on `items` & `item_tags` plus explicit transactional `refreshItemFts`.

## 3. Implemented Modules

### Monorepo Root
- `pnpm-workspace.yaml`, `.npmrc` (`node-linker=hoisted`), `package.json` (includes `companion:dev`, `companion:tauri:dev`, `companion:build`, and `pnpm.overrides` pinning `react-native-worklets@0.13.2`), `tsconfig.base.json`, `.gitignore`, `PROJECT_STATE.md`.
- `.github/workflows/android-dev-apk.yml` (Android Dev Client APK) and `.github/workflows/windows-companion.yml` (Windows MSI + NSIS `.exe` Companion installers).

### `packages/core-schema` (`@nexus/core-schema`) — Schema `v3`
- `src/migrations/`: `0001_initial.ts`, `0002_watched_folders.ts`, `0003_ai_audit_and_memory.ts`.
- `src/repositories/`: `ItemRepository`, `WatchedFolderRepository`, `ContextRepository`, `EdgeRepository`, `SearchRepository`, `ChangeJournalRepository`, `ActivityRepository`, `MemoryRepository`, `AiAuditRepository`.
- `tests/` — 6 Vitest integration test files (20/20 passed against real Node SQLite `3.54.1` + FTS5).

### `packages/core-engine` (`@nexus/core-engine`)
- `commandParser.ts`, `commandRegistry.ts` (includes `/memory` and `/ai`), `wikiLinks.ts`, `shareNormalizer.ts`, `backupEngine.ts`, `safDeltaPlanner.ts`.
- `tests/` — 5 Vitest unit & real-SQLite integration test files (21/21 passed).

### `packages/ai-core` (`@nexus/ai-core`) — Phase 3A Grounded AI Engine
- `OfflineDeterministicProvider`, `GeminiProvider`, `OpenAiCompatibleProvider`, `ragEngine.ts` (`#private`/`#secret` filter + Hallucinated Citation Guard), `workflows.ts` (`askNexus`, `summarizeItem`, `summarizeContext`, `extractTasksAndTags`).
- `tests/aiCore.test.ts` — 4/4 passed.

### `apps/mobile` (`@nexus/mobile`) — Phase 1 UI Polish + Phase 3A Intelligence UX
- Android Dev Client with `modules/nexus-saf`, safe-area tab bar + floating Command Bar clearance, live `?` Ask NEXUS, Item/Context Summarize & Extract, Personal Memory Manager (`app/memory.tsx`), and Intelligence & Outbound Audit Settings.

### `apps/companion` (`@nexus/companion`) — Phase 2A Windows Companion (Tauri v2)
- **Rust Backend (`apps/companion/src-tauri/`):**
  - `db.rs` — Direct `rusqlite` (`bundled`) with WAL, `PRAGMA foreign_keys = ON`, `busy_timeout = 5000`, FTS5 verification, `spawn_blocking` commands, deterministic BLOB base64 envelope, and `#[cfg(test)]` Rust unit tests.
  - `lib.rs` — `tauri-plugin-single-instance`, `TrayIconBuilder` (`show_menu_on_left_click(false)`, no duplicate `tauri.conf.json` tray block), Close-to-Tray on `main`, hide-on-blur on `command`, conflict-safe global shortcut (`Alt+Space` -> `Ctrl+Shift+Space` fallback), custom shortcut persistence.
  - `secrets.rs` — Isolated app-local `nexus_secrets.json` store for BYOK API keys and companion `device_id`.
  - `fs_scanner.rs` — Local Windows directory scanner, streaming SHA-256 hashing (`sha2`), and bounded UTF-8 text extraction.
  - `tauri.conf.json`, `capabilities/default.json`, valid RGBA PNG + Windows ICO icons under `icons/`.
- **Desktop Frontend (`apps/companion/src/`):**
  - `db/tauriSqlDriver.ts` (FIFO transaction mutex + nested `SAVEPOINT`s + BLOB envelope), `db/browserFallbackDriver.ts`, `db/bootstrap.ts`.
  - `services/`: `companionAiService.ts`, `companionBackupService.ts` (100% interoperable with Android `.zip` backups), `windowsFolderService.ts`.
  - `windows/CommandOverlay.tsx` (Frameless Raycast-style `Alt+Space` overlay with full keyboard navigation, FTS5 snippets, `+` capture, `/` commands, and `?` Ask AI).
  - `views/`: `NowView.tsx`, `VaultView.tsx`, `ContextHubView.tsx`, `ItemEditorView.tsx` (split-pane Markdown + clickable `[[Wiki-Links]]`), `MemoryView.tsx`, `SystemView.tsx` (Diagnostics + Live FTS5 Check, Global Shortcut, Watched Folders, Portable Backup Interop, Intelligence & Outbound Audit, honest Phase 2B LAN Sync status).
  - `tests/tauriSqlDriver.test.ts` — 3/3 passed.

## 4. Verified Checks (Phase 2A Final Gate)
- [x] `pnpm --filter @nexus/core-schema test` — 6 test files, 20/20 passed.
- [x] `pnpm --filter @nexus/core-engine test` — 5 test files, 21/21 passed.
- [x] `pnpm --filter @nexus/ai-core test` — 1 test file, 4/4 passed.
- [x] `pnpm --filter @nexus/companion test` — 1 test file, 3/3 passed.
- [x] `pnpm typecheck` — 0 TypeScript errors across all 5 packages (`core-schema`, `core-engine`, `ai-core`, `mobile`, `companion`).
- [x] `pnpm --filter @nexus/companion build` — Vite `7.3.8` production bundle succeeded (`1793 modules`, `505.07 kB` / `147.50 kB` gzip, 0 errors).
- [x] `Cargo.toml`, `tauri.conf.json`, `capabilities/default.json`, and `.github/workflows/windows-companion.yml` parsed and syntax-validated.
- [ ] **Awaiting first `windows-latest` GitHub Actions run:** `cargo` / `rustc` is not installed in this Linux sandbox; `cargo test` and `tauri build` (`.msi` + `.exe`) will execute automatically on `windows-latest` via `.github/workflows/windows-companion.yml`.

## 5. Out of Scope (Upcoming Phases)
- **Phase 2B:** Encrypted Phone ↔ Laptop LAN Sync (mDNS, QR pairing, Ed25519/TLS 1.3, HLC Change Journal delta exchange, chunked file transfer).
- **Phase 3B:** Local semantic vector search (`item_embeddings`) & on-device ExecuTorch / OCR.
- **Phase 4:** `NotificationListenerService` & local rule automations (`automations`, `automation_runs`).
