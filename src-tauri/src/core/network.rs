use std::{collections::HashMap, ffi::OsString, sync::{OnceLock, RwLock}};

use serde::{Deserialize, Serialize};

const PREF_KEY: &str = "network.global_proxy";

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub enabled: bool,
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyPoolConfig {
    pub enabled: bool,
    #[serde(default)]
    pub proxies: Vec<ProxyEntry>,
    #[serde(default)]
    pub selected_id: Option<String>,
    // Legacy single-proxy fields are read once and migrated on the next save.
    #[serde(default, skip_serializing)]
    pub url: String,
    #[serde(default, skip_serializing)]
    pub username: String,
    #[serde(default, skip_serializing)]
    pub password: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyEntry {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub location: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyPoolStatus {
    pub enabled: bool,
    pub selected_id: Option<String>,
    pub proxies: Vec<ProxyEntryStatus>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyEntryStatus {
    pub id: String,
    pub name: String,
    pub url: String,
    pub auth_configured: bool,
    pub location: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyCandidate {
    pub url: String,
    pub source: String,
    pub enabled: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRoute {
    pub used: bool,
    pub mode: String,
    pub url: Option<String>,
    pub name: Option<String>,
}

fn active() -> &'static RwLock<Option<ProxyPoolConfig>> {
    static ACTIVE: OnceLock<RwLock<Option<ProxyPoolConfig>>> = OnceLock::new();
    ACTIVE.get_or_init(|| RwLock::new(None))
}

fn original_proxy_env() -> &'static HashMap<&'static str, Option<OsString>> {
    static ORIGINAL: OnceLock<HashMap<&'static str, Option<OsString>>> = OnceLock::new();
    ORIGINAL.get_or_init(|| ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]
        .into_iter().map(|key| (key, std::env::var_os(key))).collect())
}

fn normalize_url(raw: &str) -> Result<String, String> {
    if raw.len() > 512 || raw.chars().any(char::is_control) {
        return Err("代理地址无效".into());
    }
    let raw = raw.trim();
    let parsed = reqwest::Url::parse(raw).map_err(|_| "请输入有效的 HTTP/HTTPS/SOCKS 代理地址")?;
    if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h" | "socks4" | "socks4a")
        || parsed.host_str().is_none()
        || parsed.port() == Some(0)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !matches!(parsed.path(), "" | "/")
    {
        return Err("仅支持不含认证信息的 HTTP/HTTPS/SOCKS 代理地址，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808".into());
    }
    Ok(parsed.to_string())
}

fn proxy_url(config: &ProxyConfig) -> Result<String, String> {
    let mut url = reqwest::Url::parse(&normalize_url(&config.url)?)
        .map_err(|_| "代理地址无效")?;
    if !config.username.is_empty() {
        url.set_username(&config.username).map_err(|_| "代理用户名无效")?;
        url.set_password(Some(&config.password)).map_err(|_| "代理认证信息无效")?;
    }
    Ok(url.to_string())
}

fn set_process_proxy(config: Option<&ProxyConfig>) -> Result<(), String> {
    let original = original_proxy_env();
    let value = config.filter(|config| config.enabled).map(proxy_url).transpose()?;
    for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"] {
        if let Some(value) = &value { std::env::set_var(key, value); }
        else if let Some(Some(value)) = original.get(key) { std::env::set_var(key, value); }
        else { std::env::remove_var(key); }
    }
    if value.is_some() {
        for key in ["NO_PROXY", "no_proxy"] {
            let existing = original.get(key).and_then(Option::as_ref).and_then(|value| value.to_str()).unwrap_or("");
            let merged = if existing.is_empty() { "localhost,127.0.0.1,::1".to_string() } else { format!("{existing},localhost,127.0.0.1,::1") };
            std::env::set_var(key, merged);
        }
    } else {
        for key in ["NO_PROXY", "no_proxy"] {
            if let Some(Some(value)) = original.get(key) { std::env::set_var(key, value); }
            else { std::env::remove_var(key); }
        }
    }
    Ok(())
}

pub fn initialize(conn: &rusqlite::Connection) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    let encrypted: Option<String> = conn.query_row(
        "SELECT value FROM client_preferences WHERE key=?1", [PREF_KEY], |row| row.get(0),
    ).optional().map_err(|_| "读取全局代理配置失败")?;
    let config = encrypted.map(|value| {
        let plaintext = crate::core::crypto::decrypt_secret(&value).map_err(|_| "解密全局代理配置失败")?;
        let pool = serde_json::from_str::<ProxyPoolConfig>(&plaintext).map_err(|_| "全局代理配置格式无效".to_string())?;
        Ok::<ProxyPoolConfig, String>(migrate_legacy_pool(pool))
    }).transpose()?;
    let selected = config.as_ref().filter(|pool| pool.enabled).and_then(selected_proxy).map(|proxy| ProxyConfig {
        enabled: true, url: proxy.url.clone(), username: proxy.username.clone(), password: proxy.password.clone(),
    });
    if let Some(proxy) = selected.as_ref() { let _ = normalize_url(&proxy.url)?; }
    set_process_proxy(selected.as_ref())?;
    *active().write().map_err(|_| "全局代理状态不可用")? = config;
    Ok(())
}

fn selected_proxy(pool: &ProxyPoolConfig) -> Option<&ProxyEntry> {
    pool.selected_id.as_deref().and_then(|id| pool.proxies.iter().find(|proxy| proxy.id == id))
}

pub fn migrate_legacy_pool(mut pool: ProxyPoolConfig) -> ProxyPoolConfig {
    if pool.proxies.is_empty() && !pool.url.trim().is_empty() {
        let id = "legacy-proxy".to_string();
        pool.proxies.push(ProxyEntry { id: id.clone(), name: "旧版代理".into(), url: pool.url.clone(), username: pool.username.clone(), password: pool.password.clone(), location: String::new() });
        pool.selected_id = Some(id);
        pool.url.clear(); pool.username.clear(); pool.password.clear();
    }
    pool
}

pub fn pool_status(pool: Option<&ProxyPoolConfig>) -> ProxyPoolStatus {
    let pool = pool.cloned().unwrap_or_default();
    ProxyPoolStatus {
        enabled: pool.enabled,
        selected_id: pool.selected_id.clone(),
        proxies: pool.proxies.iter().map(|proxy| ProxyEntryStatus {
            id: proxy.id.clone(), name: proxy.name.clone(),
            url: normalize_url(&proxy.url).unwrap_or_default(),
            auth_configured: !proxy.username.is_empty(),
            location: proxy.location.clone(),
        }).collect(),
    }
}

pub fn save_pool(conn: &rusqlite::Connection, mut pool: ProxyPoolConfig) -> Result<ProxyPoolStatus, String> {
    if pool.proxies.len() > 50 { return Err("代理池最多保存 50 个代理".into()); }
    let mut ids = std::collections::HashSet::new();
    for proxy in &mut pool.proxies {
        proxy.id = proxy.id.trim().to_string();
        proxy.name = proxy.name.trim().to_string();
        proxy.location = proxy.location.trim().chars().filter(|c| !c.is_control()).take(120).collect();
        if proxy.id.is_empty() || proxy.id.len() > 64 || !ids.insert(proxy.id.clone()) { return Err("代理标识无效或重复".into()); }
        if proxy.name.is_empty() || proxy.name.len() > 80 || proxy.name.chars().any(char::is_control) { return Err("代理名称需为 1-80 个字符".into()); }
        proxy.url = normalize_url(&proxy.url)?;
        if proxy.username.len() > 256 || proxy.password.len() > 1024
            || proxy.username.chars().any(char::is_control) || proxy.password.chars().any(char::is_control)
            || proxy.username.is_empty() != proxy.password.is_empty() { return Err("代理认证信息无效；用户名与密码需同时填写".into()); }
    }
    if pool.selected_id.as_ref().is_some_and(|id| !pool.proxies.iter().any(|proxy| &proxy.id == id)) { return Err("所选代理不在代理池中".into()); }
    if pool.enabled && pool.selected_id.is_none() { return Err("启用全局代理前，请先选择一个代理".into()); }
    let selected = selected_proxy(&pool);
    if pool.enabled { if let Some(proxy) = selected { proxy_url(&ProxyConfig { enabled: true, url: proxy.url.clone(), username: proxy.username.clone(), password: proxy.password.clone() })?; } }
    let encrypted = crate::core::crypto::encrypt_secret(&serde_json::to_string(&pool).map_err(|_| "保存全局代理配置失败")?)
        .map_err(|_| "加密全局代理配置失败")?;
    crate::core::repositories::preferences::save(conn, PREF_KEY, &encrypted, chrono::Utc::now().timestamp_millis())
        .map_err(|_| "保存全局代理配置失败")?;
    let selected = selected.filter(|_| pool.enabled).map(|proxy| ProxyConfig { enabled: true, url: proxy.url.clone(), username: proxy.username.clone(), password: proxy.password.clone() });
    set_process_proxy(selected.as_ref())?;
    *active().write().map_err(|_| "全局代理状态不可用")? = Some(pool.clone());
    Ok(pool_status(Some(&pool)))
}

pub fn current_route() -> ProxyRoute {
    match active().read().ok().and_then(|value| value.clone()).filter(|pool| pool.enabled).and_then(|pool| {
        let proxy = selected_proxy(&pool)?.clone(); Some((proxy, pool))
    }) {
        Some((proxy, _)) => ProxyRoute { used: true, mode: "global".into(), url: normalize_url(&proxy.url).ok().and_then(|url| safe_proxy_address(&url)), name: Some(proxy.name) },
        None => ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"].into_iter()
            .find_map(|key| original_proxy_env().get(key).and_then(Option::as_ref).and_then(|value| value.to_str()).and_then(safe_proxy_address)
                .map(|url| ProxyRoute { used: true, mode: "system".into(), url: Some(url), name: Some("系统代理".into()) }))
            .unwrap_or(ProxyRoute { used: false, mode: "direct".into(), url: None, name: None }),
    }
}

fn route_from_config(config: &ProxyConfig, mode: &str) -> ProxyRoute {
    ProxyRoute { used: true, mode: mode.into(), url: normalize_url(&config.url).ok().and_then(|url| safe_proxy_address(&url)), name: Some(if mode == "account" { "账号专属代理" } else { "全局代理" }.into()) }
}

fn safe_proxy_address(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw).ok()?;
    Some(match url.port() { Some(port) => format!("{}://{}:{port}", url.scheme(), url.host_str()?), None => format!("{}://{}", url.scheme(), url.host_str()?) })
}

