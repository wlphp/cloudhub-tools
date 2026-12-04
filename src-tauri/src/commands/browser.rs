use crate::core::{browser::{self, cookies_offline::CookieView, kernel, model::{self, Environment, SaveEnvironment}, runtime::{BrowserState, Snapshot}}, error::PlatformResult};
use tauri::State;

#[tauri::command]
pub(crate) fn browser_snapshot(state: State<'_, BrowserState>) -> PlatformResult<Snapshot> { state.snapshot() }

#[tauri::command]
pub(crate) async fn browser_reveal_proxy_password(state: State<'_, BrowserState>, id: String) -> PlatformResult<String> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    Ok(model::password(&id)?.unwrap_or_default())
}

#[tauri::command]
pub(crate) async fn browser_save(state: State<'_, BrowserState>, input: SaveEnvironment) -> PlatformResult<Environment> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    if let Some(id) = &input.id { if state.is_running(id)? { return Err(browser::error("请先关闭环境再修改配置")); } }
    let _lease = input.id.as_deref().map(browser::profile_lease).transpose()?;
    model::save(input)
}
#[tauri::command]
pub(crate) async fn browser_set_deleted(state: State<'_, BrowserState>, id: String, deleted: bool) -> PlatformResult<()> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    if state.is_running(&id)? { return Err(browser::error("请先关闭环境再移入回收站")); }
    let _lease = browser::profile_lease(&id)?;
    model::set_deleted(&id, deleted)
}
#[tauri::command]
pub(crate) async fn browser_launch(state: State<'_, BrowserState>, id: String) -> PlatformResult<()> {
    let _guard = state.operations.lock().await;
    state.launch(&id).await
}
#[tauri::command]
pub(crate) async fn browser_stop(state: State<'_, BrowserState>, id: String) -> PlatformResult<()> {
    let _guard = state.operations.lock().await;
    state.stop(&id).await
}
#[tauri::command]
pub(crate) async fn browser_install_kernel(state: State<'_, BrowserState>, version: String) -> PlatformResult<()> {
    kernel::install(state.kernel.clone(), &version, None).await
}
#[tauri::command]
pub(crate) fn browser_cancel_install(state: State<'_, BrowserState>) {
    state.kernel.cancel.store(true, std::sync::atomic::Ordering::SeqCst);
}
#[tauri::command]
pub(crate) async fn browser_uninstall_kernel(state: State<'_, BrowserState>, version: String) -> PlatformResult<()> {
    let _guard = state.operations.lock().await;
    if model::list()?.iter().any(|item| item.config.kernel_version==version && state.is_running(&item.id).unwrap_or(true)) { return Err(browser::error("请先关闭所有浏览器环境再卸载内核")); }
    kernel::uninstall(state.kernel.clone(),&version)
}
#[tauri::command]
pub(crate) async fn browser_remove(state: State<'_, BrowserState>, id: String, confirmation_name: String) -> PlatformResult<()> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    if state.is_running(&id)? { return Err(browser::error("请先关闭浏览器环境")); }
    let _lease = browser::profile_lease(&id)?;
    model::remove(&id, &confirmation_name)
}
#[tauri::command]
pub(crate) async fn browser_move_group(state: State<'_, BrowserState>, ids: Vec<String>, group: String) -> PlatformResult<()> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    for id in &ids { if state.is_running(id)? { return Err(browser::error("请先关闭选中的环境再移动分组")); } }
    let _leases = ids.iter().map(|id| browser::profile_lease(id)).collect::<PlatformResult<Vec<_>>>()?;
    model::move_group(&ids, &group)
}
#[tauri::command]
pub(crate) async fn browser_cookie_file(state: State<'_, BrowserState>, app: tauri::AppHandle, id: String, export: bool) -> PlatformResult<bool> {
    use tauri_plugin_dialog::DialogExt;
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    if !state.is_running(&id)? { return Err(browser::error("请先打开环境，再导入或导出 Cookie")); }
    if export {
        let target = app.dialog().file().set_file_name("browser-cookies.json").add_filter("Cookie JSON（包含登录资料）", &["json"]).blocking_save_file();
        let Some(target) = target else { return Ok(false); };
        let path = target.into_path().map_err(|_| browser::error("请选择本机文件位置"))?;
        let cookies = state.cookies(&id,None).await?;
        let bytes = serde_json::to_vec_pretty(&cookies["cookies"]).map_err(|_| browser::error("无法导出 Cookie"))?;
        if bytes.len() > 5 * 1024 * 1024 { return Err(browser::error("Cookie 导出超过 5 MiB 限制")); }
        std::fs::write(path,bytes).map_err(|_| browser::error("无法保存 Cookie 文件"))?;
    } else {
        let source = app.dialog().file().add_filter("Cookie JSON / Netscape", &["json","txt"]).blocking_pick_file();
        let Some(source) = source else { return Ok(false); };
        let path = source.into_path().map_err(|_| browser::error("请选择本机 Cookie 文件"))?;
        use std::io::Read;
        let mut bytes = Vec::new();
        std::fs::File::open(path).map_err(|_| browser::error("无法读取 Cookie 文件"))?.take(5 * 1024 * 1024 + 1).read_to_end(&mut bytes).map_err(|_| browser::error("无法读取 Cookie 文件"))?;
        state.cookies(&id,Some(browser::cookies::parse(&bytes)?)).await?;
    }
    Ok(true)
}
/// Read-only view of one environment's cookies for the data inspector dialog.
/// A running environment is read through CDP so the values are exactly what the
/// browser holds; a stopped one is read from its profile on disk and decrypted
/// with the Windows user's DPAPI key. Values are returned to the renderer only
/// because the operator explicitly opened the inspector, and they are never
/// written to logs, operation records, exports or error messages.
#[tauri::command]
pub(crate) async fn browser_cookie_list(state: State<'_, BrowserState>, id: String) -> PlatformResult<Vec<CookieView>> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    if state.is_running(&id)? {
        let cookies = state.cookies(&id, None).await?;
        let items = cookies["cookies"].as_array().cloned().unwrap_or_default();
        if items.len() > 10_000 { return Err(browser::error("Cookie 数量超过查看限制")); }
        return Ok(items.iter().map(CookieView::from_live).collect());
    }
    browser::cookies_offline::read(&id)
}

