use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 传递给切换执行器的完整账号凭据上下文（严禁写入日志或返回前端）
pub struct SwitchCredentials<'a> {
    pub email: &'a str,
    pub access_token: &'a str,
    pub refresh_token: &'a str,
    pub expiry_sec: i64,
    pub id_token: Option<&'a str>,
    pub project_id: Option<&'a str>,
    pub oauth_client_key: Option<&'a str>,
    pub is_gcp_tos: bool,
    pub service_machine_id: Option<&'a str>,
    pub default_client_id: &'a str,
    pub default_client_secret: &'a str,
}

/// 从本机客户端凭据存储中探测到的当前活跃账号线索
#[derive(Debug, Clone, Default)]
pub struct LocalClientIdentity {
    pub refresh_token: Option<String>,
    pub email: Option<String>,
}

// ============================================================================
// Protobuf 编解码（对齐 Antigravity UnifiedStateSync >= 1.16.5）
// ============================================================================

fn encode_varint(mut value: u64) -> Vec<u8> {
    let mut buf = Vec::new();
    while value >= 0x80 {
        buf.push(((value & 0x7F) | 0x80) as u8);
        value >>= 7;
    }
    buf.push(value as u8);
    buf
}

fn read_varint(data: &[u8], offset: usize) -> Result<(u64, usize), String> {
    let mut result = 0u64;
    let mut shift = 0u32;
    let mut pos = offset;
    loop {
        if pos >= data.len() || shift >= 64 {
            return Err("protobuf varint 数据不完整".to_string());
        }
        let byte = data[pos];
        result |= ((byte & 0x7F) as u64) << shift;
        pos += 1;
        if byte & 0x80 == 0 {
            break;
        }
        shift += 7;
    }
    Ok((result, pos))
}

fn skip_field(data: &[u8], offset: usize, wire_type: u8) -> Result<usize, String> {
    match wire_type {
        0 => {
            let (_, next) = read_varint(data, offset)?;
            Ok(next)
        }
        1 => {
            if offset + 8 > data.len() {
                return Err("protobuf 64-bit 字段越界".to_string());
            }
            Ok(offset + 8)
        }
        2 => {
            let (len, content_offset) = read_varint(data, offset)?;
            let end = content_offset
                .checked_add(len as usize)
                .ok_or_else(|| "protobuf 长度溢出".to_string())?;
            if end > data.len() {
                return Err("protobuf length-delimited 字段越界".to_string());
            }
            Ok(end)
        }
        5 => {
            if offset + 4 > data.len() {
                return Err("protobuf 32-bit 字段越界".to_string());
            }
            Ok(offset + 4)
        }
        _ => Err(format!("未知 protobuf wire_type: {wire_type}")),
    }
}

fn find_field(data: &[u8], target_field: u32) -> Result<Option<Vec<u8>>, String> {
    let mut offset = 0;
    while offset < data.len() {
        let (tag, new_offset) = match read_varint(data, offset) {
            Ok(v) => v,
            Err(_) => break,
        };
        let wire_type = (tag & 7) as u8;
        let field_num = (tag >> 3) as u32;
        if field_num == target_field && wire_type == 2 {
            let (len, content_offset) = read_varint(data, new_offset)?;
            let end = content_offset
                .checked_add(len as usize)
                .ok_or_else(|| "protobuf 长度溢出".to_string())?;
            if end <= data.len() {
                return Ok(Some(data[content_offset..end].to_vec()));
            }
            return Err("protobuf 字段越界".to_string());
        }
        offset = skip_field(data, new_offset, wire_type)?;
    }
    Ok(None)
}

fn find_all_fields(data: &[u8], target_field: u32) -> Result<Vec<Vec<u8>>, String> {
    let mut results = Vec::new();
    let mut offset = 0;
    while offset < data.len() {
        let (tag, new_offset) = match read_varint(data, offset) {
            Ok(v) => v,
            Err(_) => break,
        };
        let wire_type = (tag & 7) as u8;
        let field_num = (tag >> 3) as u32;
        if field_num == target_field && wire_type == 2 {
            let (len, content_offset) = read_varint(data, new_offset)?;
            let end = content_offset
                .checked_add(len as usize)
                .ok_or_else(|| "protobuf 长度溢出".to_string())?;
            if end <= data.len() {
                results.push(data[content_offset..end].to_vec());
            }
            offset = end.min(data.len());
        } else {
            offset = skip_field(data, new_offset, wire_type)?;
        }
    }
    Ok(results)
}

fn encode_len_delim_field(field_num: u32, data: &[u8]) -> Vec<u8> {
    let tag = ((field_num as u64) << 3) | 2;
    let mut out = encode_varint(tag);
    out.extend(encode_varint(data.len() as u64));
    out.extend_from_slice(data);
    out
}

fn encode_string_field(field_num: u32, value: &str) -> Vec<u8> {
    encode_len_delim_field(field_num, value.as_bytes())
}

fn encode_varint_field(field_num: u32, value: u64) -> Vec<u8> {
    let tag = (field_num as u64) << 3;
    let mut out = encode_varint(tag);
    out.extend(encode_varint(value));
    out
}

fn create_oauth_info(
    access_token: &str,
    refresh_token: &str,
    expiry_sec: i64,
    mut is_gcp_tos: bool,
    id_token: Option<&str>,
    email: Option<&str>,
) -> Vec<u8> {
    if let Some(email_str) = email {
        let lower = email_str.to_ascii_lowercase();
        let is_personal = lower.ends_with("@gmail.com")
            || lower.ends_with("@outlook.com")
            || lower.ends_with("@hotmail.com")
            || lower.ends_with("@qq.com")
            || lower.ends_with("@163.com");
        if is_personal && is_gcp_tos {
            is_gcp_tos = false;
        }
    }

    let mut timestamp_msg = encode_varint((1 << 3) | 0);
    timestamp_msg.extend(encode_varint(expiry_sec.max(0) as u64));
    timestamp_msg.extend(encode_varint((2 << 3) | 0));
    timestamp_msg.extend(encode_varint(0));

    let mut out = Vec::new();
    out.extend(encode_string_field(1, access_token));
    out.extend(encode_string_field(2, "Bearer"));
    out.extend(encode_string_field(3, refresh_token));
    out.extend(encode_len_delim_field(4, &timestamp_msg));
    if let Some(it) = id_token.map(str::trim).filter(|s| !s.is_empty()) {
        out.extend(encode_string_field(5, it));
    }
    if is_gcp_tos {
        out.extend(encode_varint_field(6, 1));
    }
    out
}

fn create_minimal_user_status_payload(email: &str) -> Vec<u8> {
    [encode_string_field(3, email), encode_string_field(7, email)].concat()
}

fn create_string_value_payload(value: &str) -> Vec<u8> {
    encode_string_field(3, value)
}

fn create_unified_topic_entry(sentinel_key: &str, payload: &[u8]) -> Vec<u8> {
    let row = encode_string_field(1, &B64_STANDARD.encode(payload));
    let entry = [
        encode_string_field(1, sentinel_key),
        encode_len_delim_field(2, &row),
    ]
    .concat();
    encode_len_delim_field(1, &entry)
}