pub fn route_for_account(account_proxy: Option<&str>) -> ProxyRoute {
    // 账号专属代理校验：桌面走 codex 的 validate_proxy；移动端 codex 模块未编译，
    // 改用与全局代理同源的 normalize_url，校验规则保持一致。
    #[cfg(desktop)]
    let url = account_proxy.and_then(|raw| crate::core::codex::account_controls::validate_proxy(raw).ok().flatten());
    #[cfg(mobile)]
    let url = account_proxy.and_then(|raw| normalize_url(raw).ok());
    if let Some(url) = url {
        let config = ProxyConfig { enabled: true, url, ..ProxyConfig::default() };
        return route_from_config(&config, "account");
    }
    current_route()
}

fn build_client_with_pool<F>(pool: Option<&ProxyPoolConfig>, proxy_id: Option<&str>, configure: F) -> Result<reqwest::Client, String>
where
    F: FnOnce(reqwest::ClientBuilder) -> reqwest::ClientBuilder,
{
    let builder = match proxy_id.map(str::trim).filter(|v| !v.is_empty()) {
        None => reqwest::Client::builder(),
        Some("direct") => reqwest::Client::builder().no_proxy(),
        Some(id) => {
            let entry = pool
                .and_then(|p| p.proxies.iter().find(|item| item.id == id))
                .ok_or_else(|| "账号所选代理已不在代理池中，请在账号设置中重新选择".to_string())?;
            let config = ProxyConfig {
                enabled: true,
                url: entry.url.clone(),
                username: entry.username.clone(),
                password: entry.password.clone(),
            };
            let proxy = reqwest::Proxy::all(proxy_url(&config)?).map_err(|_| "账号所选代理地址无效")?;
            reqwest::Client::builder().no_proxy().proxy(proxy)
        }
    };
    configure(builder).build().map_err(|error| format!("初始化 HTTP 客户端失败: {error}"))
}

