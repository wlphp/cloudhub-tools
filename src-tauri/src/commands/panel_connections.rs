use crate::core::{repositories::panel_connections as panel_repository, storage::open_db};
use crate::core::error::{PlatformError, PlatformResult};
use crate::{decrypt_secret, encrypt_secret, ExportPanelConnection, ImportPanelConnection, PanelConnection, PanelConnectionInput};
use chrono::Utc;
use md5::{Digest, Md5};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub(crate) fn reveal_panel_api_key(id: i64) -> PlatformResult<String> {
    if id <= 0 { return Err("无效的面板标识".into()); }
    let (_, ciphertext) = panel_repository::load_with_secret(&open_db()?, id).map_err(|_| "读取面板密钥失败")?;
    decrypt_secret(&ciphertext).map_err(|_| "解密面板密钥失败".into())
}

#[tauri::command]
pub(crate) fn list_panel_connections() -> PlatformResult<Vec<PanelConnection>> { panel_repository::list(&open_db()?).map_err(Into::into) }

#[tauri::command]
pub(crate) fn update_panel_connection_order(ids: Vec<i64>) -> PlatformResult<()> {
    let mut conn = open_db()?;
    Ok(panel_repository::update_order(&mut conn, &ids, chrono::Utc::now().timestamp_millis())?)
}

#[tauri::command]
pub(crate) fn delete_panel_connection(id: i64) -> PlatformResult<()> { panel_repository::delete(&open_db()?, id, chrono::Utc::now().timestamp_millis()).map_err(Into::into) }

#[tauri::command]
pub(crate) fn update_panel_connection_remark(id: i64, remark: Option<String>) -> PlatformResult<PanelConnection> {
    let remark = remark.and_then(|value| (!value.trim().is_empty()).then(|| value.trim().to_string()));
    Ok(panel_repository::update_remark(&open_db()?, id, remark, chrono::Utc::now().timestamp_millis())?)
}

#[tauri::command]
pub(crate) fn update_panel_connection_proxy(id: i64, proxy_id: Option<String>) -> PlatformResult<PanelConnection> {
    if id <= 0 { return Err("无效的面板标识".into()); }
    let proxy_id = proxy_id.and_then(|value| {
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    });
    Ok(panel_repository::update_proxy(&open_db()?, id, proxy_id, chrono::Utc::now().timestamp_millis())?)
}

fn normalize_panel_url(value: &str) -> Result<String, String> {
    let url = value.trim().trim_end_matches('/');
    if !(url.starts_with("http://") || url.starts_with("https://")) { return Err("面板 URL 必须以 http:// 或 https:// 开头".into()); }
    let rest = &url[url.find("://").unwrap_or(0) + 3..];
    if rest.split(['/', '?', '#']).next().unwrap_or_default().is_empty() { return Err("面板 URL 缺少主机地址，例如 https://192.168.1.2:8888".into()); }
    // 宝塔/aPanel 普遍带面板入口路径（https://host:port/7687963a），这类地址照单全收：
    // 后续 API 路径是拼在这个基址后面的，砍掉入口路径反而连不上。只挡掉 ? 和 #——
    // 它们留在基址里会把追加的 API 路径整段截断，得到的 URL 必然是坏的。
    if rest.contains('?') || rest.contains('#') { return Err("面板 URL 不能包含 ? 或 #；只保留协议、主机和路径".into()); }
    Ok(url.to_string())
}

fn panel_sign(api_key: &str) -> (String, String) {
    let request_time = Utc::now().timestamp().to_string();
    let api_key_md5 = format!("{:x}", Md5::digest(api_key.as_bytes()));
    let request_token = format!("{:x}", Md5::digest(format!("{request_time}{api_key_md5}").as_bytes()));
    (request_time, request_token)
}