fn create_unified_state_entry(sentinel_key: &str, payload: &[u8]) -> String {
    B64_STANDARD.encode(create_unified_topic_entry(sentinel_key, payload))
}

fn unified_topic_entry_key(data: &[u8]) -> Option<&str> {
    let mut offset = 0;
    while offset < data.len() {
        let (tag, new_offset) = read_varint(data, offset).ok()?;
        let wire_type = (tag & 7) as u8;
        let field_num = (tag >> 3) as u32;
        if field_num == 1 && wire_type == 2 {
            let (len, content_offset) = read_varint(data, new_offset).ok()?;
            let end = content_offset.checked_add(len as usize)?;
            if end > data.len() {
                return None;
            }
            return std::str::from_utf8(&data[content_offset..end]).ok();
        }
        offset = skip_field(data, new_offset, wire_type).ok()?;
    }
    None
}

fn remove_unified_topic_entry(data: &[u8], target_key: &str) -> Result<Vec<u8>, String> {
    let mut result = Vec::new();
    let mut offset = 0;
    while offset < data.len() {
        let start_offset = offset;
        let (tag, new_offset) = read_varint(data, offset)?;
        let wire_type = (tag & 7) as u8;
        let field_num = (tag >> 3) as u32;
        let next_offset = skip_field(data, new_offset, wire_type)?;
        let should_remove = if field_num == 1 && wire_type == 2 {
            let (len, content_offset) = read_varint(data, new_offset)?;
            let end = content_offset
                .checked_add(len as usize)
                .ok_or_else(|| "Topic.data entry 长度溢出".to_string())?;
            if end > data.len() {
                return Err("Topic.data entry 数据不完整".to_string());
            }
            unified_topic_entry_key(&data[content_offset..end]) == Some(target_key)
        } else {
            false
        };
        if !should_remove {
            result.extend_from_slice(&data[start_offset..next_offset]);
        }
        offset = next_offset;
    }
    Ok(result)
}

fn decode_topic_row_payload(
    topic_blob: &[u8],
    preferred_key: Option<&str>,
) -> Result<(String, Vec<u8>), String> {
    let entries = find_all_fields(topic_blob, 1)?;
    if entries.is_empty() {
        return Err("Topic.data 未找到条目".to_string());
    }
    let mut first_valid = None;
    for entry in entries {
        let Some(key_bytes) = find_field(&entry, 1)? else {
            continue;
        };
        let Ok(key) = String::from_utf8(key_bytes) else {
            continue;
        };
        let Some(row_blob) = find_field(&entry, 2)? else {
            continue;
        };
        let Some(encoded_bytes) = find_field(&row_blob, 1)? else {
            continue;
        };
        let Ok(encoded_str) = String::from_utf8(encoded_bytes) else {
            continue;
        };
        let payload = B64_STANDARD
            .decode(&encoded_str)
            .unwrap_or_else(|_| encoded_str.into_bytes());
        if preferred_key == Some(key.as_str()) {
            return Ok((key, payload));
        }
        if first_valid.is_none() {
            first_valid = Some((key, payload));
        }
    }
    first_valid.ok_or_else(|| "未解码到有效的 Topic row payload".to_string())
}

fn decode_unified_state_entry(
    outer_b64: &str,
    preferred_key: Option<&str>,
) -> Result<(String, Vec<u8>), String> {
    let outer_blob = B64_STANDARD
        .decode(outer_b64.trim())
        .map_err(|e| format!("外层 Base64 解码失败: {e}"))?;
    decode_topic_row_payload(&outer_blob, preferred_key)
}

// ============================================================================
// 文件原子写入与路径解析
// ============================================================================

