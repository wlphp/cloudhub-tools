use crate::core::{crypto::decrypt_secret, database::open_db, error::PlatformResult, network::{self, ProxyEntry, ProxyPoolConfig, ProxyPoolStatus}};
use rusqlite::OptionalExtension;

const PREF_KEY: &str = "network.global_proxy";

fn read_pool() -> PlatformResult<ProxyPoolConfig> {
    let conn = open_db()?;
    let encrypted: Option<String> = conn.query_row("SELECT value FROM client_preferences WHERE key=?1", [PREF_KEY], |row| row.get(0)).optional().map_err(|_| "读取全局代理配置失败")?;
    let pool = encrypted.map(|value| {
        let plaintext = decrypt_secret(&value).map_err(|_| "解密全局代理配置失败")?;
        serde_json::from_str::<ProxyPoolConfig>(&plaintext).map_err(|_| "全局代理配置格式无效".to_string())
    }).transpose()?.unwrap_or_default();
    Ok(network::migrate_legacy_pool(pool))
}

#[tauri::command]
pub(crate) fn network_proxy_get() -> PlatformResult<ProxyPoolStatus> {
    let pool = read_pool()?;
    Ok(network::pool_status(Some(&pool)))
}

#[tauri::command]
pub(crate) fn network_proxy_reveal_username(proxy_id: String) -> PlatformResult<String> {
    let pool = read_pool()?;
    let proxy = pool.proxies.into_iter().find(|item| item.id == proxy_id).ok_or("代理配置不存在")?;
    Ok(proxy.username)
}

#[tauri::command]
pub(crate) fn network_proxy_reveal_password(proxy_id: String) -> PlatformResult<String> {
    let pool = read_pool()?;
    let proxy = pool.proxies.into_iter().find(|item| item.id == proxy_id).ok_or("代理配置不存在")?;
    Ok(proxy.password)
}

#[tauri::command]
pub(crate) fn network_proxy_save(enabled: bool, proxies: Vec<ProxyEntry>, selected_id: Option<String>) -> PlatformResult<ProxyPoolStatus> {
    let conn = open_db()?;
    let previous = read_pool()?;
    let proxies = proxies.into_iter().map(|mut proxy| {
        if let Some(old) = previous.proxies.iter().find(|item| item.id == proxy.id) {
            if proxy.username.is_empty() && proxy.password.is_empty() {
                proxy.username = old.username.clone();
                proxy.password = old.password.clone();
            } else if proxy.password.is_empty() && !old.password.is_empty() {
                proxy.password = old.password.clone();
            }
        }
        proxy
    }).collect();
    Ok(network::save_pool(&conn, ProxyPoolConfig { enabled, proxies, selected_id, ..ProxyPoolConfig::default() })?)
}

#[tauri::command]
pub(crate) async fn network_proxy_test(proxy_id: Option<String>, url: String, username: String, password: String, keep_auth: bool) -> PlatformResult<u64> {
    let (username, password) = if keep_auth && password.is_empty() {
        let pool = read_pool()?;
        let old = pool.proxies.iter().find(|item| Some(item.id.as_str()) == proxy_id.as_deref());
        match old {
            Some(item) => (
                if username.is_empty() { item.username.clone() } else { username },
                item.password.clone(),
            ),
            None => (username, password),
        }
    } else { (username, password) };
    network::test(&url, &username, &password).await.map_err(Into::into)
}

#[tauri::command]
#[cfg(desktop)]
pub(crate) async fn network_proxy_detect() -> PlatformResult<Vec<network::ProxyCandidate>> {
    tauri::async_runtime::spawn_blocking(network::detect_candidates)
        .await.map_err(|_| "读取本机代理配置失败，请手动填写地址")?.map_err(Into::into)
}

#[tauri::command]
pub(crate) async fn network_proxy_export(
    app: tauri::AppHandle,
    file_name: String,
    content: String,
) -> PlatformResult<Option<String>> {
    if content.len() > 2 * 1024 * 1024 {
        return Err("导出内容过大".into());
    }
    let clean_name = file_name
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty() && name.ends_with(".json"))
        .unwrap_or("cloudhub-proxies.json")
        .to_string();
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, String> {
        use tauri::Manager;
        use tauri_plugin_dialog::DialogExt;
        let mut dialog = app
            .dialog()
            .file()
            .set_file_name(&clean_name)
            .add_filter("JSON 文件", &["json"]);
        #[cfg(not(mobile))]
        if let Ok(desktop) = app.path().desktop_dir() {
            dialog = dialog.set_directory(desktop);
        }
        let Some(selected) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        #[cfg(mobile)]
        {
            use std::io::Write;
            use tauri_plugin_fs::FsExt;
            let mut options = tauri_plugin_fs::OpenOptions::new();
            options.read(false).write(true).create(true).truncate(true);
            let mut file = app
                .fs()
                .open(selected, options)
                .map_err(|_| "保存代理配置文件失败")?;
            file.write_all(content.as_bytes()).map_err(|_| "保存代理配置文件失败")?;
            return Ok(Some(clean_name));
        }
        #[cfg(not(mobile))]
        {
            let path = selected.into_path().map_err(|_| "保存代理配置文件失败")?;
            std::fs::write(&path, content.as_bytes()).map_err(|_| "保存代理配置文件失败")?;
            Ok(Some(path.to_string_lossy().into_owned()))
        }
    })
    .await
    .map_err(|_| "导出代理配置失败")?
    .map_err(Into::into)
}