async fn panel_api_post(
    panel_url: &str,
    api_key: &str,
    path: &str,
    extra_params: &[(&str, &str)],
    allow_insecure_tls: bool,
    proxy_id: Option<&str>,
    timeout_secs: u64,
) -> Result<Value, String> {
    let (request_time, request_token) = panel_sign(api_key);
    let mut data = BTreeMap::new();
    data.insert("request_time", request_time);
    data.insert("request_token", request_token);
    for (key, value) in extra_params {
        data.insert(*key, (*value).to_string());
    }
    let client = crate::core::network::http_client_for_proxy_id_with(proxy_id, |builder| {
        builder.danger_accept_invalid_certs(allow_insecure_tls)
    })
    .map_err(|error| format!("创建面板客户端失败: {error}"))?;
    let response = client
        .post(format!("{panel_url}{path}"))
        .form(&data)
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .send()
        .await
        .map_err(|error| {
            if !allow_insecure_tls && error.to_string().to_lowercase().contains("certificate") {
                "连接面板失败：HTTPS 证书不受信任。若这是确认可信的自签名面板，请勾选“允许不受信任 HTTPS 证书”后重试。".to_string()
            } else {
                format!("连接面板失败: {error}")
            }
        })?;
    let status = response.status();
    let text = response.text().await.map_err(|error| format!("读取面板响应失败: {error}"))?;
    let data: Value = serde_json::from_str(&text).map_err(|_| {
        if status.is_success() {
            "面板未返回 JSON；请确认 URL、API 密钥及 API IP 白名单".to_string()
        } else {
            format!("面板请求失败：HTTP {status}")
        }
    })?;
    if !status.is_success() || data.get("status").and_then(Value::as_bool) == Some(false) {
        return Err(data
            .get("msg")
            .or_else(|| data.get("message"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("面板请求失败：HTTP {status}")));
    }
    Ok(data)
}

async fn panel_api_request(panel_url: &str, api_key: &str, path: &str, allow_insecure_tls: bool, proxy_id: Option<&str>) -> Result<Value, String> {
    panel_api_post(panel_url, api_key, path, &[], allow_insecure_tls, proxy_id, 12).await
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PanelEditionInfo {
    ov: i64,
    label: &'static str,
    server_id: Option<String>,
}

fn edition_label_from_ov(ov: i64) -> Option<&'static str> {
    match ov {
        0 => Some("免费版"),
        1 => Some("专业版"),
        2 => Some("企业版"),
        _ => None,
    }
}

fn parse_ov_value(value: Option<&Value>) -> Option<i64> {
    let raw = match value? {
        Value::Number(number) => number.as_i64()?,
        Value::String(text) => text.trim().parse::<i64>().ok()?,
        _ => return None,
    };
    edition_label_from_ov(raw).map(|_| raw)
}

fn edition_from_soft_list(data: &Value, now_secs: i64) -> Option<i64> {
    let ltd = panel_number(data.get("ltd")).map(|value| value as i64);
    let pro = panel_number(data.get("pro")).map(|value| value as i64);
    if ltd.is_some_and(|expiry| expiry > now_secs) {
        return Some(2);
    }
    if pro.is_some_and(|expiry| expiry > now_secs) {
        return Some(1);
    }
    if ltd.is_some() || pro.is_some() {
        return Some(0);
    }
    None
}

async fn query_bt_panel_ov(server_id: &str) -> Option<i64> {
    let trimmed = server_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .build()
        .ok()?;
    let response = client
        .post("https://dj.bt.cn/index/get_panel_ov")
        .form(&[("server_id_list", trimmed)])
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body: Value = response.json().await.ok()?;
    if body.get("status").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    parse_ov_value(body.get("data").and_then(|map| map.get(trimmed)))
}

async fn detect_panel_edition(panel_url: &str, api_key: &str, allow_insecure_tls: bool, proxy_id: Option<&str>) -> Option<PanelEditionInfo> {
    // 参考 aaPanel/bt-client：通过 get_soft_list 读取 serverid 与本地授权字段，再向 dj.bt.cn 查询官方 ov（0 免费 / 1 专业 / 2 企业）。
    let soft_list = panel_api_post(
        panel_url,
        api_key,
        "/plugin?action=get_soft_list",
        &[("p", "1"), ("type", "8"), ("force", "0"), ("query", ""), ("row", "1")],
        allow_insecure_tls,
        proxy_id,
        6,
    )
    .await
    .ok()?;
    let server_id = soft_list
        .get("serverid")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let now_secs = Utc::now().timestamp();
    let local_ov = edition_from_soft_list(&soft_list, now_secs);
    let remote_ov = match server_id.as_deref() {
        Some(id) => query_bt_panel_ov(id).await,
        None => None,
    };
    let ov = match (remote_ov, local_ov) {
        (Some(ov @ (1 | 2)), _) => Some(ov),
        (Some(0), Some(local @ (1 | 2))) => Some(local),
        (Some(0), _) => Some(0),
        (None, local) => local,
        (other, _) => other,
    }?;
    Some(PanelEditionInfo {
        ov,
        label: edition_label_from_ov(ov)?,
        server_id,
    })
}

fn panel_summary_with_edition(
    data: &Value,
    detected: Option<&PanelEditionInfo>,
    previous_summary: Option<&Value>,
    now_ms: i64,
) -> Value {
    let mut summary = panel_summary(data);
    if let Some(obj) = summary.as_object_mut() {
        if let Some(info) = detected {
            obj.insert("ov".into(), json!(info.ov));
            obj.insert("edition".into(), json!(info.label));
            obj.insert("ov_checked_at".into(), json!(now_ms));
            if let Some(server_id) = &info.server_id {
                obj.insert("server_id".into(), json!(server_id));
            }
        } else if let Some(prev) = previous_summary {
            for key in ["ov", "edition", "ov_checked_at", "server_id"] {
                if let Some(value) = prev.get(key) {
                    obj.insert(key.into(), value.clone());
                }
            }
        }
    }
    summary
}

fn should_refresh_panel_edition(summary: &Value, now_ms: i64) -> bool {
    let has_valid_ov = parse_ov_value(summary.get("ov")).is_some();
    let checked_at = summary.get("ov_checked_at").and_then(Value::as_i64).unwrap_or(0);
    !has_valid_ov || now_ms.saturating_sub(checked_at) >= 120_000
}

fn panel_field<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|key| value.get(*key))
}