pub fn write_bytes_atomically(path: &Path, payload: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("创建目标配置目录失败: {error}"))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, payload)
        .map_err(|error| format!("写入临时凭据文件失败: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path)
        .or_else(|_| {
            let res = std::fs::write(path, payload);
            let _ = std::fs::remove_file(&tmp);
            res
        })
        .map_err(|error| format!("写入目标凭据文件失败: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn resolve_home_dir() -> Option<PathBuf> {
    dirs::home_dir().or_else(|| {
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
    })
}

fn resolve_gemini_dir() -> Result<PathBuf, String> {
    resolve_home_dir()
        .map(|h| h.join(".gemini"))
        .ok_or_else(|| "无法定位用户主目录".to_string())
}

fn resolve_acp_dir() -> Result<PathBuf, String> {
    if let Ok(gemini_home) = std::env::var("GEMINI_HOME") {
        let trimmed = gemini_home.trim();
        if !trimmed.is_empty() {
            let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
                resolve_home_dir()
                    .ok_or_else(|| "无法定位用户主目录".to_string())?
                    .join(rest)
            } else if trimmed == "~" {
                resolve_home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?
            } else {
                PathBuf::from(trimmed)
            };
            return Ok(expanded.join("antigravity-acp"));
        }
    }
    Ok(resolve_gemini_dir()?.join("antigravity-acp"))
}

// ============================================================================
// SQLite state.vscdb 新版 Protobuf 注入与读取
// ============================================================================

fn normalize_is_gcp_tos(oauth_client_key: Option<&str>, is_gcp_tos: bool) -> bool {
    match oauth_client_key {
        Some("antigravity_gcp") => true,
        Some("antigravity_enterprise" | "antigravity_personal") => false,
        _ => is_gcp_tos,
    }
}

/// 向 Antigravity / Antigravity IDE 的 state.vscdb 注入新版 UnifiedStateSync 凭据
pub fn inject_vscdb_credentials(db_path: &Path, creds: &SwitchCredentials<'_>) -> Result<(), String> {
    // 写入前留一份轻量备份（忽略失败，不阻塞切换）
    let backup_path = db_path.with_extension("vscdb.backup");
    let _ = std::fs::copy(db_path, &backup_path);

    let conn = Connection::open(db_path)
        .map_err(|e| format!("打开本机 Antigravity state.vscdb 失败: {e}"))?;
    conn.busy_timeout(Duration::from_millis(2000))
        .map_err(|e| format!("设置 SQLite busy_timeout 失败: {e}"))?;

    let is_gcp_tos = normalize_is_gcp_tos(creds.oauth_client_key, creds.is_gcp_tos);
    let oauth_info = create_oauth_info(
        creds.access_token,
        creds.refresh_token,
        creds.expiry_sec,
        is_gcp_tos,
        creds.id_token,
        Some(creds.email),
    );

    let current_topic = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'antigravityUnifiedStateSync.oauthToken'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("读取 state.vscdb oauthToken 失败: {e}"))?
        .and_then(|val| B64_STANDARD.decode(val.trim()).ok())
        .unwrap_or_default();

    let mut topic = remove_unified_topic_entry(&current_topic, "oauthTokenInfoSentinelKey")
        .unwrap_or_default();
    topic.extend(create_unified_topic_entry(
        "oauthTokenInfoSentinelKey",
        &oauth_info,
    ));
    let topic_b64 = B64_STANDARD.encode(&topic);

    conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
        params!["antigravityUnifiedStateSync.oauthToken", topic_b64],
    )
    .map_err(|e| format!("写入 state.vscdb oauthToken 失败（如客户端锁定数据库请稍后重试）: {e}"))?;

    // 写入最小 userStatus，保证会话与账号展示对齐
    let user_status_b64 = create_unified_state_entry(
        "userStatusSentinelKey",
        &create_minimal_user_status_payload(creds.email),
    );
    conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
        params!["antigravityUnifiedStateSync.userStatus", user_status_b64],
    )
    .map_err(|e| format!("写入 state.vscdb userStatus 失败: {e}"))?;

    // 写入或清除企业 GCP Project ID 偏好
    if let Some(pid) = creds.project_id.map(str::trim).filter(|s| !s.is_empty()) {
        let pref_b64 = create_unified_state_entry(
            "enterpriseGcpProjectId",
            &create_string_value_payload(pid),
        );
        conn.execute(
            "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
            params!["antigravityUnifiedStateSync.enterprisePreferences", pref_b64],
        )
        .map_err(|e| format!("写入 state.vscdb enterprisePreferences 失败: {e}"))?;
    } else {
        let _ = conn.execute(
            "DELETE FROM ItemTable WHERE key = 'antigravityUnifiedStateSync.enterprisePreferences'",
            [],
        );
    }

    // 写入 Onboarding 与安全条款确认状态，避免切号后弹窗要求重新登录/确认声明
    let _ = conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES ('antigravityOnboarding', 'true')",
        [],
    );
    let gcp_flag = if is_gcp_tos { "true" } else { "false" };
    for (k, v) in [
        ("agy.onboarding.lastLoginUsername", creds.email),
        ("agy.onboarding.lastLoginIsGcpTos", gcp_flag),
        ("jetski.onboarding.lastLoginUsername", creds.email),
        ("jetski.onboarding.lastLoginIsGcpTos", gcp_flag),
    ] {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
            params![k, v],
        );
    }

    // 清除旧版初始化状态，防止客户端读到旧 UserID
    let _ = conn.execute(
        "DELETE FROM ItemTable WHERE key = 'jetskiStateSync.agentManagerInitState'",
        [],
    );

    // 若已存在旧 key antigravityAuthStatus，同步更新 email/apiKey 以兼容旧探测逻辑
    if let Ok(Some(existing)) = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
    {
        if let Ok(mut val) = serde_json::from_str::<Value>(&existing) {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("email".to_string(), Value::String(creds.email.to_string()));
                if !creds.access_token.is_empty() {
                    obj.insert(
                        "apiKey".to_string(),
                        Value::String(creds.access_token.to_string()),
                    );
                }
                if let Ok(serialized) = serde_json::to_string(&val) {
                    let _ = conn.execute(
                        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES ('antigravityAuthStatus', ?1)",
                        params![serialized],
                    );
                }
            }
        }
    }

    // 若账号绑定了设备指纹，同步写入 telemetry.serviceMachineId
    if let Some(smid) = creds
        .service_machine_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO ItemTable (key, value) VALUES ('telemetry.serviceMachineId', ?1)",
            params![smid],
        );
    }

    Ok(())
}

/// 从 state.vscdb 读取当前活跃账号的 refresh_token / email
pub fn detect_vscdb_identity(db_path: &Path) -> Option<LocalClientIdentity> {
    let conn =
        Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(500));

    let mut identity = LocalClientIdentity::default();

    // 1. 优先读取新版 UnifiedStateSync oauthToken 中的 refresh_token
    if let Ok(Some(raw_b64)) = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'antigravityUnifiedStateSync.oauthToken'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
    {
        if let Ok((_k, oauth_payload)) =
            decode_unified_state_entry(&raw_b64, Some("oauthTokenInfoSentinelKey"))
        {
            if let Ok(Some(rt_bytes)) = find_field(&oauth_payload, 3) {
                if let Ok(rt) = String::from_utf8(rt_bytes) {
                    let trimmed = rt.trim();
                    if !trimmed.is_empty() {
                        identity.refresh_token = Some(trimmed.to_string());
                    }
                }
            }
        }
    }

    // 2. 读取新版 userStatus 中的 email
    if let Ok(Some(raw_b64)) = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'antigravityUnifiedStateSync.userStatus'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
    {
        if let Ok((_k, user_payload)) =
            decode_unified_state_entry(&raw_b64, Some("userStatusSentinelKey"))
        {
            for field_num in [7u32, 3u32] {
                if let Ok(Some(bytes)) = find_field(&user_payload, field_num) {
                    if let Ok(s) = String::from_utf8(bytes) {
                        let trimmed = s.trim();
                        if trimmed.contains('@') {
                            identity.email = Some(trimmed.to_string());
                            break;
                        }
                    }
                }
            }
        }
    }

    // 3. 回退到旧 key antigravityAuthStatus
    if identity.email.is_none() {
        if let Ok(Some(raw)) = conn
            .query_row(
                "SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
        {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(email) = val
                    .get("email")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    identity.email = Some(email.to_string());
                }
            }
        }
    }

    if identity.refresh_token.is_some() || identity.email.is_some() {
        Some(identity)
    } else {
        None
    }
}

// ============================================================================
// 系统凭据库（Windows Credential Manager / macOS Keychain / Linux Secret Service）
// ============================================================================

#[derive(Serialize)]
struct KeyringTokenDetails<'a> {
    access_token: &'a str,
    token_type: &'static str,
    refresh_token: &'a str,
    expiry: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_in: Option<i64>,
}

#[derive(Serialize)]
struct KeyringPayload<'a> {
    token: KeyringTokenDetails<'a>,
    auth_method: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    id_token_email: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id_token: Option<&'a str>,
}

fn build_keyring_payload_json(creds: &SwitchCredentials<'_>, pretty: bool) -> Result<String, String> {
    let expiry_secs = if creds.expiry_sec > 10_000_000_000 {
        creds.expiry_sec / 1000
    } else {
        creds.expiry_sec
    };
    let expiry_dt = chrono::DateTime::from_timestamp(expiry_secs, 0).unwrap_or_else(Utc::now);
    let expiry_str = expiry_dt.to_rfc3339_opts(chrono::SecondsFormat::Micros, true);
    let expires_in = (expiry_secs - Utc::now().timestamp()).max(60);

    let payload = KeyringPayload {
        token: KeyringTokenDetails {
            access_token: creds.access_token,
            token_type: "Bearer",
            refresh_token: creds.refresh_token,
            expiry: expiry_str,
            expires_in: Some(expires_in),
        },
        auth_method: "consumer",
        id_token_email: Some(creds.email),
        id_token: creds.id_token.map(str::trim).filter(|s| !s.is_empty()),
    };

    if pretty {
        serde_json::to_string_pretty(&payload)
    } else {
        serde_json::to_string(&payload)
    }
    .map_err(|e| format!("序列化系统凭据 JSON 失败: {e}"))
}

