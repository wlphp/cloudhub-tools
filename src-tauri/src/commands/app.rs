use crate::core::paths::data_dir;

use crate::core::error::PlatformResult;

#[tauri::command]
pub(crate) fn app_is_development() -> bool {
    crate::core::paths::desktop_development()
}

/// 彻底退出应用：绕过托盘驻留，直接结束进程。
#[tauri::command]
pub(crate) fn app_exit(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub(crate) fn app_data_path() -> PlatformResult<String> {
    Ok(resolved_data_directory()?.to_string_lossy().to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppDataEntry {
    name: String,
    directory: bool,
    size_bytes: u64,
}

// Only enumerate metadata inside the app's own data directory; never expose contents.
#[tauri::command]
pub(crate) fn list_app_data_directory(directory: Option<String>) -> PlatformResult<Vec<AppDataEntry>> {
    let base = resolved_data_directory()?;
    read_data_entries(&base, directory.as_deref().unwrap_or("")).map_err(Into::into)
}

fn read_data_entries(base: &std::path::Path, directory: &str) -> Result<Vec<AppDataEntry>, String> {
    use std::path::{Component, Path};
    if directory.len() > 2048 || directory.contains('\0') { return Err("目录路径无效".into()); }
    let mut target = base.to_path_buf();
    for component in Path::new(directory).components() {
        let Component::Normal(name) = component else { return Err("目录路径无效".into()); };
        target.push(name);
        let metadata = std::fs::symlink_metadata(&target).map_err(|_| "目录不存在或无法访问")?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() { return Err("不支持访问此目录".into()); }
    }
    let target = target.canonicalize().map_err(|_| "目录不存在或无法访问")?;
    if !target.starts_with(base) { return Err("不支持访问此目录".into()); }
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(target).map_err(|_| "读取目录失败，请重试")? {
        let entry = entry.map_err(|_| "读取目录失败，请重试")?;
        let kind = entry.file_type().map_err(|_| "读取文件信息失败")?;
        if kind.is_symlink() || (!kind.is_dir() && !kind.is_file()) { continue; }
        let name = entry.file_name().into_string().map_err(|_| "文件名编码不受支持")?;
        let size_bytes = if kind.is_file() { entry.metadata().map_err(|_| "读取文件信息失败")?.len() } else { 0 };
        entries.push(AppDataEntry { name, directory: kind.is_dir(), size_bytes });
        if entries.len() > 2000 { return Err("目录文件过多，请使用备份管理查看备份".into()); }
    }
    entries.sort_by(|a, b| b.directory.cmp(&a.directory).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

fn resolved_data_directory() -> Result<std::path::PathBuf, String> {
    let path = data_dir()?;
    // MSIX-launched child processes can see a virtual LocalAppData path that an
    // external Explorer process cannot access. Resolve the actual file handle
    // location before passing it across that process boundary.
    let path = std::fs::canonicalize(path).map_err(|_| "无法解析本地数据目录".to_string())?;
    #[cfg(target_os = "windows")]
    {
        Ok(shell_directory_path(&path))
    }
    #[cfg(not(target_os = "windows"))]
    { Ok(path) }
}

#[cfg(target_os = "windows")]
fn shell_directory_path(path: &std::path::Path) -> std::path::PathBuf {
    use std::path::{Component, PathBuf, Prefix};
    let mut components = path.components();
    match components.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::VerbatimDisk(drive) => {
                let mut result = PathBuf::from(format!("{}:\\", drive as char));
                // Skip the RootDir after the verbatim drive prefix.
                for component in components {
                    if !matches!(component, Component::RootDir) { result.push(component); }
                }
                result
            }
            Prefix::VerbatimUNC(server, share) => {
                let mut result = PathBuf::from("\\\\");
                result.push(server);
                result.push(share);
                for component in components {
                    if !matches!(component, Component::RootDir) { result.push(component); }
                }
                result
            }
            _ => path.to_path_buf(),
        },
        _ => path.to_path_buf(),
    }
}

#[tauri::command]
pub(crate) fn open_app_data_directory(directory: Option<String>) -> PlatformResult<()> {
    let mut path = resolved_data_directory()?;
    match directory.as_deref() {
        None => {},
        Some("backups") => {
            path.push("backups");
            std::fs::create_dir_all(&path).map_err(|_| "无法创建备份目录".to_string())?;
        },
        Some(_) => return Err("不支持打开此数据目录".into()),
    }
    if let Err(error) = tauri_plugin_opener::open_path(&path, None::<&str>) {
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer")
                .arg(&path)
                .spawn()
                .map_err(|_| crate::core::error::PlatformError::from(format!("无法打开数据目录: {error}")))?;
            return Ok(());
        }
        #[cfg(not(target_os = "windows"))]
        return Err(crate::core::error::PlatformError::from(format!("无法打开数据目录: {error}")));
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppCacheItem {
    id: String,
    title: String,
    description: String,
    size_bytes: u64,
    count: u64,
    cleanable: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppCacheSummary {
    cleanable_bytes: u64,
    protected_bytes: u64,
    cleanable_items: Vec<AppCacheItem>,
    protected_items: Vec<AppCacheItem>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppCacheClearResult {
    cleared_bytes: u64,
    cleared_items: usize,
    summary: AppCacheSummary,
}

fn sqlite_table_exists(conn: &rusqlite::Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |row| row.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

fn sqlite_table_stats(conn: &rusqlite::Connection, table: &str, size_expr: &str) -> (u64, u64) {
    if !sqlite_table_exists(conn, table) {
        return (0, 0);
    }
    let sql = format!("SELECT COUNT(*), COALESCE(SUM({size_expr}), 0) FROM {table}");
    conn.query_row(&sql, [], |row| {
        let count: i64 = row.get(0)?;
        let bytes: i64 = row.get(1)?;
        Ok((count.max(0) as u64, bytes.max(0) as u64))
    })
    .unwrap_or((0, 0))
}

fn dir_size_and_count(path: &std::path::Path) -> (u64, u64) {
    let Ok(entries) = std::fs::read_dir(path) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut count = 0u64;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            let (b, c) = dir_size_and_count(&entry.path());
            bytes = bytes.saturating_add(b);
            count = count.saturating_add(c);
        } else if ft.is_file() {
            if let Ok(meta) = entry.metadata() {
                bytes = bytes.saturating_add(meta.len());
                count = count.saturating_add(1);
            }
        }
    }
    (bytes, count)
}

const SAFE_TEMP_DIRS: &[&str] = &["tmp", "temp", "cache", "updates", "logs"];

fn temp_files_stats(base: &std::path::Path) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut count = 0u64;
    for sub in SAFE_TEMP_DIRS {
        let dir = base.join(sub);
        if dir.is_dir() {
            let (b, c) = dir_size_and_count(&dir);
            bytes = bytes.saturating_add(b);
            count = count.saturating_add(c);
        }
    }
    if let Ok(entries) = std::fs::read_dir(base) {
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if !ft.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if name.ends_with(".tmp") || name.ends_with(".log") {
                if let Ok(meta) = entry.metadata() {
                    bytes = bytes.saturating_add(meta.len());
                    count = count.saturating_add(1);
                }
            }
        }
    }
    (bytes, count)
}

fn clear_temp_files(base: &std::path::Path) {
    for sub in SAFE_TEMP_DIRS {
        let dir = base.join(sub);
        if dir.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if let Ok(ft) = entry.file_type() {
                        if ft.is_symlink() {
                            continue;
                        }
                        if ft.is_dir() {
                            let _ = std::fs::remove_dir_all(&path);
                        } else if ft.is_file() {
                            let _ = std::fs::remove_file(&path);
                        }
                    }
                }
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(base) {
        for entry in entries.flatten() {
            if let Ok(ft) = entry.file_type() {
                if !ft.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name.ends_with(".tmp") || name.ends_with(".log") {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
}

fn collect_cache_summary() -> Result<AppCacheSummary, String> {
    let base = data_dir()?;
    let conn = crate::core::storage::open_db()?;

    let (api_count, api_bytes) = sqlite_table_stats(
        &conn,
        "api_logs",
        "LENGTH(CAST(COALESCE(action,'') AS BLOB)) + LENGTH(CAST(COALESCE(endpoint,'') AS BLOB)) + LENGTH(CAST(COALESCE(request_params,'') AS BLOB)) + LENGTH(CAST(COALESCE(response_summary,'') AS BLOB)) + 96",
    );
    let (domain_log_count, domain_log_bytes) = sqlite_table_stats(
        &conn,
        "domain_logs",
        "LENGTH(CAST(COALESCE(domain_name,'') AS BLOB)) + LENGTH(CAST(COALESCE(action,'') AS BLOB)) + LENGTH(CAST(COALESCE(detail,'') AS BLOB)) + 96",
    );
    let (ip_loc_count, ip_loc_bytes) = sqlite_table_stats(
        &conn,
        "ip_locations",
        "LENGTH(CAST(COALESCE(ip,'') AS BLOB)) + LENGTH(CAST(COALESCE(location,'') AS BLOB)) + LENGTH(CAST(COALESCE(isp,'') AS BLOB)) + 96",
    );
    let (speed_count, speed_bytes) = sqlite_table_stats(
        &conn,
        "speed_test_history",
        "LENGTH(CAST(COALESCE(payload_json,'') AS BLOB)) + 128",
    );
    let (temp_bytes, temp_count) = temp_files_stats(&base);

    let mut cleanable_items = Vec::new();
    if api_bytes > 0 || api_count > 0 {
        cleanable_items.push(AppCacheItem {
            id: "api_logs".into(),
            title: format!("API 调用日志（{api_count} 条）"),
            description: "云厂商接口调用记录，清理不影响云账号与资产".into(),
            size_bytes: api_bytes,
            count: api_count,
            cleanable: true,
        });
    }
    if domain_log_bytes > 0 || domain_log_count > 0 {
        cleanable_items.push(AppCacheItem {
            id: "domain_logs".into(),
            title: format!("域名查询日志（{domain_log_count} 条）"),
            description: "域名解析与 WHOIS 查询历史记录".into(),
            size_bytes: domain_log_bytes,
            count: domain_log_count,
            cleanable: true,
        });
    }
    if ip_loc_bytes > 0 || ip_loc_count > 0 {
        cleanable_items.push(AppCacheItem {
            id: "ip_locations".into(),
            title: format!("IP 归属地缓存（{ip_loc_count} 条）"),
            description: "已查询的公网 IP 地理位置与运营商缓存".into(),
            size_bytes: ip_loc_bytes,
            count: ip_loc_count,
            cleanable: true,
        });
    }
    if speed_bytes > 0 || speed_count > 0 {
        cleanable_items.push(AppCacheItem {
            id: "speed_test_history".into(),
            title: format!("网络测速历史（{speed_count} 条）"),
            description: "历史测速结果与节点记录缓存".into(),
            size_bytes: speed_bytes,
            count: speed_count,
            cleanable: true,
        });
    }
    if temp_bytes > 0 || temp_count > 0 {
        cleanable_items.push(AppCacheItem {
            id: "temp_files".into(),
            title: format!("临时文件与日志（{temp_count} 个）"),
            description: "运行过程中生成的临时缓存与日志文件".into(),
            size_bytes: temp_bytes,
            count: temp_count,
            cleanable: true,
        });
    }

    let cleanable_db_bytes = api_bytes
        .saturating_add(domain_log_bytes)
        .saturating_add(ip_loc_bytes)
        .saturating_add(speed_bytes);
    let cleanable_bytes = cleanable_db_bytes.saturating_add(temp_bytes);

    let mut db_total_bytes = 0u64;
    let mut auth_bytes = 0u64;
    if let Ok(entries) = std::fs::read_dir(&base) {
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if !ft.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if name.contains("authenticator") {
                auth_bytes = auth_bytes.saturating_add(len);
            } else if name.ends_with(".db") || name.ends_with(".db-wal") || name.ends_with(".db-shm") || name.ends_with(".sqlite") {
                db_total_bytes = db_total_bytes.saturating_add(len);
            }
        }
    }
    let core_db_bytes = db_total_bytes.saturating_sub(cleanable_db_bytes);
    let (backups_bytes, backups_count) = dir_size_and_count(&base.join("backups"));

    let mut protected_items = vec![AppCacheItem {
        id: "core_database".into(),
        title: "云枢核心数据库".into(),
        description: "云账号、资产、证书、备忘录与应用设置（清理缓存时保留）".into(),
        size_bytes: core_db_bytes,
        count: 1,
        cleanable: false,
    }];
    if auth_bytes > 0 {
        protected_items.push(AppCacheItem {
            id: "authenticator_vault".into(),
            title: "身份验证器加密库".into(),
            description: "本地加密保存的 TOTP 密钥与条目（清理缓存时保留）".into(),
            size_bytes: auth_bytes,
            count: 1,
            cleanable: false,
        });
    }
    if backups_bytes > 0 || backups_count > 0 {
        protected_items.push(AppCacheItem {
            id: "backups".into(),
            title: format!("本地加密备份（{backups_count} 个）"),
            description: "已创建的数据库备份文件（清理缓存时保留）".into(),
            size_bytes: backups_bytes,
            count: backups_count,
            cleanable: false,
        });
    }
    let protected_bytes = protected_items
        .iter()
        .fold(0u64, |acc, item| acc.saturating_add(item.size_bytes));

    Ok(AppCacheSummary {
        cleanable_bytes,
        protected_bytes,
        cleanable_items,
        protected_items,
    })
}

#[tauri::command]
pub(crate) fn app_cache_summary() -> PlatformResult<AppCacheSummary> {
    collect_cache_summary().map_err(Into::into)
}

#[tauri::command]
pub(crate) fn app_cache_clear(item_ids: Option<Vec<String>>) -> PlatformResult<AppCacheClearResult> {
    let before = collect_cache_summary()?;
    let selected: std::collections::HashSet<String> = match item_ids {
        Some(list) if !list.is_empty() => list.into_iter().collect(),
        _ => before
            .cleanable_items
            .iter()
            .map(|item| item.id.clone())
            .collect(),
    };

    let base = data_dir()?;
    let conn = crate::core::storage::open_db()?;
    let mut cleared_bytes = 0u64;
    let mut cleared_items = 0usize;

    for item in &before.cleanable_items {
        if !selected.contains(&item.id) {
            continue;
        }
        match item.id.as_str() {
            "api_logs" if sqlite_table_exists(&conn, "api_logs") => {
                let _ = conn.execute("DELETE FROM api_logs", []);
                cleared_bytes = cleared_bytes.saturating_add(item.size_bytes);
                cleared_items += 1;
            }
            "domain_logs" if sqlite_table_exists(&conn, "domain_logs") => {
                let _ = conn.execute("DELETE FROM domain_logs", []);
                cleared_bytes = cleared_bytes.saturating_add(item.size_bytes);
                cleared_items += 1;
            }
            "ip_locations" if sqlite_table_exists(&conn, "ip_locations") => {
                let _ = conn.execute("DELETE FROM ip_locations", []);
                cleared_bytes = cleared_bytes.saturating_add(item.size_bytes);
                cleared_items += 1;
            }
            "speed_test_history" if sqlite_table_exists(&conn, "speed_test_history") => {
                let _ = conn.execute("DELETE FROM speed_test_history", []);
                cleared_bytes = cleared_bytes.saturating_add(item.size_bytes);
                cleared_items += 1;
            }
            "temp_files" => {
                clear_temp_files(&base);
                cleared_bytes = cleared_bytes.saturating_add(item.size_bytes);
                cleared_items += 1;
            }
            _ => {}
        }
    }
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    let summary = collect_cache_summary()?;
    Ok(AppCacheClearResult {
        cleared_bytes,
        cleared_items,
        summary,
    })
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::shell_directory_path;
    use std::path::Path;

    #[test]
    fn resolved_paths_are_compatible_with_explorer() {
        assert_eq!(shell_directory_path(Path::new(r"\\?\C:\Users\fixture\Packages\app\LocalCache\Local\CloudHubTools-Dev")), Path::new(r"C:\Users\fixture\Packages\app\LocalCache\Local\CloudHubTools-Dev"));
        assert_eq!(shell_directory_path(Path::new(r"\\?\UNC\fixture-server\share\CloudHubTools")), Path::new(r"\\fixture-server\share\CloudHubTools"));
        assert_eq!(shell_directory_path(Path::new(r"C:\fixture\CloudHubTools")), Path::new(r"C:\fixture\CloudHubTools"));
    }
}