pub fn http_client_for_proxy_id_with<F>(proxy_id: Option<&str>, configure: F) -> Result<reqwest::Client, String>
where
    F: FnOnce(reqwest::ClientBuilder) -> reqwest::ClientBuilder,
{
    let pool = active().read().map_err(|_| "全局代理状态不可用".to_string())?.clone();
    build_client_with_pool(pool.as_ref(), proxy_id, configure)
}

fn resolve_tcp_proxy_with_pool(pool: Option<&ProxyPoolConfig>, proxy_id: Option<&str>) -> Result<Option<ProxyConfig>, String> {
    match proxy_id.map(str::trim).filter(|v| !v.is_empty()) {
        Some("direct") => Ok(None),
        Some(id) => {
            let entry = pool
                .and_then(|p| p.proxies.iter().find(|item| item.id == id))
                .ok_or_else(|| "所选代理已不在代理池中，请在配置中重新选择".to_string())?;
            Ok(Some(ProxyConfig {
                enabled: true,
                url: entry.url.clone(),
                username: entry.username.clone(),
                password: entry.password.clone(),
            }))
        }
        None => Ok(pool
            .filter(|p| p.enabled)
            .and_then(selected_proxy)
            .map(|entry| ProxyConfig {
                enabled: true,
                url: entry.url.clone(),
                username: entry.username.clone(),
                password: entry.password.clone(),
            })),
    }
}