fn parse_json_identity(raw: &str) -> Option<LocalClientIdentity> {
    let val = serde_json::from_str::<Value>(raw).ok()?;
    let refresh_token = val
        .get("token")
        .and_then(|t| t.get("refresh_token"))
        .and_then(|v| v.as_str())
        .or_else(|| val.get("refresh_token").and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let email = val
        .get("id_token_email")
        .or_else(|| val.get("email"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if refresh_token.is_some() || email.is_some() {
        Some(LocalClientIdentity {
            refresh_token,
            email,
        })
    } else {
        None
    }
}

pub fn write_system_keyring(creds: &SwitchCredentials<'_>) -> Result<(), String> {
    let payload_json = build_keyring_payload_json(creds, false)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;

        #[repr(C)]
        struct FILETIME {
            dw_low_date_time: u32,
            dw_high_date_time: u32,
        }

        #[repr(C)]
        struct CREDENTIALW {
            flags: u32,
            cred_type: u32,
            target_name: *const u16,
            comment: *const u16,
            last_written: FILETIME,
            credential_blob_size: u32,
            credential_blob: *const u8,
            persist: u32,
            attribute_count: u32,
            attributes: *const std::ffi::c_void,
            target_alias: *const u16,
            user_name: *const u16,
        }

        #[link(name = "advapi32")]
        extern "system" {
            fn CredWriteW(credential: *const CREDENTIALW, flags: u32) -> i32;
            fn CredDeleteW(target_name: *const u16, type_: u32, flags: u32) -> i32;
        }

        let target_wide: Vec<u16> = std::ffi::OsStr::new("gemini:antigravity")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let user_wide: Vec<u16> = std::ffi::OsStr::new("antigravity")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let secret = payload_json.as_bytes();

        let cred = CREDENTIALW {
            flags: 0,
            cred_type: 1, // CRED_TYPE_GENERIC
            target_name: target_wide.as_ptr(),
            comment: ptr::null(),
            last_written: FILETIME {
                dw_low_date_time: 0,
                dw_high_date_time: 0,
            },
            credential_blob_size: secret.len() as u32,
            credential_blob: secret.as_ptr(),
            persist: 2, // CRED_PERSIST_LOCAL_MACHINE
            attribute_count: 0,
            attributes: ptr::null(),
            target_alias: ptr::null(),
            user_name: user_wide.as_ptr(),
        };

        unsafe {
            let _ = CredDeleteW(target_wide.as_ptr(), 1, 0);
            if CredWriteW(&cred, 0) == 0 {
                let err = std::io::Error::last_os_error();
                return Err(format!("写入 Windows 凭据管理器失败: {err}"));
            }
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let encoded = format!("go-keyring-base64:{}", B64_STANDARD.encode(&payload_json));
        let _ = Command::new("security")
            .args(["delete-generic-password", "-s", "gemini", "-a", "antigravity"])
            .output();
        let out = Command::new("security")
            .args([
                "add-generic-password",
                "-s",
                "gemini",
                "-a",
                "antigravity",
                "-w",
                &encoded,
                "-A",
            ])
            .output()
            .map_err(|e| format!("调用 macOS security 命令失败: {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("写入 macOS 钥匙串失败: {}", err.trim()));
        }
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        use std::io::Write;
        let store = |collection: Option<&str>| -> Result<(), String> {
            let mut cmd = Command::new("secret-tool");
            cmd.arg("store");
            if let Some(col) = collection {
                cmd.arg(format!("--collection={col}"));
                cmd.arg("--label=Password for 'antigravity' on 'gemini'");
            } else {
                cmd.arg("--label=gemini");
            }
            cmd.args(["service", "gemini", "username", "antigravity"]);
            cmd.stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            let mut child = cmd
                .spawn()
                .map_err(|e| format!("启动 secret-tool 失败（请确认已安装 libsecret-tools）: {e}"))?;
            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(payload_json.as_bytes())
                    .map_err(|e| format!("向 secret-tool 写入数据失败: {e}"))?;
            }
            let out = child
                .wait_with_output()
                .map_err(|e| format!("等待 secret-tool 结束失败: {e}"))?;
            if !out.status.success() {
                return Err(format!(
                    "secret-tool 写入失败: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            Ok(())
        };
        let login_res = store(Some("/org/freedesktop/secrets/collection/login"));
        let default_res = store(None);
        if login_res.is_err() && default_res.is_err() {
            return Err(login_res.unwrap_err());
        }
        return Ok(());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = payload_json;
        Err("当前系统不支持原生系统凭据库".to_string())
    }
}

pub fn read_system_keyring_identity() -> Result<LocalClientIdentity, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;

        #[repr(C)]
        struct FILETIME {
            dw_low_date_time: u32,
            dw_high_date_time: u32,
        }

        #[repr(C)]
        struct CREDENTIALW {
            flags: u32,
            cred_type: u32,
            target_name: *const u16,
            comment: *const u16,
            last_written: FILETIME,
            credential_blob_size: u32,
            credential_blob: *mut u8,
            persist: u32,
            attribute_count: u32,
            attributes: *const std::ffi::c_void,
            target_alias: *const u16,
            user_name: *const u16,
        }

        #[link(name = "advapi32")]
        extern "system" {
            fn CredReadW(
                target_name: *const u16,
                type_: u32,
                flags: u32,
                credential: *mut *mut CREDENTIALW,
            ) -> i32;
            fn CredFree(buffer: *mut std::ffi::c_void);
        }

        let target_wide: Vec<u16> = std::ffi::OsStr::new("gemini:antigravity")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut cred_ptr: *mut CREDENTIALW = ptr::null_mut();
        unsafe {
            if CredReadW(target_wide.as_ptr(), 1, 0, &mut cred_ptr) == 0 || cred_ptr.is_null() {
                return Err("Windows 凭据管理器中未找到 gemini:antigravity 凭据".to_string());
            }
            let cred = &*cred_ptr;
            let blob = std::slice::from_raw_parts(
                cred.credential_blob,
                cred.credential_blob_size as usize,
            );
            let raw = String::from_utf8_lossy(blob).to_string();
            CredFree(cred_ptr as *mut std::ffi::c_void);
            return parse_json_identity(&raw)
                .ok_or_else(|| "Windows 凭据管理器中的凭据格式无效".to_string());
        }
    }

    #[cfg(target_os = "macos")]
    {
        let out = Command::new("security")
            .args([
                "find-generic-password",
                "-s",
                "gemini",
                "-a",
                "antigravity",
                "-w",
            ])
            .output()
            .map_err(|e| format!("读取 macOS 钥匙串失败: {e}"))?;
        if !out.status.success() {
            return Err("macOS 钥匙串中未找到 gemini/antigravity 凭据".to_string());
        }
        let secret = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let raw = if let Some(b64) = secret.strip_prefix("go-keyring-base64:") {
            let decoded = B64_STANDARD
                .decode(b64)
                .map_err(|e| format!("macOS 钥匙串 Base64 解码失败: {e}"))?;
            String::from_utf8(decoded).map_err(|e| format!("macOS 钥匙串 UTF-8 解码失败: {e}"))?
        } else {
            secret
        };
        return parse_json_identity(&raw)
            .ok_or_else(|| "macOS 钥匙串中的凭据格式无效".to_string());
    }

    #[cfg(target_os = "linux")]
    {
        let out = Command::new("secret-tool")
            .args(["lookup", "service", "gemini", "username", "antigravity"])
            .output()
            .map_err(|e| format!("调用 secret-tool 查询失败: {e}"))?;
        if !out.status.success() {
            return Err("Linux Secret Service 中未找到凭据".to_string());
        }
        let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return parse_json_identity(&raw)
            .ok_or_else(|| "Linux Secret Service 中的凭据格式无效".to_string());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        Err("当前系统不支持原生系统凭据库".to_string())
    }
}

// ============================================================================
// 本地文件凭据同步（~/.gemini/...）
// ============================================================================

/// 写入 ~/.gemini 下的本地文件凭据。
/// `sync_agy_cli = true` 时额外写入 AGY CLI 专属的 `~/.gemini/antigravity-cli/antigravity-oauth-token`。
pub fn write_file_credentials(creds: &SwitchCredentials<'_>, sync_agy_cli: bool) -> Result<(), String> {
    let gemini_dir = resolve_gemini_dir()?;
    write_file_credentials_to_dir(&gemini_dir, creds, sync_agy_cli)
}

fn write_file_credentials_to_dir(
    gemini_dir: &Path,
    creds: &SwitchCredentials<'_>,
    sync_agy_cli: bool,
) -> Result<(), String> {
    std::fs::create_dir_all(gemini_dir)
        .map_err(|e| format!("创建 ~/.gemini 目录失败: {e}"))?;

    let agy_pretty = build_keyring_payload_json(creds, true)?;

    // 1. Standalone / IDE 语言服务降级凭据: ~/.gemini/jetski-standalone-oauth-token
    let standalone_path = gemini_dir.join("jetski-standalone-oauth-token");
    write_bytes_atomically(&standalone_path, agy_pretty.as_bytes())?;

    // 2. 仅切换 AGY CLI 时同步专属文件凭据: ~/.gemini/antigravity-cli/antigravity-oauth-token
    if sync_agy_cli {
        let agy_cli_path = gemini_dir
            .join("antigravity-cli")
            .join("antigravity-oauth-token");
        write_bytes_atomically(&agy_cli_path, agy_pretty.as_bytes())?;
    }

    // 3. Gemini CLI 兼容文件: ~/.gemini/oauth_creds.json
    let expiry_ms = if creds.expiry_sec > 10_000_000_000 {
        creds.expiry_sec
    } else {
        creds.expiry_sec * 1000
    };
    let mut oauth_obj = serde_json::Map::new();
    oauth_obj.insert("email".to_string(), Value::String(creds.email.to_string()));
    oauth_obj.insert(
        "access_token".to_string(),
        Value::String(creds.access_token.to_string()),
    );
    oauth_obj.insert(
        "refresh_token".to_string(),
        Value::String(creds.refresh_token.to_string()),
    );
    oauth_obj.insert("token_type".to_string(), Value::String("Bearer".to_string()));
    oauth_obj.insert("expiry_date".to_string(), Value::Number(expiry_ms.into()));
    if let Some(it) = creds.id_token.map(str::trim).filter(|s| !s.is_empty()) {
        oauth_obj.insert("id_token".to_string(), Value::String(it.to_string()));
    }
    oauth_obj.insert(
        "scope".to_string(),
        Value::String(
            "https://www.googleapis.com/auth/userinfo.email openid https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.profile".to_string(),
        ),
    );
    let oauth_json = serde_json::to_string_pretty(&Value::Object(oauth_obj))
        .map_err(|e| format!("序列化 oauth_creds.json 失败: {e}"))?;
    write_bytes_atomically(&gemini_dir.join("oauth_creds.json"), oauth_json.as_bytes())?;

    // 4. ~/.gemini/google_accounts.json
    let ga_path = gemini_dir.join("google_accounts.json");
    let existing_ga = std::fs::read_to_string(&ga_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let mut old_list: Vec<String> = existing_ga
        .as_ref()
        .and_then(|v| v.get("old").and_then(|o| o.as_array()))
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    if let Some(prev) = existing_ga
        .as_ref()
        .and_then(|v| v.get("active").and_then(|a| a.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(creds.email))
    {
        if !old_list.iter().any(|x| x.eq_ignore_ascii_case(prev)) {
            old_list.push(prev.to_string());
        }
    }
    old_list.retain(|x| !x.eq_ignore_ascii_case(creds.email));
    let ga_payload = json!({
        "active": creds.email,
        "old": old_list,
    });
    if let Ok(ga_str) = serde_json::to_string_pretty(&ga_payload) {
        let _ = write_bytes_atomically(&ga_path, ga_str.as_bytes());
    }

    Ok(())
}

/// 探测 AGY CLI 专属文件凭据（优先读取 ~/.gemini/antigravity-cli/antigravity-oauth-token）
pub fn detect_cli_dedicated_file_identity() -> Option<LocalClientIdentity> {
    let gemini_dir = resolve_gemini_dir().ok()?;
    let dedicated = gemini_dir
        .join("antigravity-cli")
        .join("antigravity-oauth-token");
    if let Ok(raw) = std::fs::read_to_string(&dedicated) {
        if let Some(id) = parse_json_identity(&raw) {
            return Some(id);
        }
    }
    None
}

/// 探测通用 CLI 回退文件凭据（jetski-standalone-oauth-token / google_accounts.json / oauth_creds.json）
pub fn detect_cli_fallback_identity() -> Option<LocalClientIdentity> {
    let gemini_dir = resolve_gemini_dir().ok()?;
    for file in ["jetski-standalone-oauth-token", "oauth_creds.json"] {
        if let Ok(raw) = std::fs::read_to_string(gemini_dir.join(file)) {
            if let Some(id) = parse_json_identity(&raw) {
                return Some(id);
            }
        }
    }
    if let Ok(raw) = std::fs::read_to_string(gemini_dir.join("google_accounts.json")) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(email) = val
                .get("active")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(LocalClientIdentity {
                    refresh_token: None,
                    email: Some(email.to_string()),
                });
            }
        }
    }
    None
}

// ============================================================================
// JEB / JetBrains 插件（Antigravity ACP）凭据读写与切换
// ============================================================================

#[derive(Serialize)]
struct AcpCredentialInfo<'a> {
    client_id: &'a str,
    client_secret: &'a str,
    refresh_token: &'a str,
    token_uri: &'static str,
    scopes: Vec<&'static str>,
    project_id: String,
}

fn write_acp_credentials_to_dir(acp_dir: &Path, creds: &SwitchCredentials<'_>) -> Result<String, String> {
    std::fs::create_dir_all(acp_dir)
        .map_err(|e| format!("创建 antigravity-acp 目录失败: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(acp_dir, std::fs::Permissions::from_mode(0o700));
    }

    let token_path = acp_dir.join("acp_token.json");
    let existing_project_id = std::fs::read_to_string(&token_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| {
            let same_rt = v
                .get("refresh_token")
                .and_then(|r| r.as_str())
                .map(|r| r == creds.refresh_token)
                .unwrap_or(false);
            if same_rt {
                v.get("project_id")
                    .and_then(|p| p.as_str())
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .map(str::to_string)
            } else {
                None
            }
        });

    let project_id = creds
        .project_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(existing_project_id)
        .unwrap_or_default();

    let acp_cred = AcpCredentialInfo {
        client_id: creds.default_client_id,
        client_secret: creds.default_client_secret,
        refresh_token: creds.refresh_token,
        token_uri: "https://oauth2.googleapis.com/token",
        scopes: vec![
            "https://www.googleapis.com/auth/cloud-platform",
            "https://www.googleapis.com/auth/userinfo.email",
            "https://www.googleapis.com/auth/aicode",
        ],
        project_id,
    };

    let acp_json = serde_json::to_string(&acp_cred)
        .map_err(|e| format!("序列化 acp_token.json 失败: {e}"))?;
    write_bytes_atomically(&token_path, acp_json.as_bytes())?;

    // 确保 settings.json 中 auth.type = "oauth-personal"，同时保留其他字段
    let settings_path = acp_dir.join("settings.json");
    let mut settings_obj = std::fs::read_to_string(&settings_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}));
    if let Some(map) = settings_obj.as_object_mut() {
        let auth = map.entry("auth".to_string()).or_insert_with(|| json!({}));
        if !auth.is_object() {
            *auth = json!({});
        }
        if let Some(auth_map) = auth.as_object_mut() {
            auth_map.insert(
                "type".to_string(),
                Value::String("oauth-personal".to_string()),
            );
        }
    }
    if let Ok(mut settings_str) = serde_json::to_string_pretty(&settings_obj) {
        settings_str.push('\n');
        let _ = write_bytes_atomically(&settings_path, settings_str.as_bytes());
    }

    Ok(acp_json)
}

pub fn write_acp_credentials(creds: &SwitchCredentials<'_>) -> Result<(), String> {
    let acp_dir = resolve_acp_dir()?;
    let acp_json = write_acp_credentials_to_dir(&acp_dir, creds)?;

    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("security")
            .args([
                "delete-generic-password",
                "-s",
                "gemini",
                "-a",
                "antigravity-acp",
            ])
            .output();
        let _ = Command::new("security")
            .args([
                "add-generic-password",
                "-s",
                "gemini",
                "-a",
                "antigravity-acp",
                "-w",
                &acp_json,
                "-A",
            ])
            .output();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = acp_json;

    Ok(())
}

pub fn detect_acp_identity() -> Option<LocalClientIdentity> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = Command::new("security")
            .args([
                "find-generic-password",
                "-s",
                "gemini",
                "-a",
                "antigravity-acp",
                "-w",
            ])
            .output()
        {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if let Some(id) = parse_json_identity(&raw) {
                    return Some(id);
                }
            }
        }
    }

    let acp_dir = resolve_acp_dir().ok()?;
    let raw = std::fs::read_to_string(acp_dir.join("acp_token.json")).ok()?;
    parse_json_identity(&raw)
}

