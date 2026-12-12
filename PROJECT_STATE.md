# PROJECT NEXUS — State & Architecture Ledger

- **Current Phase:** `Phase 1 Complete` (`1A` + `1B-1` + `1B-2` + `1C` — Android Local Core, Node & Hermes Bundle Verified)
- **Schema Version:** `v2` (`0001_initial`, `0002_watched_folders`)
- **Primary Mobile Runtime:** Expo SDK `58.1.3` (`react-native@0.88.2`), Android Dev Client (`com.nexus.os`), Target Device: Samsung Galaxy A56 5G
- **Future Companion Target:** Windows Desktop (Tauri v2, sharing `@nexus/core-schema` and `@nexus/core-engine`)
- **Last Verified:** `2026-12-12`

## 1. Locked v2 Architecture Principles
1. **Local-First Single Source of Truth:** All user data lives in a local SQLite database with WAL mode, `PRAGMA foreign_keys = ON`, SQLCipher encryption-at-rest (Android Keystore-backed 32-byte key via `expo-secure-store`), and FTS5 full-text search (`porter unicode61`).
2. **Polymorphic Knowledge Model:** Notes, files, bookmarks, code snippets, tasks, and opted-in notifications share a unified `items` table connected via `contexts`, `tags`/`item_tags`, and `edges`.
3. **Sync-Ready Append-Only Change Journal:** Every repository write executes atomically inside `driver.withTransaction`, updating primary tables + `items_fts`, appending an HLC-ordered row (`<isoMs>-<counterHex>-<deviceId>`) to `change_journal`, and recording an `activity_log` event.
4. **Platform-Agnostic Core Packages:** Both `packages/core-schema` and `packages/core-engine` have zero React Native or Expo imports so they can be shared directly with Node.js tests and the future Windows Tauri companion.
5. **Zero Mock Data & Portable Ownership:** Every mobile screen renders real SQLite telemetry, counts, search snippets, backlinks, watched folder stats, and activity logs. Portable ZIP backups export Markdown + YAML frontmatter + JSON + optional attachments without ever exporting SQLCipher encryption keys.

## 2. SQLite Schema (`v2` — 15 Tables + `items_fts`)
1. `_migrations` — versioned idempotent migration ledger
2. `items` — polymorphic core items (`note|file|bookmark|snippet|task|notification`, `deleted_at` tombstones)
3. `item_attachments` — file paths, SAF URIs, SHA-256 hashes, OCR status, peer sync bitmask, `saf_last_modified`, `watched_folder_id` (added in `v2`)
4. `watched_folders` — Android SAF persisted tree URIs, display names, optional `auto_context_id`, `enabled`, `file_count`, `last_scanned_at`, `last_error` (added in `v2`)
5. `contexts` — focus workspaces/projects with unique kebab-case `slug` and `last_opened_at`
6. `tags` — normalized unique tag names
7. `item_tags` — composite PK `(item_id, tag_id)` with `origin` (`user|ai|rule`)
8. `edges` — directed knowledge graph edges (`in_context|backlink|references|derived_from|duplicate_of`)
9. `item_embeddings` — chunked vector blobs for Phase 3 local semantic search
10. `change_journal` — append-only HLC-ordered sync log (`upsert|delete`)
11. `activity_log` — chronological user/system audit stream
12. `ai_memories` — Phase 3 structured personal memory records
13. `automations` — Phase 4 local automation definitions
14. `automation_runs` — Phase 4 execution history
15. `devices` — Phase 2 LAN sync peer registry
- **Virtual Table:** `items_fts` (`USING fts5(item_id UNINDEXED, title, body_md, extracted_text, tags_flat, tokenize='porter unicode61')`) kept synchronized via SQLite triggers on `items` & `item_tags` plus explicit transactional `refreshItemFts`.

## 3. Implemented Modules

### Monorepo Root
- `pnpm-workspace.yaml`, `.npmrc` (`node-linker=hoisted`), `package.json`, `tsconfig.base.json`, `.gitignore`, `PROJECT_STATE.md`

### `packages/core-schema` (`@nexus/core-schema`) — Schema `v2`
- `src/driver.ts`, `src/ulid.ts`, `src/hlc.ts`, `src/types.ts`, `src/validators.ts`, `src/migrator.ts`
- `src/migrations/`: `0001_initial.ts`, `0002_watched_folders.ts`
- `src/repositories/`:
  - `ItemRepository` (core CRUD, tags, `findByContentHash`, `findByTitle`, `listByIds`, `upsertAttachment`, `getAttachmentsForItem`, `findBySafUri`, `listAttachmentsByWatchedFolder`, `updateExtractedText`, `count`)
  - `WatchedFolderRepository` (`create`, `list`, `getById`, `getByTreeUri`, `updateScanStats`, `setEnabled`, `setAutoContext`, `remove`)
  - `ContextRepository`, `EdgeRepository`, `SearchRepository`, `ChangeJournalRepository`, `ActivityRepository`