fn panel_number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => {
            let mut token = String::new();
            let mut started = false;
            for character in text.chars() {
                if character.is_ascii_digit() || character == '.' || (character == '-' && !started) {
                    token.push(character);
                    started = true;
                } else if started {
                    break;
                }
            }
            token.parse().ok()
        }
        _ => None,
    }
}

fn panel_summary(data: &Value) -> Value {
    let load = data.get("load").or_else(|| data.get("load_average"));
    let load_value = |name: &str, index: usize| match load {
        Some(Value::Object(_)) => panel_number(load.and_then(|value| value.get(name))),
        Some(Value::Array(values)) => panel_number(values.get(index)),
        _ => None,
    };

    let cpu = data.get("cpu");
    let cpu_value = |keys: &[&str], index: usize| match cpu {
        Some(Value::Object(_)) => panel_number(cpu.and_then(|value| panel_field(value, keys))),
        Some(Value::Array(values)) => panel_number(values.get(index)),
        _ => None,
    };

    let memory = data.get("mem").or_else(|| data.get("memory"));
    let memory_used = memory.and_then(|value| panel_number(panel_field(value, &["memRealUsed", "used", "realUsed", "used_mb"])));
    let memory_total = memory.and_then(|value| panel_number(panel_field(value, &["memTotal", "total", "total_mb"])));
    let memory_percent = match (memory_used, memory_total) {
        (Some(used), Some(total)) if total > 0.0 => Some((used / total * 100.0).clamp(0.0, 100.0)),
        _ => None,
    };

    let disks = data.get("disk").and_then(Value::as_array).map(|items| items.iter().map(|item| {
        let disk_size = item.get("size").and_then(Value::as_array);
        let used = panel_field(item, &["used", "use"]).cloned().or_else(|| disk_size.and_then(|size| size.get(1).cloned()));
        let total = panel_field(item, &["total", "size_total"]).cloned().or_else(|| disk_size.and_then(|size| size.first().cloned()));
        let percent = panel_number(panel_field(item, &["used_percent", "percent", "usage"])).or_else(|| disk_size.and_then(|size| panel_number(size.get(3))));
        json!({
            "path": panel_field(item, &["path", "rname", "mount"]).cloned().unwrap_or(json!("")),
            "used": used,
            "total": total,
            "used_percent": percent
        })
    }).collect::<Vec<_>>()).unwrap_or_default();
    let disk = disks.iter().find(|item| item.get("path").and_then(Value::as_str) == Some("/")).cloned().or_else(|| disks.first().cloned()).unwrap_or(json!({}));

    let network = data.get("network");
    let network_up = panel_number(data.get("up")).or_else(|| network.and_then(|value| panel_number(panel_field(value, &["up", "upload"]))));
    let network_down = panel_number(data.get("down")).or_else(|| network.and_then(|value| panel_number(panel_field(value, &["down", "download"]))));

    json!({
        "title": data.get("title").or_else(|| data.get("hostname")).cloned().unwrap_or(json!("")),
        "version": data.get("version").or_else(|| data.get("panel_version")).cloned().unwrap_or(json!("")),
        "load": { "one": load_value("one", 0), "five": load_value("five", 1), "fifteen": load_value("fifteen", 2) },
        "network": { "up": network_up, "down": network_down, "unit": "KB/s" },
        "cpu": { "used_percent": cpu_value(&["used_percent", "usage", "used", "cpuRealUsed"], 0), "cores": cpu_value(&["cores", "cpuNum", "count"], 1) },
        "mem": { "used": memory_used, "total": memory_total, "used_percent": memory_percent, "unit": "MB" },
        "disk": {
            "path": disk.get("path").cloned().unwrap_or(json!("")),
            "used": disk.get("used").cloned(),
            "total": disk.get("total").cloned(),
            "used_percent": disk.get("used_percent").cloned(),
            "volumes": disks
        }
    })
}