// ============================================================================
// 跨平台进程探测与热切号（无需额外 crate）
// ============================================================================

#[derive(Debug, Clone)]
struct ProcEntry {
    pid: u32,
    ppid: u32,
    name: String,
    exe: String,
    cmd: String,
}

fn list_processes() -> Vec<ProcEntry> {
    #[cfg(target_os = "windows")]
    {
        let ps_script = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress";
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
            .creation_flags(CREATE_NO_WINDOW);
        let Ok(out) = cmd.output() else {
            return Vec::new();
        };
        if !out.status.success() {
            return Vec::new();
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let Ok(val) = serde_json::from_str::<Value>(text.trim()) else {
            return Vec::new();
        };
        let items: Vec<&Value> = match &val {
            Value::Array(arr) => arr.iter().collect(),
            Value::Object(_) => vec![&val],
            _ => Vec::new(),
        };
        items
            .into_iter()
            .filter_map(|item| {
                let pid = item.get("ProcessId")?.as_u64()? as u32;
                let ppid = item.get("ParentProcessId").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let name = item
                    .get("Name")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                let exe = item
                    .get("ExecutablePath")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                let cmd = item
                    .get("CommandLine")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                Some(ProcEntry {
                    pid,
                    ppid,
                    name,
                    exe,
                    cmd,
                })
            })
            .collect()
    }

    #[cfg(not(target_os = "windows"))]
    {
        let Ok(out) = Command::new("ps")
            .args(["-axo", "pid=,ppid=,comm=,args="])
            .output()
        else {
            return Vec::new();
        };
        if !out.status.success() {
            return Vec::new();
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let mut entries = Vec::new();
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let mut parts = trimmed.splitn(4, char::is_whitespace);
            let Some(pid_s) = parts.next() else { continue };
            let rest = trimmed[pid_s.len()..].trim_start();
            let mut parts2 = rest.splitn(2, char::is_whitespace);
            let Some(ppid_s) = parts2.next() else { continue };
            let rest2 = parts2.next().unwrap_or("").trim_start();
            let mut parts3 = rest2.splitn(2, char::is_whitespace);
            let comm = parts3.next().unwrap_or("");
            let args = parts3.next().unwrap_or(comm).trim();
            let (Ok(pid), Ok(ppid)) = (pid_s.parse::<u32>(), ppid_s.parse::<u32>()) else {
                continue;
            };
            entries.push(ProcEntry {
                pid,
                ppid,
                name: comm.to_string(),
                exe: comm.to_string(),
                cmd: args.to_string(),
            });
        }
        entries
    }
}

fn force_kill_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/F", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("kill").args(["-9", &pid.to_string()]).output();
    }
}