- `tests/` — 5 Vitest integration test files (18 tests) running against Node.js `node:sqlite` (`SQLite 3.54.1` + FTS5).

### `packages/core-engine` (`@nexus/core-engine`) — Phase 1B-1 + 1B-2 + 1C
- `src/commandParser.ts` — Discriminated union parser for `+`, `@`, `/`, `?`, and default search with inline filters.
- `src/commandRegistry.ts` — Built-in command registry (`/new-note`, `/new-task`, `/new-context`, `/inbox`, `/vault`, `/diagnostics`, `/export`, `/scan`).
- `src/wikiLinks.ts` — `extractWikiLinkTargets` and `computeWikiLinkDiff`.
- `src/shareNormalizer.ts` — `normalizeSharePayload` and `sanitizeFileName` (blocks traversal, slashes, null bytes).
- `src/backupEngine.ts` — Synchronous `fflate` ZIP builder/parser (`buildNexusBackupArchive`, `parseNexusBackupArchive`, `exportDatabaseSnapshot`, `restoreBackupSnapshot`) with YAML frontmatter Markdown export, Zod manifest/schema validation, and zip-slip protection.
- `src/safDeltaPlanner.ts` — `planSafDelta`, `classifySafFile`, `shouldSkipSafFile`, `normalizeExtractedText`.
- `tests/` — 5 Vitest unit & real-SQLite integration test files (20 tests).

### `apps/mobile/modules/nexus-saf` (Custom Local Kotlin Expo Module) — Phase 1C
- `expo-module.config.json`, `package.json`, `src/index.ts` (safe `requireOptionalNativeModule('NexusSaf')` wrapper with `isNativeAvailable` guard).
- `android/build.gradle` — Expo SDK 58 `expo-module-gradle-plugin` (`expoModule { v2 true }`), `com.tom-roush:pdfbox-android:2.0.27.0`, `kotlinx-coroutines-android`.
- `android/src/main/AndroidManifest.xml` — Declares `NexusQuickCaptureTileService` with `BIND_QUICK_SETTINGS_TILE` & `QS_TILE`.
- Kotlin sources under `android/src/main/java/expo/modules/nexussaf/`:
  - `NexusSafModule.kt` — `pickDirectory` (`ACTION_OPEN_DOCUMENT_TREE` + `takePersistableUriPermission`), `releaseDirectoryPermission`, `getPersistedDirectories`, `scanDirectory`, `extractTextFromUri`, `computeUriSha256`, `openDocumentUri` (`ACTION_VIEW` + `FLAG_GRANT_READ_URI_PERMISSION`).
  - `SafScanner.kt` — Direct `DocumentsContract.buildChildDocumentsUriUsingTree` + `ContentResolver.query` cursor traversal on `Dispatchers.IO`, max depth 8, skips dotfiles and `Android/data`/`Android/obb`.
  - `TextExtractor.kt` — PDFBox (`PDFBoxResourceLoader.init` + `PDFTextStripper` handling `InvalidPasswordException`), bounded UTF-8 plain-text extraction, and 64KB streaming SHA-256 on `Dispatchers.IO`.
  - `NexusQuickCaptureTileService.kt` — Android 14+ (API 34+) compatible `TileService` launching `nexus://command?mode=capture` via `PendingIntent` `startActivityAndCollapse`.