fn format_authority_host_port(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

async fn connect_via_http_proxy(
    proxy_host: &str,
    proxy_port: u16,
    username: &str,
    password: &str,
    target_host: &str,
    target_port: u16,
) -> Result<tokio::net::TcpStream, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let mut stream = tokio::net::TcpStream::connect((proxy_host, proxy_port))
        .await
        .map_err(|error| format!("连接 HTTP 代理失败: {error}"))?;
    let authority = format_authority_host_port(target_host, target_port);
    let mut request = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: Keep-Alive\r\n"
    );
    if !username.is_empty() || !password.is_empty() {
        let token = B64.encode(format!("{username}:{password}"));
        request.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
    }
    request.push_str("\r\n");
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|error| format!("发送 HTTP 代理隧道请求失败: {error}"))?;
    stream
        .flush()
        .await
        .map_err(|error| format!("发送 HTTP 代理隧道请求失败: {error}"))?;

    let mut response = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    while response.len() < 16_384 {
        let n = stream
            .read(&mut byte)
            .await
            .map_err(|error| format!("读取 HTTP 代理响应失败: {error}"))?;
        if n == 0 {
            return Err("HTTP 代理在隧道建立前关闭了连接".into());
        }
        response.push(byte[0]);
        if response.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    if !response.ends_with(b"\r\n\r\n") {
        return Err("HTTP 代理响应头异常或过长".into());
    }
    let header_text = String::from_utf8_lossy(&response);
    let status_line = header_text.lines().next().unwrap_or_default().trim();
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(0);
    if code == 200 {
        return Ok(stream);
    }
    if code == 407 {
        return Err("代理要求身份认证（HTTP 407），请检查代理账号和密码".into());
    }
    Err(format!(
        "HTTP 代理拒绝建立 SSH 隧道（状态码 {code}），请确认代理允许 CONNECT 目标端口"
    ))
}

async fn connect_via_socks5_proxy(
    proxy_host: &str,
    proxy_port: u16,
    username: &str,
    password: &str,
    target_host: &str,
    target_port: u16,
) -> Result<tokio::net::TcpStream, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let mut stream = tokio::net::TcpStream::connect((proxy_host, proxy_port))
        .await
        .map_err(|error| format!("连接 SOCKS5 代理失败: {error}"))?;
    let use_auth = !username.is_empty() || !password.is_empty();
    let greeting: &[u8] = if use_auth { &[0x05, 0x02, 0x00, 0x02] } else { &[0x05, 0x01, 0x00] };
    stream
        .write_all(greeting)
        .await
        .map_err(|error| format!("SOCKS5 代理握手失败: {error}"))?;
    let mut choice = [0u8; 2];
    stream
        .read_exact(&mut choice)
        .await
        .map_err(|error| format!("读取 SOCKS5 代理握手响应失败: {error}"))?;
    if choice[0] != 0x05 {
        return Err("代理未返回有效的 SOCKS5 协议响应，请检查代理协议类型".into());
    }
    match choice[1] {
        0x00 => {}
        0x02 => {
            if !use_auth {
                return Err("SOCKS5 代理要求用户名和密码认证，请在代理池中补充认证信息".into());
            }
            let u_bytes = username.as_bytes();
            let p_bytes = password.as_bytes();
            if u_bytes.len() > 255 || p_bytes.len() > 255 {
                return Err("SOCKS5 代理用户名或密码长度超出协议限制".into());
            }
            let mut auth = Vec::with_capacity(3 + u_bytes.len() + p_bytes.len());
            auth.push(0x01);
            auth.push(u_bytes.len() as u8);
            auth.extend_from_slice(u_bytes);
            auth.push(p_bytes.len() as u8);
            auth.extend_from_slice(p_bytes);
            stream
                .write_all(&auth)
                .await
                .map_err(|error| format!("发送 SOCKS5 认证信息失败: {error}"))?;
            let mut auth_resp = [0u8; 2];
            stream
                .read_exact(&mut auth_resp)
                .await
                .map_err(|error| format!("读取 SOCKS5 认证结果失败: {error}"))?;
            if auth_resp[1] != 0x00 {
                return Err("SOCKS5 代理账号或密码认证失败".into());
            }
        }
        0xFF => {
            return Err("SOCKS5 代理拒绝当前认证方式，请检查账号和密码配置".into());
        }
        other => {
            return Err(format!("SOCKS5 代理返回不支持的认证方式（0x{other:02x}）"));
        }
    }

    let trimmed_host = target_host.trim().trim_start_matches('[').trim_end_matches(']');
    let mut req = Vec::with_capacity(10 + trimmed_host.len());
    req.extend_from_slice(&[0x05, 0x01, 0x00]);
    if let Ok(ip) = trimmed_host.parse::<std::net::IpAddr>() {
        match ip {
            std::net::IpAddr::V4(v4) => {
                req.push(0x01);
                req.extend_from_slice(&v4.octets());
            }
            std::net::IpAddr::V6(v6) => {
                req.push(0x04);
                req.extend_from_slice(&v6.octets());
            }
        }
    } else {
        let domain = trimmed_host.as_bytes();
        if domain.is_empty() || domain.len() > 255 {
            return Err("目标 SSH 主机地址无效".into());
        }
        req.push(0x03);
        req.push(domain.len() as u8);
        req.extend_from_slice(domain);
    }
    req.extend_from_slice(&target_port.to_be_bytes());
    stream
        .write_all(&req)
        .await
        .map_err(|error| format!("发送 SOCKS5 连接请求失败: {error}"))?;

    let mut head = [0u8; 4];
    stream
        .read_exact(&mut head)
        .await
        .map_err(|error| format!("读取 SOCKS5 连接响应失败: {error}"))?;
    if head[0] != 0x05 {
        return Err("SOCKS5 代理返回了无效响应".into());
    }
    if head[1] != 0x00 {
        let reason = match head[1] {
            0x01 => "代理服务器内部错误",
            0x02 => "代理规则禁止访问该目标地址或端口",
            0x03 => "网络不可达",
            0x04 => "目标主机不可达",
            0x05 => "目标端口拒绝连接",
            0x06 => "连接超时（TTL 过期）",
            0x07 => "代理不支持 TCP 转发命令",
            0x08 => "代理不支持目标地址类型",
            _ => "未知代理错误",
        };
        return Err(format!("SOCKS5 代理连接目标失败：{reason}（0x{:02x}）", head[1]));
    }
    match head[3] {
        0x01 => {
            let mut rest = [0u8; 6];
            stream.read_exact(&mut rest).await.map_err(|error| format!("读取 SOCKS5 响应尾失败: {error}"))?;
        }
        0x04 => {
            let mut rest = [0u8; 18];
            stream.read_exact(&mut rest).await.map_err(|error| format!("读取 SOCKS5 响应尾失败: {error}"))?;
        }
        0x03 => {
            let mut len = [0u8; 1];
            stream.read_exact(&mut len).await.map_err(|error| format!("读取 SOCKS5 响应尾失败: {error}"))?;
            let mut rest = vec![0u8; len[0] as usize + 2];
            stream.read_exact(&mut rest).await.map_err(|error| format!("读取 SOCKS5 响应尾失败: {error}"))?;
        }
        _ => return Err("SOCKS5 代理返回了不支持的绑定地址类型".into()),
    }
    Ok(stream)
}