fn is_self_or_manager_process(entry: &ProcEntry) -> bool {
    let combined = format!(
        "{} {} {}",
        entry.name.to_ascii_lowercase(),
        entry.exe.to_ascii_lowercase(),
        entry.cmd.to_ascii_lowercase()
    );
    entry.pid == std::process::id()
        || combined.contains("cloudhub-tools")
        || combined.contains("cloudhub_tools")
        || combined.contains("antigravity-manager")
        || combined.contains("antigravity tools")
}

fn is_language_server_process(entry: &ProcEntry) -> bool {
    let name = entry.name.to_ascii_lowercase();
    let exe = entry.exe.to_ascii_lowercase();
    let cmd = entry.cmd.to_ascii_lowercase();
    name.contains("language_server")
        || exe.contains("language_server")
        || cmd.contains("language_server")
}

fn is_ide_client_entry(entry: &ProcEntry) -> bool {
    let combined = format!(
        "{} {} {}",
        entry.name.to_ascii_lowercase(),
        entry.exe.to_ascii_lowercase(),
        entry.cmd.to_ascii_lowercase()
    );
    combined.contains("antigravity ide")
        || combined.contains("antigravity-ide")
        || combined.contains("antigravity_ide")
        || combined.contains("antigravityide")
}

fn is_antigravity_host_process(entry: &ProcEntry, target: &str) -> bool {
    if is_self_or_manager_process(entry) || is_language_server_process(entry) {
        return false;
    }
    let name = entry.name.to_ascii_lowercase();
    let exe = entry.exe.to_ascii_lowercase();
    let cmd = entry.cmd.to_ascii_lowercase();
    if name.contains("agy_acp_server") || cmd.contains("agy_acp_server") {
        return false;
    }
    let is_ide = is_ide_client_entry(entry);
    if target == "ide" {
        return is_ide;
    }
    // classic antigravity
    !is_ide
        && (name.contains("antigravity")
            || exe.contains("antigravity")
            || name == "jetski"
            || name == "jetski.exe")
}