### `apps/mobile` (`@nexus/mobile`) — Phase 1A + 1B-1 + 1B-2 + 1C
- **Native Modules Installed:** `expo-sqlite`, `expo-secure-store`, `expo-crypto`, `expo-dev-client`, `expo-router`, `expo-linking`, `expo-file-system`, `expo-sharing`, `expo-document-picker`, `expo-background-task`, `expo-task-manager`, `expo-share-intent@^9.0.0`, `react-native-reanimated`, `react-native-gesture-handler`, `expo-haptics`, `react-native-svg`, `lucide-react-native`, plus local `nexus-saf`.
- **Services:** `shareIngestionService.ts`, `backupService.ts`, `safIndexingService.ts`, `backgroundIndexingTask.ts`.
- **Screens:**
  - `app/_layout.tsx` — `ShareIntentProvider`, `ShareIntentRouterBridge`, WorkManager background task registration, foreground >10 min delta catch-up, and root Stack (`(tabs)`, `command`, `share-capture`, `item/[id]`, `context/[id]`).
  - `app/share-capture.tsx` — Incoming Android Share Sheet review sheet with duplicate warning, `@Context` chips, `#tags`, Save to Inbox / Save & Open, and guaranteed `resetShareIntent()`.
  - `app/command.tsx` — Deep-link aware (`nexus://command?mode=capture|search`), live `/export` and `/scan` command wiring.
  - `app/(tabs)/system.tsx` — Preserved Phase 1A Core Engine Diagnostics + Live Write/FTS5 Check, plus **Watched Folders & File Indexing** and **Data Ownership & Portable Backup**.
  - `app/item/[id].tsx` — Markdown/Wiki-Link editor plus **Indexed File Metadata** card (MIME, size, SHA-256, duplicate badge, collapsible extracted text preview, and **Open Original File** via SAF `ACTION_VIEW` or `expo-sharing`).
  - `app/(tabs)/now.tsx`, `app/(tabs)/vault.tsx`, `app/context/[id].tsx` — Full Phase 1B-1 offline workspaces.

## 4. Verified Checks (Phase 1 Final Gate)
- [x] `pnpm --filter @nexus/core-schema test` — 5 test files, 18/18 tests passed against real SQLite `3.54.1` + FTS5.
- [x] `pnpm --filter @nexus/core-engine test` — 5 test files, 20/20 tests passed (including real-SQLite backup ZIP round-trip).
- [x] `pnpm typecheck` — 0 TypeScript errors across `@nexus/core-schema`, `@nexus/core-engine`, and `@nexus/mobile` (including `modules/nexus-saf`).
- [x] `cd apps/mobile && npx expo config --type public` — Resolved cleanly (`[expo-share-intent] IOS module disabled`).
- [x] `cd apps/mobile && npx expo-modules-autolinking resolve --platform android` — Detected local module `nexus-saf` (`expo.modules.nexussaf.NexusSafModule`).
- [x] `cd apps/mobile && npx expo export --platform android` — Compiled Hermes Android bundle (`4159 modules`, `7.7MB` `.hbc`, 0 errors).

## 5. GitHub Actions Zero-Cost Android APK Build & Galaxy A56 Verification Plan
Native Android Gradle compilation and ADB deployment cannot run inside this Linux sandbox. A zero-cost CI workflow is configured at `.github/workflows/android-dev-apk.yml` (runs on `ubuntu-latest`, requires zero paid secrets or `EXPO_TOKEN`), paired with `apps/mobile/plugins/withNexusAndroidPackaging.js` to exclude duplicate `META-INF/*` resources from `pdfbox-android`.

1. Build the Development Client APK in GitHub Actions (outputs artifact **`nexus-dev-client-apk`** containing **`nexus-dev-client.apk`**):
   - Push to GitHub and trigger **Actions -> Android Dev Client APK -> Run workflow** (or push changes to `apps/mobile/app.json`, `apps/mobile/package.json`, `apps/mobile/modules/**`, or `apps/mobile/plugins/**`).
   - Alternative (EAS): `cd apps/mobile && eas build --platform android --profile development`
2. Install onto the Galaxy A56 via Wireless ADB:
   - `adb -s <serial> install -r "<path-to-apk>"`
   - `adb -s <serial> reverse tcp:8081 tcp:8081`
   - `cd apps/mobile && npx expo start --dev-client`
3. Verify on-device:
   - **System -> Diagnostics:** Confirm SQLite, SQLCipher `ACTIVE`, FTS5 `ENABLED`, Schema `v2`.
   - **Share Sheet:** Share a URL from Chrome, a PDF from Files, and an image from Gallery -> confirm `Share Capture` opens, saves to Inbox, and detects duplicates on re-share.
   - **Watched Folders:** Add `Documents` or `Downloads` via SAF -> run **Scan Now** -> search a phrase inside an indexed PDF via the Command Bar -> tap **Open Original File**.
   - **Quick Settings Tile:** Pull down Quick Settings -> Edit -> add **NEXUS Capture** tile -> tap to open `nexus://command?mode=capture`.
   - **Portable Backup:** Export `.zip` in `System`, inspect Markdown + `manifest.json`, and verify Restore preview + merge.

## 6. Out of Scope for Phase 1 (Upcoming Phases)
- **Phase 2:** Windows Tauri v2 companion app & encrypted LAN sync over `change_journal`.
- **Phase 3:** Local semantic search (`item_embeddings`), AI providers, on-device OCR/ExecuTorch, `ai_memories`.
- **Phase 4:** `NotificationListenerService` & local rule automations (`automations`, `automation_runs`).