fn load_panel_connection(id: i64) -> Result<(PanelConnection, String), String> {
    let (panel, ciphertext) = panel_repository::load_with_secret(&open_db()?, id)?;
    Ok((panel, decrypt_secret(&ciphertext)?))
}

/// Read-only monitoring path. Do not retain or expose the environment response (it contains secrets).
#[cfg(any(desktop, mobile))]
async fn monitor_request(client: &reqwest::Client, panel: &PanelConnection, api_key: &str, action: &str) -> Result<Value, ()> {
    let (request_time, request_token)=panel_sign(api_key);
    let mut response=client.post(format!("{}/system?action={action}",panel.panel_url))
        .form(&[("request_time",request_time),("request_token",request_token)])
        .send().await.map_err(|_|())?;
    if !response.status().is_success() || response.content_length().is_some_and(|n|n>2*1024*1024) { return Err(()); }
    let mut bytes=zeroize::Zeroizing::new(Vec::new());
    while let Some(chunk)=response.chunk().await.map_err(|_|())? {
        if bytes.len()+chunk.len()>2*1024*1024 { return Err(()); }
        bytes.extend_from_slice(&chunk);
    }
    let data:Value=serde_json::from_slice(&bytes).map_err(|_|())?;
    if !data.is_object() || data.get("status").and_then(Value::as_bool)==Some(false) { return Err(()); }
    Ok(data)
}
#[cfg(any(desktop, mobile))]
pub(crate) async fn monitor_panel(id: i64) -> Result<(Value, Option<Vec<(String, bool)>>), ()> {
    let (panel, api_key) = load_panel_connection(id).map_err(|_| ())?;
    let api_key = zeroize::Zeroizing::new(api_key);
    normalize_panel_url(&panel.panel_url).map_err(|_|())?;
    let client = crate::core::network::http_client_for_proxy_id_with(panel.proxy_id.as_deref(), |builder| {
        builder
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(12))
            .danger_accept_invalid_certs(panel.allow_insecure_tls)
    })
    .map_err(|_| ())?;
    let metrics = monitor_request(&client,&panel,&api_key,"GetNetWork").await?;
    if !["cpu","mem","memory","disk"].iter().any(|key|metrics.get(*key).is_some()) { return Err(()); }
    let services = monitor_request(&client,&panel,&api_key,"GetConcifInfo").await.ok().map(|data| {
        ["web", "mysql", "redis", "memcached", "pure-ftpd"].iter().filter_map(|name| {
            let service = data.get(*name)?;
            if service.get("setup").and_then(Value::as_bool) != Some(true) { return None; }
            service.get("status").and_then(Value::as_bool).map(|running| (name.to_string(), running))
        }).collect()
    });
    Ok((panel_summary(&metrics), services))
}