#[tauri::command]
pub(crate) async fn browser_cookie_update(
    state: State<'_, BrowserState>,
    id: String,
    domain: String,
    name: String,
    path: String,
    value: String,
) -> PlatformResult<()> {
    browser::require_supported()?;
    if name.is_empty() || name.len() > 4096 || name.chars().any(|c| c.is_control() || "=;".contains(c)) {
        return Err(browser::error("Cookie 名称格式无效"));
    }
    if value.len() > 16384 || value.chars().any(char::is_control) {
        return Err(browser::error("Cookie 值格式无效（不能包含控制字符或超过 16 KiB）"));
    }
    if domain.is_empty() || domain.len() > 253 || domain.chars().any(|c| !c.is_ascii_alphanumeric() && !".-:[]".contains(c)) {
        return Err(browser::error("Cookie 域名无效"));
    }
    if !path.starts_with('/') || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err(browser::error("Cookie 路径无效"));
    }
    let _guard = state.operations.lock().await;
    if state.is_running(&id)? {
        let cookies = state.cookies(&id, None).await?;
        let items = cookies["cookies"].as_array().cloned().unwrap_or_default();
        let existing = items.iter().find(|item| {
            item["domain"].as_str() == Some(domain.as_str())
                && item["name"].as_str() == Some(name.as_str())
                && item["path"].as_str() == Some(path.as_str())
        }).ok_or_else(|| browser::error("未找到对应的 Cookie 条目，可能已过期或被移除"))?;
        let mut updated = serde_json::json!({
            "name": name,
            "value": value,
            "domain": domain,
            "path": path,
        });
        for field in ["secure", "httpOnly"] {
            if let Some(flag) = existing[field].as_bool() {
                updated[field] = serde_json::json!(flag);
            }
        }
        if let Some(same_site) = existing["sameSite"].as_str() {
            if matches!(same_site, "Strict" | "Lax" | "None") {
                updated["sameSite"] = serde_json::json!(same_site);
            }
        }
        if let Some(expires) = existing.get("expires").and_then(serde_json::Value::as_f64) {
            if expires.is_finite() && expires > 0.0 {
                updated["expires"] = serde_json::json!(expires);
            }
        }
        state.cookies(&id, Some(serde_json::Value::Array(vec![updated]))).await?;
        return Ok(());
    }
    let _lease = browser::profile_lease(&id)?;
    browser::cookies_offline::update(&id, &domain, &name, &path, &value)
}