async fn connect_tcp_through_proxy(
    proxy: &ProxyConfig,
    target_host: &str,
    target_port: u16,
) -> Result<tokio::net::TcpStream, String> {
    let normalized = normalize_url(&proxy.url)?;
    let parsed = reqwest::Url::parse(&normalized).map_err(|_| "所选代理地址无效")?;
    let proxy_host = parsed.host_str().ok_or("所选代理缺少主机地址")?;
    let scheme = parsed.scheme();
    let default_port = match scheme {
        "http" => 80,
        "https" => 443,
        "socks5" | "socks5h" | "socks4" | "socks4a" => 1080,
        _ => return Err(format!("SSH 代理暂不支持 {scheme} 协议，请使用 HTTP 或 SOCKS5 代理")),
    };
    let proxy_port = parsed.port().unwrap_or(default_port);
    let fut = async {
        match scheme {
            "http" => {
                connect_via_http_proxy(proxy_host, proxy_port, &proxy.username, &proxy.password, target_host, target_port).await
            }
            "socks5" | "socks5h" => {
                connect_via_socks5_proxy(proxy_host, proxy_port, &proxy.username, &proxy.password, target_host, target_port).await
            }
            _ => Err(format!("SSH 代理暂不支持 {scheme} 协议，请选用 http:// 或 socks5:// 代理节点")),
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(15), fut)
        .await
        .map_err(|_| "通过代理建立 SSH 连接超时（15 秒），请检查代理节点是否可用".to_string())?
}

pub async fn connect_tcp_for_proxy_id(
    target_host: &str,
    target_port: u16,
    proxy_id: Option<&str>,
) -> Result<tokio::net::TcpStream, String> {
    let proxy = {
        let pool = active().read().map_err(|_| "全局代理状态不可用".to_string())?.clone();
        resolve_tcp_proxy_with_pool(pool.as_ref(), proxy_id)?
    };
    match proxy {
        Some(config) => connect_tcp_through_proxy(&config, target_host, target_port).await,
        None => tokio::time::timeout(
            std::time::Duration::from_secs(15),
            tokio::net::TcpStream::connect((target_host, target_port)),
        )
        .await
        .map_err(|_| "连接目标主机超时（15 秒）".to_string())?
        .map_err(|error| format!("连接目标主机失败: {error}")),
    }
}

pub fn http_client_for_account_with<F>(account_id: i64, configure: F) -> Result<reqwest::Client, String>
where
    F: FnOnce(reqwest::ClientBuilder) -> reqwest::ClientBuilder,
{
    let proxy_id = {
        let conn = crate::core::database::open_db()?;
        crate::core::repositories::accounts::proxy_id(&conn, account_id)?
    };
    let pool = active().read().map_err(|_| "全局代理状态不可用".to_string())?.clone();
    build_client_with_pool(pool.as_ref(), proxy_id.as_deref(), configure)
}

pub fn http_client_for_access_key_with<F>(access_key_id: &str, configure: F) -> Result<reqwest::Client, String>
where
    F: FnOnce(reqwest::ClientBuilder) -> reqwest::ClientBuilder,
{
    let proxy_id = {
        let conn = crate::core::database::open_db()?;
        crate::core::repositories::accounts::proxy_id_by_access_key(&conn, access_key_id)?
    };
    let pool = active().read().map_err(|_| "全局代理状态不可用".to_string())?.clone();
    build_client_with_pool(pool.as_ref(), proxy_id.as_deref(), configure)
}

fn classify_test_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        return "连接超时，请检查代理是否在线或网络延迟过高".into();
    }
    if error.status() == Some(reqwest::StatusCode::PROXY_AUTHENTICATION_REQUIRED) {
        return "代理要求身份认证（HTTP 407），请填写账号和密码".into();
    }
    let lower = error.to_string().to_ascii_lowercase();
    if lower.contains("407") || lower.contains("proxy authentication") || lower.contains("authentication required") {
        return "代理要求身份认证（HTTP 407），请填写账号和密码".into();
    }
    if lower.contains("connection refused") || lower.contains("actively refused") || lower.contains("10061") {
        return "代理端口拒绝连接，请检查代理服务是否启动及地址/端口是否正确".into();
    }
    if lower.contains("socks") {
        return "SOCKS 代理握手失败，请确认协议类型（SOCKS5/HTTP）和认证信息".into();
    }
    if lower.contains("tls") || lower.contains("ssl") || lower.contains("certificate") || lower.contains("handshake") {
        return "通过代理建立 TLS 连接失败，请检查代理协议和网络环境".into();
    }
    if error.is_connect() {
        return "无法连接到代理服务器，请检查地址、端口、协议或防火墙".into();
    }
    "代理连接失败，请检查代理地址、协议、认证信息和网络状态".into()
}