#[tauri::command]
pub(crate) async fn save_panel_connection(input: PanelConnectionInput) -> PlatformResult<PanelConnection> {
    let name = input.name.trim(); let panel_url = normalize_panel_url(&input.panel_url)?;
    if name.is_empty() { return Err("请填写面板名称".into()); }
    let existing = input.id.map(|id| panel_repository::existing_api_key(&open_db()?, id)).transpose()?.flatten();
    let previous_summary = input.id.and_then(|id| open_db().ok().and_then(|conn| panel_repository::get(&conn, id).ok())).map(|panel| panel.summary);
    let api_key_ciphertext = match input.api_key.as_deref().map(str::trim).filter(|value| !value.is_empty()) { Some(key) => encrypt_secret(key)?, None => existing.ok_or_else(|| "首次绑定需要填写面板 API 密钥".to_string())? };
    let api_key = decrypt_secret(&api_key_ciphertext)?;
    let now = Utc::now().timestamp_millis();
    // 保存前实时调一次面板 API 验证连通性。失败不再直接拦死：原因交回界面让用户决定，
    // 确认「仍要保存」后带 force 重新提交，面板照常入库，只是标记为未验证。
    let (summary, unverified) = match panel_api_request(&panel_url, &api_key, "/system?action=GetNetWork", input.allow_insecure_tls, input.proxy_id.as_deref()).await {
        Ok(data) => {
            let detected = detect_panel_edition(&panel_url, &api_key, input.allow_insecure_tls, input.proxy_id.as_deref()).await;
            (panel_summary_with_edition(&data, detected.as_ref(), previous_summary.as_ref(), now), None)
        }
        Err(reason) if input.force == Some(true) => (previous_summary.unwrap_or_else(|| json!({})), Some(reason)),
        Err(reason) => return Err(PlatformError { kind: "platform-error", code: "panel-probe", message: reason, retryable: false }),
    };
    let conn = open_db()?;
    Ok(panel_repository::save(&conn, &input, name, &panel_url, &api_key_ciphertext, &serde_json::to_string(&summary).map_err(|e| e.to_string())?, unverified.as_deref(), now)?)
}

#[tauri::command]
pub(crate) async fn refresh_panel_connection(id: i64) -> PlatformResult<PanelConnection> {
    let (panel, api_key) = load_panel_connection(id)?;
    let now = Utc::now().timestamp_millis();
    let result = panel_api_request(&panel.panel_url, &api_key, "/system?action=GetNetWork", panel.allow_insecure_tls, panel.proxy_id.as_deref()).await;
    match result {
        Ok(data) => {
            let detected = if should_refresh_panel_edition(&panel.summary, now) {
                detect_panel_edition(&panel.panel_url, &api_key, panel.allow_insecure_tls, panel.proxy_id.as_deref()).await
            } else {
                None
            };
            let summary = panel_summary_with_edition(&data, detected.as_ref(), Some(&panel.summary), now);
            let conn = open_db()?;
            panel_repository::mark_refresh_success(&conn, id, &serde_json::to_string(&summary).map_err(|e| e.to_string())?, now)?;
            Ok(panel_repository::get(&conn, id)?)
        }
        Err(error) => {
            let conn = open_db()?;
            panel_repository::mark_refresh_failure(&conn, id, &error, now)?;
            Ok(panel_repository::get(&conn, id)?)
        }
    }
}

#[tauri::command]
pub(crate) async fn panel_temporary_login(id: i64) -> PlatformResult<String> {
    let (panel, api_key) = load_panel_connection(id)?; let data = panel_api_request(&panel.panel_url, &api_key, "/config?action=get_tmp_token", panel.allow_insecure_tls, panel.proxy_id.as_deref()).await?;
    let token = data.get("msg").or_else(|| data.get("token")).and_then(Value::as_str).filter(|value| !value.is_empty()).ok_or("面板未返回临时登录令牌")?;
    Ok(format!("{}/login?tmp_token={}", panel.panel_url, token))
}

