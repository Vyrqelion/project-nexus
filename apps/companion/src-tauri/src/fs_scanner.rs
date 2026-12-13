use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use walkdir::{DirEntry, WalkDir};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedLocalFile {
    pub path: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub last_modified_ms: i64,
    pub relative_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedLocalFile {
    pub path: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub extracted_text: Option<String>,
    pub strategy: String,
}

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "$RECYCLE.BIN",
    "System Volume Information",
    "target",
    ".expo",
    "__pycache__",
];

fn should_descend(entry: &DirEntry, root: &Path) -> bool {
    if entry.path() == root {
        return true;
    }
    let name = entry.file_name().to_string_lossy();
    if name.starts_with('.') {
        return false;
    }
    if entry.file_type().is_dir() {
        return !SKIP_DIRS.iter().any(|skip| skip.eq_ignore_ascii_case(&name));
    }
    true
}

fn guess_mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "md" | "markdown" => "text/markdown",
        "txt" | "log" => "text/plain",
        "json" => "application/json",
        "csv" => "text/csv",
        "ts" | "tsx" => "text/typescript",
        "js" | "jsx" | "mjs" | "cjs" => "text/javascript",
        "py" => "text/x-python",
        "rs" => "text/x-rust",
        "kt" => "text/x-kotlin",
        "html" | "htm" => "text/html",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    }
}

fn is_plain_text_ext(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "md" | "markdown"
            | "txt"
            | "json"
            | "csv"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "py"
            | "rs"
            | "kt"
            | "html"
            | "xml"
    )
}

#[tauri::command]
pub async fn nexus_scan_folder(
    path: String,
    max_depth: Option<usize>,
) -> Result<Vec<ScannedLocalFile>, String> {
    let depth = max_depth.unwrap_or(8).clamp(1, 16);
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(&path);
        if !root.exists() || !root.is_dir() {
            return Err(format!("Folder does not exist or is not a directory: {path}"));
        }

        let mut files = Vec::new();
        let walker = WalkDir::new(&root)
            .max_depth(depth)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| should_descend(e, &root));

        for entry in walker.flatten() {
            if !entry.file_type().is_file() {
                continue;
            }
            let file_path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name.starts_with("~$") {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let last_modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let relative_path = file_path
                .strip_prefix(&root)
                .unwrap_or(file_path)
                .to_string_lossy()
                .replace('\\', "/");

            files.push(ScannedLocalFile {
                path: file_path.to_string_lossy().into_owned(),
                name,
                mime_type: guess_mime(file_path).to_string(),
                size_bytes: meta.len(),
                last_modified_ms,
                relative_path,
            });
        }

        Ok(files)
    })
    .await
    .map_err(|e| format!("Folder scan worker error: {e}"))?
}

#[tauri::command]
pub async fn nexus_extract_local_file(
    path: String,
    max_chars: Option<usize>,
) -> Result<ExtractedLocalFile, String> {
    let char_limit = max_chars.unwrap_or(40_000).clamp(1_000, 200_000);
    tauri::async_runtime::spawn_blocking(move || {
        let file_path = PathBuf::from(&path);
        let meta = std::fs::metadata(&file_path)
            .map_err(|e| format!("Failed to stat file {}: {e}", file_path.display()))?;
        let size_bytes = meta.len();

        let mut file = File::open(&file_path)
            .map_err(|e| format!("Failed to open file {}: {e}", file_path.display()))?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 65536];
        let mut text_bytes = Vec::new();
        let extract_text = is_plain_text_ext(&file_path);
        let max_text_bytes = char_limit.saturating_mul(4);

        loop {
            let n = file
                .read(&mut buf)
                .map_err(|e| format!("Failed to read file {}: {e}", file_path.display()))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            if extract_text && text_bytes.len() < max_text_bytes {
                let remaining = max_text_bytes - text_bytes.len();
                let take = remaining.min(n);
                text_bytes.extend_from_slice(&buf[..take]);
            }
        }

        let sha256 = hex::encode(hasher.finalize());
        if extract_text {
            let decoded = String::from_utf8_lossy(&text_bytes);
            let truncated: String = decoded.chars().take(char_limit).collect();
            Ok(ExtractedLocalFile {
                path,
                sha256,
                size_bytes,
                extracted_text: Some(truncated),
                strategy: "plain".to_string(),
            })
        } else {
            Ok(ExtractedLocalFile {
                path,
                sha256,
                size_bytes,
                extracted_text: None,
                strategy: "metadata_only".to_string(),
            })
        }
    })
    .await
    .map_err(|e| format!("File extraction worker error: {e}"))?
}