pub async fn test(url: &str, username: &str, password: &str) -> Result<u64, String> {
    let config = ProxyConfig { enabled: true, url: normalize_url(url)?, username: username.into(), password: password.into() };
    if config.username.is_empty() != config.password.is_empty() { return Err("用户名与密码需同时填写".into()); }
    let proxy = reqwest::Proxy::all(proxy_url(&config)?).map_err(|_| "代理地址无效")?;
    let client = reqwest::Client::builder().no_proxy().proxy(proxy)
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(10))
        .build().map_err(|_| "创建代理测试连接失败")?;
    let started = std::time::Instant::now();
    let response = client.get("https://example.com/").send().await
        .map_err(|error| classify_test_error(&error))?;
    if response.status().is_success() {
        Ok(started.elapsed().as_millis().min(u64::MAX as u128) as u64)
    } else if response.status() == reqwest::StatusCode::PROXY_AUTHENTICATION_REQUIRED {
        Err("代理要求身份认证（HTTP 407），请填写账号和密码".into())
    } else {
        Err(format!("代理已连接，但目标站点返回 HTTP {}", response.status().as_u16()))
    }
}

fn push_candidate(rows: &mut Vec<ProxyCandidate>, raw: &str, default_scheme: &str, source: &str, enabled: bool) {
    if raw.len() > 512 || raw.chars().any(char::is_control) { return; }
    let trimmed = raw.trim();
    if trimmed.is_empty() { return; }
    let address = if trimmed.contains("://") { trimmed.to_string() } else { format!("{default_scheme}://{trimmed}") };
    if let Ok(url) = normalize_url(&address) {
        if !rows.iter().any(|row| row.url == url) {
            rows.push(ProxyCandidate { url, source: source.into(), enabled });
        }
    }
}

#[derive(Deserialize)]
struct WindowsProxySetting {
    server: String,
    enabled: bool,
}

fn collect_windows_candidates(bytes: &[u8], rows: &mut Vec<ProxyCandidate>) -> Result<(), String> {
    if bytes.len() > 4096 { return Err("本机代理配置超过读取限制".into()); }
    let settings: WindowsProxySetting = serde_json::from_slice(bytes)
        .map_err(|_| "读取本机代理配置失败，请手动填写代理地址")?;
    for item in settings.server.split(';') {
        let trimmed = item.trim();
        if trimmed.is_empty() { continue; }
        match trimmed.split_once('=') {
            Some(("http", value)) => push_candidate(rows, value, "http", "Windows 系统代理", settings.enabled),
            Some(("https", value)) => push_candidate(rows, value, "http", "Windows 系统代理", settings.enabled),
            Some(("socks", value)) => push_candidate(rows, value, "socks5", "Windows 系统代理 (SOCKS5)", settings.enabled),
            Some(_) => continue,
            None => push_candidate(rows, trimmed, "http", "Windows 系统代理", settings.enabled),
        }
    }
    Ok(())
}

#[cfg(windows)]
fn read_windows_candidates(rows: &mut Vec<ProxyCandidate>) -> Result<(), String> {
    use std::{io::Read, os::windows::process::CommandExt, process::{Command, Stdio}, time::{Duration, Instant}};
    const SCRIPT: &str = r#"$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); $s=Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue; ConvertTo-Json -Compress -InputObject @{server=[string]$s.ProxyServer;enabled=($s.ProxyEnable -eq 1)}"#;
    let mut child = Command::new("powershell.exe")
        .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", SCRIPT])
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "读取本机代理配置失败，请手动填写代理地址")?;
    let stdout = child.stdout.take().ok_or("读取本机代理配置失败，请手动填写代理地址")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(4097).read_to_end(&mut bytes).map(|_| bytes)
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let bytes = reader.join().map_err(|_| "读取本机代理配置失败，请手动填写代理地址")?
        .map_err(|_| "读取本机代理配置失败，请手动填写代理地址")?;
    if !status.is_some_and(|s| s.success()) {
        return Err("读取本机代理配置失败，请手动填写代理地址".into());
    }
    collect_windows_candidates(&bytes, rows)
}