#[tauri::command]
pub(crate) async fn browser_profile_inspect(
    state: State<'_, BrowserState>,
    id: String,
) -> PlatformResult<browser::profile_data::ProfileInspection> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    let disk = browser::profile_data::read_disk_inspection(&id)?;
    let running = state.is_running(&id)?;
    if running {
        match state.inspect(&id).await {
            Ok((tabs, local_storage)) => {
                let note = if local_storage.is_empty() {
                    if tabs.iter().any(|t| t.url.starts_with("http://") || t.url.starts_with("https://")) {
                        "已打开网页中暂未写入 LocalStorage 数据。".to_string()
                    } else {
                        "当前没有打开 http/https 网页标签页，访问目标站点后刷新即可读取 LocalStorage。".to_string()
                    }
                } else {
                    String::new()
                };
                return Ok(browser::profile_data::ProfileInspection {
                    running: true,
                    profile_bytes: disk.profile_bytes,
                    tabs,
                    local_storage,
                    local_storage_note: note,
                    history: disk.history,
                    bookmarks: disk.bookmarks,
                    extensions: disk.extensions,
                });
            }
            Err(_) => {
                return Ok(browser::profile_data::ProfileInspection {
                    running: true,
                    profile_bytes: disk.profile_bytes,
                    tabs: Vec::new(),
                    local_storage: Vec::new(),
                    local_storage_note: "该环境由其他窗口或外部进程打开，暂无法读取实时 LocalStorage。".to_string(),
                    history: disk.history,
                    bookmarks: disk.bookmarks,
                    extensions: disk.extensions,
                });
            }
        }
    }
    Ok(browser::profile_data::ProfileInspection {
        running: false,
        profile_bytes: disk.profile_bytes,
        tabs: Vec::new(),
        local_storage: Vec::new(),
        local_storage_note: "环境未运行。请先打开环境并访问目标站点，再点击刷新即可查看和修改实时 LocalStorage。".to_string(),
        history: disk.history,
        bookmarks: disk.bookmarks,
        extensions: disk.extensions,
    })
}

#[tauri::command]
pub(crate) async fn browser_local_storage_update(
    state: State<'_, BrowserState>,
    id: String,
    origin: String,
    key: String,
    value: String,
) -> PlatformResult<()> {
    browser::require_supported()?;
    if !(origin.starts_with("http://") || origin.starts_with("https://"))
        || origin.len() > 512
        || origin.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(browser::error("Origin 格式无效"));
    }
    if key.is_empty() || key.len() > 4096 || key.chars().any(char::is_control) {
        return Err(browser::error("LocalStorage 键名格式无效"));
    }
    if value.len() > 65536 {
        return Err(browser::error("LocalStorage 值超过 64 KiB 限制"));
    }
    let _guard = state.operations.lock().await;
    state.set_local_storage(&id, origin, key, value).await
}

#[tauri::command]
pub(crate) async fn browser_check_proxy(state: State<'_, BrowserState>, id: String) -> PlatformResult<String> {
    browser::require_supported()?;
    let _guard = state.operations.lock().await;
    let environment = model::get(&id)?;
    model::validate(&environment.config)?;
    let relay = if environment.config.proxy.kind != "direct" { Some(browser::proxy::start(environment.config.proxy.clone(),model::password(&id)?).await?) } else { None };
    let mut builder = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(10)).timeout(std::time::Duration::from_secs(20));
    if let Some(relay) = &relay { builder = builder.proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{}",relay.port)).map_err(|_| browser::error("代理检测配置失败"))?); }
    let client = builder.build().map_err(|_| browser::error("代理检测配置失败"))?;
    // Explicit user action only. The fixed endpoint receives the selected exit IP.
    let mut response = client.get("https://api.ipify.org?format=json").send().await.map_err(|_| browser::error("出口 IP 检测失败，请检查代理地址、认证及网络连接"))?;
    if !response.status().is_success() { return Err(browser::error("出口 IP 服务暂不可用")); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| browser::error("出口 IP 响应读取失败"))? {
        if bytes.len() + chunk.len() > 4096 { return Err(browser::error("出口 IP 响应无效")); } bytes.extend_from_slice(&chunk);
    }
    let result: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| browser::error("出口 IP 响应无效"))?;
    let ip = result["ip"].as_str().ok_or(browser::error("出口 IP 响应无效"))?.parse::<std::net::IpAddr>().map_err(|_| browser::error("出口 IP 响应无效"))?;
    Ok(ip.to_string())
}
#[tauri::command]
pub(crate) async fn browser_import_kernel(state: State<'_, BrowserState>, app: tauri::AppHandle, version: String) -> PlatformResult<bool> {
    use tauri_plugin_dialog::DialogExt;
    browser::require_supported()?;
    let selection = app.dialog().file().add_filter("Chrome for Testing 官方 ZIP", &["zip"]).blocking_pick_file();
    let Some(path) = selection else { return Ok(false); };
    let path = path.into_path().map_err(|_| browser::error("请选择本机内核 ZIP 文件"))?;
    kernel::install(state.kernel.clone(), &version, Some(path)).await?;
    Ok(true)
}