/// 终止目标客户端（antigravity / ide）进程树下的 language_server 子进程，实现无感热切号
pub fn kill_language_server_subprocesses(target: &str) -> usize {
    let procs = list_processes();
    if procs.is_empty() {
        return 0;
    }

    let mut children_by_ppid: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut by_pid: HashMap<u32, &ProcEntry> = HashMap::new();
    let mut roots = Vec::new();

    for p in &procs {
        by_pid.insert(p.pid, p);
        children_by_ppid.entry(p.ppid).or_default().push(p.pid);
        if is_antigravity_host_process(p, target) {
            roots.push(p.pid);
        }
    }

    let mut visited = HashSet::new();
    let mut frontier = roots;
    let mut target_ls_pids = Vec::new();

    while let Some(pid) = frontier.pop() {
        if let Some(children) = children_by_ppid.get(&pid) {
            for &child in children {
                if visited.insert(child) {
                    frontier.push(child);
                    if let Some(entry) = by_pid.get(&child) {
                        if !is_self_or_manager_process(entry) && is_language_server_process(entry) {
                            target_ls_pids.push(child);
                        }
                    }
                }
            }
        }
    }

    for &pid in &target_ls_pids {
        force_kill_pid(pid);
    }
    target_ls_pids.len()
}

/// 终止运行中的 agy_acp_server 进程，使 JetBrains 插件自动拉起并加载新凭据
pub fn kill_acp_server_processes() -> usize {
    let procs = list_processes();
    let mut killed = 0;
    for p in &procs {
        if is_self_or_manager_process(p) {
            continue;
        }
        let combined = format!(
            "{} {} {}",
            p.name.to_ascii_lowercase(),
            p.exe.to_ascii_lowercase(),
            p.cmd.to_ascii_lowercase()
        );
        if combined.contains("agy_acp_server") {
            force_kill_pid(p.pid);
            killed += 1;
        }
    }
    killed
}

/// 检测 AGY CLI (`agy`) 是否正在运行
pub fn is_agy_cli_running() -> bool {
    let procs = list_processes();
    procs.iter().any(|p| {
        if is_self_or_manager_process(p) {
            return false;
        }
        let mut name = p.name.to_ascii_lowercase();
        if let Some(stripped) = name.strip_suffix(".exe") {
            name = stripped.to_string();
        }
        name == "agy"
    })
}

// ============================================================================
// 统一入口：按 4 个目标执行真实客户端切换
// ============================================================================

/// 切换 Antigravity 经典客户端或 Antigravity IDE
/// - IDE：SQLite state.vscdb (Protobuf) + 系统 Keyring + 文件降级凭据 + language_server 热切号
/// - Antigravity 经典款：SQLite state.vscdb (若存在) + 系统 Keyring + 文件降级凭据 + language_server 热切号
pub fn switch_desktop_client(
    target: &str,
    vscdb_path: Option<&Path>,
    creds: &SwitchCredentials<'_>,
) -> Result<(bool, String), String> {
    let apply_once = || -> Result<(bool, bool, bool), String> {
        let mut sqlite_ok = false;
        let mut sqlite_err = None;
        if let Some(db_path) = vscdb_path {
            match inject_vscdb_credentials(db_path, creds) {
                Ok(()) => sqlite_ok = true,
                Err(e) => sqlite_err = Some(e),
            }
        }

        let keyring_res = write_system_keyring(creds);
        let keyring_ok = keyring_res.is_ok();
        let file_ok = write_file_credentials(creds, false).is_ok();

        if !sqlite_ok && !keyring_ok {
            return Err(sqlite_err
                .or_else(|| keyring_res.err())
                .unwrap_or_else(|| "写入本机 Antigravity 凭据失败".to_string()));
        }
        Ok((sqlite_ok, keyring_ok, file_ok))
    };

    let (sqlite_ok, keyring_ok, file_ok) = apply_once()?;
    let killed_ls = kill_language_server_subprocesses(target);
    if killed_ls > 0 {
        // 杀完 language_server 后补写一次，防止旧子进程退出瞬间回写旧 token
        let _ = apply_once();
    }

    let label = if target == "ide" {
        "Antigravity IDE"
    } else {
        "Antigravity"
    };
    let mut channels = Vec::new();
    if sqlite_ok {
        channels.push("state.vscdb");
    }
    if keyring_ok {
        channels.push("系统凭据库");
    }
    if file_ok {
        channels.push("本地回退文件");
    }
    let mut msg = format!("已切换 {label} 账号（已同步：{}）", channels.join("、"));
    if killed_ls > 0 {
        msg.push_str(&format!(
            "，已热重启 {killed_ls} 个 language_server 进程以立即生效"
        ));
    } else if target == "ide" && !sqlite_ok {
        msg.push_str("（未检测到 IDE 的 state.vscdb，仅同步系统凭据与回退文件）");
    }
    Ok((sqlite_ok || keyring_ok || file_ok, msg))
}

/// 切换 JEB / JetBrains 插件（Antigravity ACP）
pub fn switch_jeb_client(creds: &SwitchCredentials<'_>) -> Result<(bool, String), String> {
    write_acp_credentials(creds)?;
    let killed = kill_acp_server_processes();
    if killed > 0 {
        // 杀进程后补写一次，防止旧 agy_acp_server 回写旧 token
        let _ = write_acp_credentials(creds);
    }

    // 回读校验 refresh_token
    let verified = detect_acp_identity()
        .and_then(|id| id.refresh_token)
        .map(|rt| !creds.refresh_token.is_empty() && rt == creds.refresh_token)
        .unwrap_or(false);
    if !verified {
        return Err("写入 JEB (ACP) 凭据后回读校验失败，请检查 ~/.gemini/antigravity-acp 权限".to_string());
    }

    let msg = if killed > 0 {
        format!(
            "已切换 JEB / JetBrains 插件账号并校验通过，已重启 {killed} 个 agy_acp_server 进程"
        )
    } else {
        "已切换 JEB / JetBrains 插件账号（已同步 acp_token.json 与 settings.json 并校验通过）"
            .to_string()
    };
    Ok((true, msg))
}

