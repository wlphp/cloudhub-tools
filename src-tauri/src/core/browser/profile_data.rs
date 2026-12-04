use super::{error, root, validate_id};
use crate::core::error::PlatformResult;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use std::{fs, path::Path};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTab {
    pub target_id: String,
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalStorageEntry {
    pub origin: String,
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub url: String,
    pub title: String,
    pub visit_count: i64,
    pub last_visit_time: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkItem {
    pub name: String,
    pub url: String,
    pub folder: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionItem {
    pub id: String,
    pub name: String,
    pub version: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInspection {
    pub running: bool,
    pub profile_bytes: u64,
    pub tabs: Vec<OpenTab>,
    pub local_storage: Vec<LocalStorageEntry>,
    pub local_storage_note: String,
    pub history: Vec<HistoryItem>,
    pub bookmarks: Vec<BookmarkItem>,
    pub extensions: Vec<ExtensionItem>,
}

pub struct DiskInspection {
    pub profile_bytes: u64,
    pub history: Vec<HistoryItem>,
    pub bookmarks: Vec<BookmarkItem>,
    pub extensions: Vec<ExtensionItem>,
}

struct TempFileGuard(std::path::PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn dir_size(path: &Path, budget: &mut usize) -> u64 {
    if *budget == 0 {
        return 0;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_file() {
            total = total.saturating_add(meta.len());
        } else if meta.is_dir() {
            total = total.saturating_add(dir_size(&entry.path(), budget));
        }
    }
    total
}

fn webkit_to_unix_seconds(webkit_us: i64) -> Option<i64> {
    if webkit_us <= 0 {
        return None;
    }
    let unix = (webkit_us / 1_000_000) - 11_644_473_600;
    if unix > 0 { Some(unix) } else { None }
}

fn read_history(default_dir: &Path) -> Vec<HistoryItem> {
    let history_path = default_dir.join("History");
    if !history_path.is_file() {
        return Vec::new();
    }
    let temp = std::env::temp_dir().join(format!("cloudhub-history-{}.sqlite", uuid::Uuid::new_v4()));
    let _guard = TempFileGuard(temp.clone());
    if fs::copy(&history_path, &temp).is_err() {
        return Vec::new();
    }
    let Ok(conn) = Connection::open_with_flags(&temp, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT url, title, visit_count, last_visit_time FROM urls WHERE url != '' ORDER BY last_visit_time DESC LIMIT 120",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        let url: String = row.get(0)?;
        let title: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let visit_count: i64 = row.get(2)?;
        let last_visit_raw: i64 = row.get(3)?;
        Ok(HistoryItem {
            url,
            title,
            visit_count,
            last_visit_time: webkit_to_unix_seconds(last_visit_raw),
        })
    }) else {
        return Vec::new();
    };
    rows.flatten().collect()
}

fn collect_bookmarks(node: &Value, folder: &str, out: &mut Vec<BookmarkItem>) {
    if out.len() >= 200 {
        return;
    }
    let Some(obj) = node.as_object() else {
        return;
    };
    let kind = obj.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "url" {
        let url = obj.get("url").and_then(Value::as_str).unwrap_or("").trim();
        if !url.is_empty() {
            let name = obj.get("name").and_then(Value::as_str).unwrap_or(url).trim().to_string();
            out.push(BookmarkItem {
                name: if name.is_empty() { url.to_string() } else { name },
                url: url.to_string(),
                folder: folder.to_string(),
            });
        }
        return;
    }
    let next_folder = obj.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(folder);
    if let Some(children) = obj.get("children").and_then(Value::as_array) {
        for child in children {
            collect_bookmarks(child, next_folder, out);
            if out.len() >= 200 {
                break;
            }
        }
    }
}

fn read_bookmarks(default_dir: &Path) -> Vec<BookmarkItem> {
    let path = default_dir.join("Bookmarks");
    let Ok(meta) = fs::metadata(&path) else {
        return Vec::new();
    };
    if !meta.is_file() || meta.len() > 8 * 1024 * 1024 {
        return Vec::new();
    }
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    let Ok(json) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(roots) = json.get("roots").and_then(Value::as_object) {
        for (root_key, fallback_name) in [
            ("bookmark_bar", "书签栏"),
            ("other", "其他书签"),
            ("synced", "移动书签"),
        ] {
            if let Some(node) = roots.get(root_key) {
                collect_bookmarks(node, fallback_name, &mut out);
            }
        }
    }
    out
}

fn read_extensions(default_dir: &Path) -> Vec<ExtensionItem> {
    let path = default_dir.join("Preferences");
    let Ok(meta) = fs::metadata(&path) else {
        return Vec::new();
    };
    if !meta.is_file() || meta.len() > 16 * 1024 * 1024 {
        return Vec::new();
    }
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    let Ok(json) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let Some(settings) = json.pointer("/extensions/settings").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    for (id, entry) in settings {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        // location 5/10 are Chromium built-in component extensions.
        let location = obj.get("location").and_then(Value::as_i64).unwrap_or(0);
        if matches!(location, 5 | 10) {
            continue;
        }
        let manifest = obj.get("manifest").and_then(Value::as_object);
        let name = manifest
            .and_then(|m| m.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with("__MSG_"))
            .unwrap_or(id.as_str())
            .to_string();
        let version = manifest
            .and_then(|m| m.get("version"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let enabled = obj.get("state").and_then(Value::as_i64).unwrap_or(1) == 1;
        items.push(ExtensionItem {
            id: id.clone(),
            name,
            version,
            enabled,
        });
    }
    items.sort_by(|a, b| a.name.cmp(&b.name));
    items
}

pub fn read_disk_inspection(id: &str) -> PlatformResult<DiskInspection> {
    validate_id(id)?;
    let dir = root()?.join("environments").join(id);
    if !dir.is_dir() {
        return Err(error("环境资料目录不存在"));
    }
    let mut budget = 100_000usize;
    let profile_bytes = dir_size(&dir, &mut budget);
    let default_dir = dir.join("Default");
    Ok(DiskInspection {
        profile_bytes,
        history: read_history(&default_dir),
        bookmarks: read_bookmarks(&default_dir),
        extensions: read_extensions(&default_dir),
    })
}