#[cfg(desktop)]
pub fn detect_candidates() -> Result<Vec<ProxyCandidate>, String> {
    let mut rows = Vec::new();
    for name in ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"] {
        if let Ok(raw) = std::env::var(name) {
            push_candidate(&mut rows, &raw, "http", &format!("环境变量 {name}"), true);
        }
    }
    #[cfg(windows)]
    let _ = read_windows_candidates(&mut rows);

    const KNOWN_LOCAL_PORTS: &[(u16, &str, &str)] = &[
        (10808, "socks5", "v2rayN (SOCKS5)"),
        (10809, "http", "v2rayN (HTTP)"),
        (7890, "http", "Clash / Mihomo"),
        (7897, "http", "Clash Verge"),
        (1080, "socks5", "本地 SOCKS5"),
        (2080, "socks5", "sing-box / Nekoray (SOCKS5)"),
        (2081, "http", "sing-box / Nekoray (HTTP)"),
        (6152, "http", "Surge (HTTP)"),
        (6153, "socks5", "Surge (SOCKS5)"),
        (8888, "http", "本地 HTTP 代理"),
    ];
    let handles: Vec<_> = KNOWN_LOCAL_PORTS.iter().map(|&(port, scheme, label)| {
        std::thread::spawn(move || {
            let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
            if std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(80)).is_ok() {
                Some((format!("{scheme}://127.0.0.1:{port}"), label))
            } else {
                None
            }
        })
    }).collect();
    for handle in handles {
        if let Ok(Some((url, label))) = handle.join() {
            push_candidate(&mut rows, &url, "http", label, true);
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_proxy_and_redacts_credentials_from_status() {
        assert_eq!(normalize_url("http://127.0.0.1:7890").unwrap(), "http://127.0.0.1:7890/");
        assert_eq!(normalize_url("socks5://127.0.0.1:10808").unwrap(), "socks5://127.0.0.1:10808");
        assert_eq!(normalize_url("socks5h://127.0.0.1:10808").unwrap(), "socks5h://127.0.0.1:10808");
        assert_eq!(normalize_url("socks4://127.0.0.1:1080").unwrap(), "socks4://127.0.0.1:1080");
        for value in ["ftp://127.0.0.1:21", "http://user:secret@localhost:80", "http://host:80/path", "http://host:80/?token=x"] {
            assert!(normalize_url(value).is_err());
        }
        let config = ProxyConfig { enabled: true, url: "http://127.0.0.1:7890".into(), username: "private-user".into(), password: "private-password".into() };
        let value = serde_json::to_string(&ProxyEntryStatus { id: "p1".into(), name: "测试节点".into(), url: config.url, auth_configured: !config.username.is_empty(), location: String::new() }).unwrap();
        assert!(!value.contains("private-user") && !value.contains("private-password"));
    }

    #[test]
    fn windows_candidates_include_http_and_socks() {
        let mut rows = Vec::new();
        collect_windows_candidates(br#"{"server":"http=127.0.0.1:10809;https=127.0.0.1:10809;socks=127.0.0.1:10808","enabled":true}"#, &mut rows).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].url, "http://127.0.0.1:10809/");
        assert_eq!(rows[1].url, "socks5://127.0.0.1:10808");
    }

    #[test]
    fn pool_status_exposes_selection_without_proxy_credentials() {
        let pool = ProxyPoolConfig { enabled: true, selected_id: Some("p2".into()), proxies: vec![
            ProxyEntry { id: "p1".into(), name: "节点 A".into(), url: "http://127.0.0.1:7890".into(), username: "private-user".into(), password: "private-password".into(), location: String::new() },
            ProxyEntry { id: "p2".into(), name: "节点 B".into(), url: "https://proxy.example:8443".into(), username: String::new(), password: String::new(), location: String::new() },
        ], ..ProxyPoolConfig::default() };
        let value = serde_json::to_string(&pool_status(Some(&pool))).unwrap();
        assert!(value.contains("p2") && value.contains("节点 A") && value.contains("authConfigured"));
        assert!(!value.contains("private-user") && !value.contains("private-password"));
    }

    #[test]
    fn legacy_single_proxy_migrates_to_selected_pool_entry() {
        let legacy: ProxyPoolConfig = serde_json::from_str(r#"{"enabled":true,"url":"http://127.0.0.1:7890"}"#).unwrap();
        let migrated = migrate_legacy_pool(legacy);
        assert_eq!(migrated.selected_id.as_deref(), Some("legacy-proxy"));
        assert_eq!(migrated.proxies.len(), 1);
        assert_eq!(migrated.proxies[0].url, "http://127.0.0.1:7890");
    }

    #[test]
    fn route_labels_never_include_proxy_credentials() {
        let raw = ProxyConfig { enabled: true, url: "http://127.0.0.1:7890".into(), username: "private-user".into(), password: "private-password".into() };
        let route = route_from_config(&raw, "global");
        let serialized = serde_json::to_string(&route).unwrap();
        assert!(route.used && route.mode == "global");
        assert_eq!(route.url.as_deref(), Some("http://127.0.0.1:7890"));
        assert!(!serialized.contains("private-user") && !serialized.contains("private-password"));
    }

    #[test]
    fn account_proxy_is_reported_as_the_selected_route() {
        let route = route_for_account(Some("http://127.0.0.1:8899"));
        assert!(route.used);
        assert_eq!(route.mode, "account");
        assert_eq!(route.url.as_deref(), Some("http://127.0.0.1:8899"));
    }

    #[test]
    fn account_http_client_handles_default_direct_and_pool_entries() {
        let pool = ProxyPoolConfig {
            enabled: false,
            selected_id: None,
            proxies: vec![
                ProxyEntry {
                    id: "node-1".into(),
                    name: "节点 1".into(),
                    url: "http://127.0.0.1:7890".into(),
                    username: String::new(),
                    password: String::new(),
                    location: String::new(),
                },
                ProxyEntry {
                    id: "node-socks5".into(),
                    name: "v2rayN".into(),
                    url: "socks5://127.0.0.1:10808".into(),
                    username: "user".into(),
                    password: "pass".into(),
                    location: String::new(),
                },
            ],
            ..ProxyPoolConfig::default()
        };
        assert!(build_client_with_pool(Some(&pool), None, |b| b).is_ok());
        assert!(build_client_with_pool(Some(&pool), Some("direct"), |b| b).is_ok());
        assert!(build_client_with_pool(Some(&pool), Some("node-1"), |b| b).is_ok());
        assert!(build_client_with_pool(Some(&pool), Some("node-socks5"), |b| b).is_ok());
        assert!(build_client_with_pool(Some(&pool), Some("missing-id"), |b| b).is_err());
    }

    #[tokio::test]
    async fn tcp_http_connect_proxy_handshake_succeeds_with_auth() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 512];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.starts_with("CONNECT 10.0.0.8:22 HTTP/1.1\r\n"));
            assert!(req.contains("Proxy-Authorization: Basic "));
            sock.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await.unwrap();
            sock.write_all(b"SSH-2.0-test\r\n").await.unwrap();
        });
        let config = ProxyConfig {
            enabled: true,
            url: format!("http://127.0.0.1:{}", addr.port()),
            username: "u1".into(),
            password: "p1".into(),
        };
        let mut stream = connect_tcp_through_proxy(&config, "10.0.0.8", 22).await.unwrap();
        let mut banner = [0u8; 14];
        stream.read_exact(&mut banner).await.unwrap();
        assert_eq!(&banner, b"SSH-2.0-test\r\n");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn tcp_socks5_proxy_handshake_succeeds_with_password_auth() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut greet = [0u8; 4];
            sock.read_exact(&mut greet).await.unwrap();
            assert_eq!(greet, [0x05, 0x02, 0x00, 0x02]);
            sock.write_all(&[0x05, 0x02]).await.unwrap();
            let mut auth_head = [0u8; 2];
            sock.read_exact(&mut auth_head).await.unwrap();
            let mut u = vec![0u8; auth_head[1] as usize];
            sock.read_exact(&mut u).await.unwrap();
            let mut plen = [0u8; 1];
            sock.read_exact(&mut plen).await.unwrap();
            let mut p = vec![0u8; plen[0] as usize];
            sock.read_exact(&mut p).await.unwrap();
            assert_eq!(u, b"alice");
            assert_eq!(p, b"secret");
            sock.write_all(&[0x01, 0x00]).await.unwrap();
            let mut req = [0u8; 10];
            sock.read_exact(&mut req).await.unwrap();
            assert_eq!(&req[..4], &[0x05, 0x01, 0x00, 0x01]);
            assert_eq!(&req[4..8], &[10, 0, 0, 9]);
            assert_eq!(u16::from_be_bytes([req[8], req[9]]), 2222);
            sock.write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]).await.unwrap();
            sock.write_all(b"OK").await.unwrap();
        });
        let config = ProxyConfig {
            enabled: true,
            url: format!("socks5://127.0.0.1:{}", addr.port()),
            username: "alice".into(),
            password: "secret".into(),
        };
        let mut stream = connect_tcp_through_proxy(&config, "10.0.0.9", 2222).await.unwrap();
        let mut reply = [0u8; 2];
        stream.read_exact(&mut reply).await.unwrap();
        assert_eq!(&reply, b"OK");
        server.await.unwrap();
    }
}