/// Opens a short-lived panel login without returning its bearer token to the
/// WebView. The URL is handed directly from Rust to the native opener plugin.
#[tauri::command]
pub(crate) async fn open_panel_temporary_login(app: tauri::AppHandle, id: i64) -> PlatformResult<()> {
    let url = panel_temporary_login(id).await?;
    let parsed = reqwest::Url::parse(&url).map_err(|_| "面板返回的临时登录地址无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host().is_none() {
        return Err("面板返回的临时登录地址无效".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|_| "无法打开面板临时登录页面".into())
}

#[tauri::command]
pub(crate) fn export_panel_connections_file(panel_ids: Option<Vec<i64>>) -> PlatformResult<String> {
    let conn = open_db()?;
    let selected_ids = panel_ids.filter(|ids| !ids.is_empty());
    let rows = panel_repository::export_rows(&conn)?;
    let mut panels = Vec::new();
    for row in rows {
        if selected_ids.as_ref().is_some_and(|ids| !ids.contains(&row.id)) { continue; }
        panels.push(ExportPanelConnection { name: row.name, panel_url: row.panel_url, sort_order: row.sort_order, api_key: decrypt_secret(&row.ciphertext)?, allow_insecure_tls: row.allow_insecure_tls, monitor_enabled: row.monitor_enabled, group_name: row.group_name, source_account_id: row.source_account_id, source_asset_key: row.source_asset_key, remark: row.remark, proxy_id: row.proxy_id });
    }
    if panels.is_empty() { return Err("未找到选择的面板".into()); }
    let base = dirs::home_dir().unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let desktop = base.join("Desktop");
    let dir = if desktop.exists() { desktop } else { base };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("cloudhub-tools-panels-{}.json", Utc::now().format("%Y%m%d-%H%M%S")));
    let payload = json!({
        "format": "cloudhub-tools-panel-export",
        "version": 1,
        "encryption": "plaintext",
        "api_key_exported": true,
        "exported_at": Utc::now().to_rfc3339(),
        "panels": panels,
    });
    std::fs::write(&path, serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) fn import_panel_connections(panels: Vec<ImportPanelConnection>) -> PlatformResult<usize> {
    if panels.is_empty() { return Err("导入文件中没有面板配置".into()); }
    let conn = open_db()?;
    let now = Utc::now().timestamp_millis();
    let mut imported = 0usize;
    for (index, panel) in panels.into_iter().enumerate() {
        let name = panel.name.trim();
        let panel_url = normalize_panel_url(&panel.panel_url)?;
        if name.is_empty() || panel.api_key.trim().is_empty() { return Err(format!("第 {} 条面板缺少名称或 API 密钥", index + 1).into()); }
        let ciphertext = encrypt_secret(panel.api_key.trim())?;
        // 旧导出文件与旧客户端没有该字段，默认保持参与监控，避免导入后静默停止巡检。
        let monitor_enabled = panel.monitor_enabled.unwrap_or(true);
        let existing_id = panel_repository::id_by_url(&conn, &panel_url)?;
        match existing_id {
            Some(id) => panel_repository::import_update(&conn, id, name, &ciphertext, panel.sort_order.unwrap_or(0).max(0), panel.allow_insecure_tls.unwrap_or(false), monitor_enabled, panel.group_name.as_deref(), panel.source_account_id, panel.source_asset_key.as_deref(), panel.remark.as_deref(), panel.proxy_id.as_deref(), now)?,
            None => panel_repository::import_insert(&conn, name, &panel_url, &ciphertext, panel.sort_order.unwrap_or(0).max(0), panel.allow_insecure_tls.unwrap_or(false), monitor_enabled, panel.group_name.as_deref(), panel.source_account_id, panel.source_asset_key.as_deref(), panel.remark.as_deref(), panel.proxy_id.as_deref(), now)?,
        };
        imported += 1;
    }
    Ok(imported)
}

#[cfg(test)]
mod tests {
    use super::{
        edition_from_soft_list, edition_label_from_ov, normalize_panel_url,
        panel_summary_with_edition, parse_ov_value, should_refresh_panel_edition, PanelEditionInfo,
    };
    use serde_json::json;

    #[test]
    fn keeps_panel_entrance_paths_intact() {
        // 宝塔/aPanel 的面板入口路径要原样留在基址里，否则拼出来的 API 地址是错的。
        assert_eq!(normalize_panel_url("https://49.7.209.1:10430/7687963a").unwrap(), "https://49.7.209.1:10430/7687963a");
        assert_eq!(normalize_panel_url("https://49.7.209.1:10430/7687963a/").unwrap(), "https://49.7.209.1:10430/7687963a");
        assert_eq!(normalize_panel_url("http://192.168.1.2:8888/a/b/c").unwrap(), "http://192.168.1.2:8888/a/b/c");
        // 没有入口路径的裸地址同样要能存。
        assert_eq!(normalize_panel_url("https://192.168.1.2:8888").unwrap(), "https://192.168.1.2:8888");
        assert_eq!(normalize_panel_url(" http://panel.example.com/ ").unwrap(), "http://panel.example.com");
        assert_eq!(normalize_panel_url("https://[2001:db8::1]:8888/entrance").unwrap(), "https://[2001:db8::1]:8888/entrance");
    }

    #[test]
    fn rejects_only_input_that_cannot_build_an_api_url() {
        // 追加 API 路径时 ? 和 # 会把后面的内容整段截断，这两种必须挡住并说清原因。
        assert!(normalize_panel_url("https://host/entry?x=1").is_err());
        assert!(normalize_panel_url("https://host/entry#frag").is_err());
        assert!(normalize_panel_url("ftp://host/entry").is_err());
        assert!(normalize_panel_url("panel.example.com/entry").is_err());
        assert!(normalize_panel_url("https:///entry").is_err());
    }

    #[test]
    fn resolves_panel_edition_from_ov_and_soft_list() {
        assert_eq!(edition_label_from_ov(0), Some("免费版"));
        assert_eq!(edition_label_from_ov(1), Some("专业版"));
        assert_eq!(edition_label_from_ov(2), Some("企业版"));
        assert_eq!(edition_label_from_ov(9), None);

        assert_eq!(parse_ov_value(Some(&json!(1))), Some(1));
        assert_eq!(parse_ov_value(Some(&json!("2"))), Some(2));
        assert_eq!(parse_ov_value(Some(&json!(-1))), None);

        let now = 1_800_000_000;
        assert_eq!(edition_from_soft_list(&json!({ "ltd": now + 1000, "pro": now + 500 }), now), Some(2));
        assert_eq!(edition_from_soft_list(&json!({ "ltd": -1, "pro": now + 500 }), now), Some(1));
        assert_eq!(edition_from_soft_list(&json!({ "ltd": -1, "pro": -1 }), now), Some(0));
        assert_eq!(edition_from_soft_list(&json!({ "serverid": "abc" }), now), None);
    }

    #[test]
    fn summary_updates_or_preserves_panel_edition() {
        let metrics = json!({ "version": "13.2.0" });
        let pro = PanelEditionInfo {
            ov: 1,
            label: "专业版",
            server_id: Some("srv-1".into()),
        };
        let first = panel_summary_with_edition(&metrics, Some(&pro), None, 10_000);
        assert_eq!(first.get("ov"), Some(&json!(1)));
        assert_eq!(first.get("edition"), Some(&json!("专业版")));
        assert_eq!(first.get("server_id"), Some(&json!("srv-1")));
        assert!(!should_refresh_panel_edition(&first, 50_000));
        assert!(should_refresh_panel_edition(&first, 200_000));

        // 临时探测失败时保留上一次已识别的版本信息
        let preserved = panel_summary_with_edition(&metrics, None, Some(&first), 200_000);
        assert_eq!(preserved.get("ov"), Some(&json!(1)));
        assert_eq!(preserved.get("edition"), Some(&json!("专业版")));
    }
}