/// 切换 AGY CLI (`agy`)
pub fn switch_cli_client(creds: &SwitchCredentials<'_>) -> Result<(bool, String), String> {
    write_system_keyring(creds)?;
    let file_ok = write_file_credentials(creds, true).is_ok();

    // 回读系统凭据库校验，确保 agy CLI 下次读取到的确实是新账号
    let stored = read_system_keyring_identity()?;
    if creds.refresh_token.is_empty()
        || stored.refresh_token.as_deref() != Some(creds.refresh_token)
    {
        return Err(
            "系统凭据库回读校验不匹配，AGY CLI 账号切换未确认生效".to_string(),
        );
    }

    let agy_running = is_agy_cli_running();
    let mut msg = if file_ok {
        "已切换 AGY CLI 账号并校验通过（已同步系统凭据库与 antigravity-oauth-token）".to_string()
    } else {
        "已切换 AGY CLI 账号并校验通过（已同步系统凭据库）".to_string()
    };
    if agy_running {
        msg.push_str("；检测到 agy 正在运行，请重启终端会话以应用新账号");
    }
    Ok((true, msg))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protobuf_oauth_roundtrip_and_topic_preservation() {
        let other_entry = create_unified_topic_entry("otherKey", b"keep-me");
        let oauth_v1 = create_oauth_info(
            "access-1",
            "1//refresh-old",
            1_800_000_000,
            false,
            None,
            Some("old@gmail.com"),
        );
        let mut topic = other_entry;
        topic.extend(create_unified_topic_entry(
            "oauthTokenInfoSentinelKey",
            &oauth_v1,
        ));

        let oauth_v2 = create_oauth_info(
            "access-2",
            "1//refresh-new",
            1_900_000_000,
            true,
            Some("id-tok"),
            Some("user@gmail.com"),
        );
        let mut updated = remove_unified_topic_entry(&topic, "oauthTokenInfoSentinelKey").unwrap();
        updated.extend(create_unified_topic_entry(
            "oauthTokenInfoSentinelKey",
            &oauth_v2,
        ));
        let b64 = B64_STANDARD.encode(&updated);

        // 确认旧 otherKey 被保留
        let (k_other, v_other) = decode_unified_state_entry(&b64, Some("otherKey")).unwrap();
        assert_eq!(k_other, "otherKey");
        assert_eq!(v_other, b"keep-me");

        // 确认新 oauthTokenInfoSentinelKey 可正确解码出新 refresh_token
        let (k_oauth, v_oauth) =
            decode_unified_state_entry(&b64, Some("oauthTokenInfoSentinelKey")).unwrap();
        assert_eq!(k_oauth, "oauthTokenInfoSentinelKey");
        let rt = String::from_utf8(find_field(&v_oauth, 3).unwrap().unwrap()).unwrap();
        assert_eq!(rt, "1//refresh-new");
    }

    #[test]
    fn vscdb_injection_writes_unified_state_and_detects_identity() {
        let dir = std::env::temp_dir().join(format!("cloudhub-ag-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("state.vscdb");
        let _ = std::fs::remove_file(&db_path);

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)",
                [],
            )
            .unwrap();
        }

        let creds = SwitchCredentials {
            email: "tester@gmail.com",
            access_token: "ya29.test-access",
            refresh_token: "1//test-refresh-token",
            expiry_sec: 1_900_000_000,
            id_token: None,
            project_id: Some("demo-project"),
            oauth_client_key: Some("antigravity_enterprise"),
            is_gcp_tos: false,
            service_machine_id: Some("mac-machine-123"),
            default_client_id: "cid",
            default_client_secret: "csecret",
        };
        inject_vscdb_credentials(&db_path, &creds).unwrap();

        let detected = detect_vscdb_identity(&db_path).unwrap();
        assert_eq!(
            detected.refresh_token.as_deref(),
            Some("1//test-refresh-token")
        );
        assert_eq!(detected.email.as_deref(), Some("tester@gmail.com"));

        let conn = Connection::open(&db_path).unwrap();
        let onboarding: String = conn
            .query_row(
                "SELECT value FROM ItemTable WHERE key = 'antigravityOnboarding'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(onboarding, "true");
        let smid: String = conn
            .query_row(
                "SELECT value FROM ItemTable WHERE key = 'telemetry.serviceMachineId'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(smid, "mac-machine-123");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn acp_credentials_write_expected_schema_and_settings() {
        let dir = std::env::temp_dir().join(format!("cloudhub-acp-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let creds = SwitchCredentials {
            email: "jeb@gmail.com",
            access_token: "ya29.test",
            refresh_token: "1//acp-rt",
            expiry_sec: 1_900_000_000,
            id_token: None,
            project_id: Some("my-proj"),
            oauth_client_key: None,
            is_gcp_tos: false,
            service_machine_id: None,
            default_client_id: "test-cid",
            default_client_secret: "test-csecret",
        };

        write_acp_credentials_to_dir(&dir, &creds).unwrap();
        let raw_token = std::fs::read_to_string(dir.join("acp_token.json")).unwrap();
        let token_val: Value = serde_json::from_str(&raw_token).unwrap();
        assert_eq!(token_val["client_id"], "test-cid");
        assert_eq!(token_val["refresh_token"], "1//acp-rt");
        assert_eq!(token_val["project_id"], "my-proj");
        assert_eq!(token_val["token_uri"], "https://oauth2.googleapis.com/token");

        let raw_settings = std::fs::read_to_string(dir.join("settings.json")).unwrap();
        let settings_val: Value = serde_json::from_str(&raw_settings).unwrap();
        assert_eq!(settings_val["auth"]["type"], "oauth-personal");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_credentials_isolate_agy_cli_token() {
        let dir = std::env::temp_dir().join(format!("cloudhub-cli-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let creds = SwitchCredentials {
            email: "cli@gmail.com",
            access_token: "ya29.test",
            refresh_token: "1//cli-rt",
            expiry_sec: 1_900_000_000,
            id_token: None,
            project_id: None,
            oauth_client_key: None,
            is_gcp_tos: false,
            service_machine_id: None,
            default_client_id: "cid",
            default_client_secret: "csecret",
        };

        // 经典款写入不应创建 antigravity-cli/antigravity-oauth-token
        write_file_credentials_to_dir(&dir, &creds, false).unwrap();
        assert!(dir.join("jetski-standalone-oauth-token").is_file());
        assert!(!dir
            .join("antigravity-cli")
            .join("antigravity-oauth-token")
            .exists());

        // AGY CLI 切换才写入专属文件
        write_file_credentials_to_dir(&dir, &creds, true).unwrap();
        assert!(dir
            .join("antigravity-cli")
            .join("antigravity-oauth-token")
            .is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
