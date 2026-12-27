use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

const ALIYUN_DETECT_WS_URL: &str = "wss://boce.aliyun.com/detect";
const DOMAIN_DETECT_TIMEOUT_SECS: u64 = 15;
const DEFAULT_SCAN_PORTS: [u16; 8] = [21, 22, 80, 443, 3306, 6379, 8080, 8888];

pub fn definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "dev_toolbox_domain_check",
            "description": "Run CloudHub DevToolbox Aliyun domain & website check (domain registrar, expiry, status, authoritative/recursive DNS records, TTL, ICP/Beian filing status, MIIT blacklist, Ping/HTTP status, local Baota panel/cloud account ownership, and optional HTTPS TLS certificate). Read-only.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "domain": {
                        "type": "string",
                        "description": "Domain name or URL (e.g. www.wlphp.com or https://www.wlphp.com)"
                    },
                    "includeTls": {
                        "type": "boolean",
                        "description": "Whether to also inspect the HTTPS TLS certificate (auto-enabled when input starts with https://)"
                    },
                    "tlsPort": {
                        "type": "integer",
                        "description": "Optional TLS port (defaults to 443)"
                    }
                },
                "required": ["domain"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "dev_toolbox_port_scan",
            "description": "Run CloudHub DevToolbox TCP port scan on a host or domain (detects open/closed/timeout ports, resolved IP, and suspected local proxy/tunnel takeover). Read-only.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "host": {
                        "type": "string",
                        "description": "Target IP address or domain name"
                    },
                    "ports": {
                        "type": "array",
                        "items": { "type": "integer", "minimum": 1, "maximum": 65535 },
                        "description": "Optional list of TCP ports (defaults to [21, 22, 80, 443, 3306, 6379, 8080, 8888])"
                    }
                },
                "required": ["host"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "dev_toolbox_tls_cert",
            "description": "Run CloudHub DevToolbox SSL/TLS certificate inspection for a domain/port (trust verification, issuer, subject, validity dates, remaining days, SANs). Read-only.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "domain": {
                        "type": "string",
                        "description": "Domain name (or https:// URL)"
                    },
                    "port": {
                        "type": "integer",
                        "description": "Optional TLS port (defaults to 443)"
                    }
                },
                "required": ["domain"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "dev_toolbox_hash_digest",
            "description": "Compute irreversible hash/digest using CloudHub DevToolbox (MD5, SHA1, SHA256, SHA512, HMAC-SHA256) with optional salt mode. Read-only.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "algorithm": {
                        "type": "string",
                        "enum": ["md5", "sha1", "sha256", "sha512", "hmac-sha256"],
                        "description": "Digest algorithm"
                    },
                    "input": {
                        "type": "string",
                        "description": "Plaintext input string"
                    },
                    "salt": {
                        "type": "string",
                        "description": "Optional salt or HMAC key"
                    },
                    "saltMode": {
                        "type": "string",
                        "enum": ["none", "suffix", "prefix", "double_suffix"],
                        "description": "Salt combination mode (defaults to none)"
                    }
                },
                "required": ["algorithm", "input"],
                "additionalProperties": false
            }
        }),
    ]
}

fn extract_domain_and_https(raw: &str) -> (String, bool, Option<u16>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (String::new(), false, None);
    }
    let is_https = trimmed.to_ascii_lowercase().starts_with("https://");
    let without_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let without_auth = without_scheme
        .rsplit_once('@')
        .map(|(_, rest)| rest)
        .unwrap_or(without_scheme);
    let host_port = without_auth.split('/').next().unwrap_or("").trim();
    let (host, port) = if let Some((h, p)) = host_port.rsplit_once(':') {
        if !h.is_empty() && p.chars().all(|c| c.is_ascii_digit()) {
            (h, p.parse::<u16>().ok().filter(|v| *v > 0))
        } else {
            (host_port, None)
        }
    } else {
        (host_port, None)
    };
    (host.to_ascii_lowercase(), is_https, port)
}

fn is_valid_domain_chars(domain: &str) -> bool {
    !domain.is_empty()
        && domain.len() <= 253
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && domain
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DomainCheckInput {
    domain: String,
    #[serde(default, rename = "includeTls")]
    include_tls: Option<bool>,
    #[serde(default, rename = "tlsPort")]
    tls_port: Option<u16>,
}

#[derive(Default)]
struct DomainDetectAcc {
    valid: Option<bool>,
    registrar: Option<String>,
    aliyun_domain: Option<bool>,
    expired: Option<bool>,
    statuses: Vec<String>,
    dns_servers: Vec<String>,
    include_ali_dns: Option<bool>,
    auth_records: Vec<Value>,
    recursive_records: Vec<Value>,
    recursive_ok: Option<bool>,
    ttl: Option<i64>,
    beian: Option<bool>,
    icp_number: Option<String>,
    icp_black: Option<bool>,
    miit_black: Option<bool>,
    ping_ok: Option<bool>,
    http_code: Option<i64>,
    http_timeout: Option<bool>,
    finished: bool,
}

fn normalize_dns_records(data: &Value) -> Vec<Value> {
    let Some(obj) = data.as_object() else {
        return Vec::new();
    };
    let mut records = Vec::new();
    for (record_type, value) in obj {
        let values: Vec<String> = match value {
            Value::Array(arr) => arr
                .iter()
                .filter_map(|v| match v {
                    Value::String(s) => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .filter(|s| !s.is_empty())
                .collect(),
            Value::String(s) if !s.is_empty() => vec![s.clone()],
            _ => Vec::new(),
        };
        if !values.is_empty() {
            records.push(json!({ "type": record_type, "values": values }));
        }
    }
    records
}

fn collect_resolved_ips(acc: &DomainDetectAcc) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut ips = Vec::new();
    for record in acc.auth_records.iter().chain(acc.recursive_records.iter()) {
        let rtype = record
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        if rtype != "A" && rtype != "AAAA" {
            continue;
        }
        if let Some(vals) = record.get("values").and_then(Value::as_array) {
            for val in vals {
                let Some(raw) = val.as_str() else { continue };
                let ip = raw.trim().to_ascii_lowercase();
                if ip.parse::<std::net::IpAddr>().is_ok() && seen.insert(ip.clone()) {
                    ips.push(ip);
                    if ips.len() >= 32 {
                        return ips;
                    }
                }
            }
        }
    }
    ips
}

async fn connect_aliyun_detect_ws() -> Result<
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    String,
> {
    let mut url = ALIYUN_DETECT_WS_URL.to_string();
    for _ in 0..3 {
        let mut req = url
            .as_str()
            .into_client_request()
            .map_err(|e| format!("构造阿里云域名检测请求失败：{e}"))?;
        let headers = req.headers_mut();
        headers.insert("Origin", HeaderValue::from_static("https://boce.aliyun.com"));
        headers.insert(
            "User-Agent",
            HeaderValue::from_static(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            ),
        );
        headers.insert(
            "Accept-Language",
            HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
        );
        headers.insert("Cache-Control", HeaderValue::from_static("no-cache"));
        headers.insert("Pragma", HeaderValue::from_static("no-cache"));

        match tokio::time::timeout(Duration::from_secs(4), tokio_tungstenite::connect_async(req))
            .await
        {
            Err(_) => return Err("连接阿里云域名检测服务超时".to_string()),
            Ok(Ok((ws, _))) => return Ok(ws),
            Ok(Err(WsError::Http(resp))) if resp.status().is_redirection() => {
                let Some(loc) = resp
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return Err(format!("连接阿里云域名检测服务失败：HTTP {}", resp.status()));
                };
                let next_url = if loc.starts_with("wss://") || loc.starts_with("ws://") {
                    loc.to_string()
                } else if let Some(rest) = loc.strip_prefix("https://") {
                    format!("wss://{rest}")
                } else if let Some(rest) = loc.strip_prefix("http://") {
                    format!("ws://{rest}")
                } else {
                    return Err(format!(
                        "阿里云域名检测服务返回重定向（{}），请稍后重试或在编程工具箱中直接检测",
                        resp.status()
                    ));
                };
                url = next_url;
            }
            Ok(Err(e)) => return Err(format!("连接阿里云域名检测服务失败：{e}")),
        }
    }
    Err("连接阿里云域名检测服务失败：重定向次数过多".to_string())
}

async fn run_aliyun_domain_detect(domain: &str) -> Result<DomainDetectAcc, String> {
    let mut ws = connect_aliyun_detect_ws().await?;

    let payload = json!({ "type": "search", "data": domain }).to_string();
    ws.send(Message::Text(payload.into()))
        .await
        .map_err(|e| format!("发送域名检测请求失败：{e}"))?;

    let mut acc = DomainDetectAcc::default();
    let deadline = tokio::time::sleep(Duration::from_secs(DOMAIN_DETECT_TIMEOUT_SECS));
    tokio::pin!(deadline);

    loop {
        tokio::select! {
            _ = &mut deadline => {
                break;
            }
            msg = ws.next() => {
                let Some(msg) = msg else { break };
                let Ok(msg) = msg else { break };
                let text = match msg {
                    Message::Text(t) => t.to_string(),
                    Message::Close(_) => break,
                    _ => continue,
                };
                let Ok(parsed) = serde_json::from_str::<Value>(&text) else { continue };
                let action = parsed.get("action").and_then(Value::as_str).unwrap_or("");
                let ok = parsed.get("code").and_then(Value::as_i64) == Some(200);
                let data = parsed.get("data").unwrap_or(&Value::Null);

                match action {
                    "DOMAIN_VALID" => acc.valid = Some(ok),
                    "DOMAIN_REGISTRAR" if ok => {
                        acc.registrar = data.get("registrar").and_then(Value::as_str).map(str::to_string);
                        acc.aliyun_domain = data.get("aliyunDomain").and_then(Value::as_bool);
                    }
                    "DOMAIN_EXPIRED_STATUS" if ok => {
                        acc.expired = data.get("expired").and_then(Value::as_bool);
                    }
                    "DOMAIN_STATUS" if ok => {
                        let list = data
                            .get("status")
                            .or_else(|| data.get("domainStatus"))
                            .and_then(Value::as_array);
                        if let Some(arr) = list {
                            acc.statuses = arr
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect();
                        }
                    }
                    "AUTHORITATIVE_DNS" if ok => {
                        if let Some(arr) = data.get("dnsServer").and_then(Value::as_array) {
                            acc.dns_servers = arr
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect();
                        }
                        acc.include_ali_dns = data.get("includeAliDns").and_then(Value::as_bool);
                    }
                    "AUTHORITATIVE_DNS_RESOLVE_RESULT" if ok => {
                        acc.auth_records = normalize_dns_records(data);
                    }
                    "RECURSIVE_DNS_RESOLVE_RESULT" if ok => {
                        acc.recursive_records = normalize_dns_records(data);
                    }
                    "RECURSIVE_STATUS" if ok => {
                        acc.recursive_ok = Some(data.get("status").and_then(Value::as_str) == Some("OK"));
                    }
                    "TTL" if ok => {
                        acc.ttl = data.get("ttl").and_then(Value::as_i64);
                    }
                    "BEIAN_STATUS" if ok => {
                        acc.beian = data.get("beian").and_then(Value::as_bool);
                        acc.icp_number = data
                            .get("icpNumber")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        acc.icp_black = data.get("icpBlack").and_then(Value::as_bool);
                    }
                    "MIIT_BLACK_LIST" if ok => {
                        acc.miit_black = data.get("inMiitBlackList").and_then(Value::as_bool);
                    }
                    "PING_STATUS" if ok => {
                        acc.ping_ok = Some(data.get("status").and_then(Value::as_str) == Some("OK"));
                    }
                    "WEBSITE_STATUS" if ok => {
                        acc.http_code = data.get("httpCode").and_then(Value::as_i64);
                        acc.http_timeout = data.get("timeout").and_then(Value::as_bool);
                    }
                    "CLOSE" => {
                        acc.finished = true;
                        break;
                    }
                    _ => {}
                }
            }
        }
    }

    let _ = ws.close(None).await;
    Ok(acc)
}

fn root_domain_for_ns(domain: &str) -> Option<String> {
    let parts: Vec<&str> = domain.split('.').filter(|s| !s.is_empty()).collect();
    if parts.len() <= 2 {
        return None;
    }
    Some(parts[parts.len() - 2..].join("."))
}

async fn run_local_domain_detect(domain: &str) -> DomainDetectAcc {
    let mut acc = DomainDetectAcc::default();
    let mut v4 = Vec::new();
    let mut v6 = Vec::new();
    if let Ok(Ok(addrs)) = tokio::time::timeout(
        Duration::from_secs(4),
        tokio::net::lookup_host((domain, 80)),
    )
    .await
    {
        for addr in addrs {
            let ip = addr.ip().to_string();
            match addr.ip() {
                std::net::IpAddr::V4(_) => {
                    if !v4.contains(&ip) {
                        v4.push(ip);
                    }
                }
                std::net::IpAddr::V6(_) => {
                    if !v6.contains(&ip) {
                        v6.push(ip);
                    }
                }
            }
        }
    }
    if !v4.is_empty() {
        acc.recursive_records.push(json!({ "type": "A", "values": v4 }));
    }
    if !v6.is_empty() {
        acc.recursive_records.push(json!({ "type": "AAAA", "values": v6 }));
    }
    let has_ip = !acc.recursive_records.is_empty();
    acc.recursive_ok = Some(has_ip);

    let ns_list_opt = match crate::commands::domains::resolve_domain_nameservers(domain.to_string()).await {
        Ok(list) if !list.is_empty() => Some(list),
        _ => match root_domain_for_ns(domain) {
            Some(root) => crate::commands::domains::resolve_domain_nameservers(root).await.ok().filter(|l| !l.is_empty()),
            None => None,
        },
    };
    if let Some(ns_list) = ns_list_opt {
        acc.include_ali_dns = Some(ns_list.iter().any(|ns| {
            let lower = ns.to_ascii_lowercase();
            lower.contains("hichina.com") || lower.contains("alidns.com")
        }));
        acc.dns_servers = ns_list;
    }

    acc.valid = Some(has_ip || !acc.dns_servers.is_empty());

    if let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .connect_timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::limited(5))
        .danger_accept_invalid_certs(true)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) CloudHub-Tools/1.0")
        .build()
    {
        let mut probed = false;
        for scheme in ["https", "http"] {
            let url = format!("{scheme}://{domain}/");
            match client.get(&url).send().await {
                Ok(resp) => {
                    acc.http_code = Some(resp.status().as_u16() as i64);
                    acc.http_timeout = Some(false);
                    acc.ping_ok = Some(true);
                    probed = true;
                    break;
                }
                Err(err) if err.is_timeout() => {
                    acc.http_timeout = Some(true);
                }
                Err(_) => {}
            }
        }
        if !probed && acc.ping_ok.is_none() {
            acc.ping_ok = Some(false);
        }
    }

    acc.finished = true;
    acc
}

pub async fn domain_check(input: &Value) -> Result<Value, String> {
    let parsed = DomainCheckInput::deserialize(input).map_err(|_| "域名检测参数无效")?;
    let (domain, is_https, parsed_port) = extract_domain_and_https(&parsed.domain);
    if !is_valid_domain_chars(&domain) {
        return Err("请输入有效的域名，例如 www.wlphp.com 或 wlphp.com".into());
    }

    let (acc, source, fallback_reason) = match run_aliyun_domain_detect(&domain).await {
        Ok(acc) => (acc, "cloudhub_dev_toolbox_aliyun_detect", None),
        Err(ws_err) => {
            let local_acc = run_local_domain_detect(&domain).await;
            (local_acc, "cloudhub_dev_toolbox_local_fallback", Some(ws_err))
        }
    };
    let resolved_ips = collect_resolved_ips(&acc);
    let ownership = crate::commands::dev_toolbox::dev_toolbox_lookup_site_ownership(
        domain.clone(),
        Some(resolved_ips.clone()),
    )
    .ok();

    let is_local_fallback = fallback_reason.is_some();
    let want_tls = parsed.include_tls.unwrap_or(is_https || (is_local_fallback && !resolved_ips.is_empty()));
    let tls_report = if want_tls {
        let port = parsed.tls_port.or(parsed_port).unwrap_or(443);
        Some(
            match crate::commands::dev_toolbox::dev_toolbox_check_tls_cert(
                domain.clone(),
                Some(port),
            )
            .await
            {
                Ok(report) => serde_json::to_value(report).unwrap_or(Value::Null),
                Err(err) => json!({ "error": err.message }),
            },
        )
    } else {
        None
    };

    Ok(json!({
        "source": source,
        "fallbackReason": fallback_reason,
        "domain": domain,
        "finished": acc.finished,
        "valid": acc.valid,
        "registrar": acc.registrar,
        "aliyunDomain": acc.aliyun_domain,
        "expired": acc.expired,
        "statuses": acc.statuses,
        "beian": {
            "registered": acc.beian,
            "icpNumber": acc.icp_number,
            "icpBlack": acc.icp_black,
            "miitBlack": acc.miit_black
        },
        "dns": {
            "dnsServers": acc.dns_servers,
            "includeAliDns": acc.include_ali_dns,
            "authRecords": acc.auth_records,
            "recursiveRecords": acc.recursive_records,
            "recursiveOk": acc.recursive_ok,
            "ttl": acc.ttl
        },
        "website": {
            "pingOk": acc.ping_ok,
            "httpCode": acc.http_code,
            "httpTimeout": acc.http_timeout
        },
        "ownership": ownership.and_then(|o| serde_json::to_value(o).ok()),
        "tlsCert": tls_report
    }))
}

fn format_dns_record_lines(records: &[Value]) -> Vec<String> {
    let mut lines = Vec::new();
    for rec in records {
        let rtype = rec.get("type").and_then(Value::as_str).unwrap_or("").trim();
        let vals: Vec<&str> = rec
            .get("values")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        if !rtype.is_empty() && !vals.is_empty() {
            let formatted_vals: Vec<String> = vals.iter().take(6).map(|v| format!("`{v}`")).collect();
            let more = if vals.len() > 6 {
                format!(" 等共 {} 条", vals.len())
            } else {
                String::new()
            };
            lines.push(format!("- **{}**：{}{}", rtype, formatted_vals.join("、"), more));
        }
    }
    lines
}

/// 供小小驼直接发送域名时调用：复用编程工具箱「阿里云域名检测」并输出美观的 Markdown 报告。
pub async fn format_domain_check_report(raw_input: &str) -> Result<String, String> {
    let data = domain_check(&json!({ "domain": raw_input })).await?;
    let domain = data
        .get("domain")
        .and_then(Value::as_str)
        .unwrap_or(raw_input.trim());

    let valid = data.get("valid").and_then(Value::as_bool);
    let expired = data.get("expired").and_then(Value::as_bool);
    let registrar = data
        .get("registrar")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let aliyun_domain = data.get("aliyunDomain").and_then(Value::as_bool);
    let statuses: Vec<&str> = data
        .get("statuses")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();

    let domain_status = match (valid, expired) {
        (Some(false), _) => "❌ 域名无效或未注册".to_string(),
        (_, Some(true)) => "⚠️ 域名已过期".to_string(),
        (Some(true), _) => "✅ 正常".to_string(),
        _ => "待确认".to_string(),
    };
    let mut reg_parts = Vec::new();
    if let Some(reg) = registrar {
        reg_parts.push(reg.to_string());
    }
    if aliyun_domain == Some(true) {
        reg_parts.push("阿里云域名".to_string());
    }
    let registrar_text = if reg_parts.is_empty() {
        "未知".to_string()
    } else {
        reg_parts.join(" · ")
    };

    let beian = &data["beian"];
    let beian_registered = beian.get("registered").and_then(Value::as_bool);
    let icp_number = beian
        .get("icpNumber")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let icp_black = beian.get("icpBlack").and_then(Value::as_bool) == Some(true);
    let miit_black = beian.get("miitBlack").and_then(Value::as_bool) == Some(true);
    let mut beian_text = match (beian_registered, icp_number) {
        (Some(true), Some(num)) => format!("✅ 已备案（`{num}`）"),
        (Some(true), None) => "✅ 已备案".to_string(),
        (Some(false), _) => "⚪ 未备案".to_string(),
        _ => "未检出".to_string(),
    };
    if icp_black || miit_black {
        beian_text.push_str(" · ⚠️ 命中黑名单");
    }

    let dns = &data["dns"];
    let recursive_ok = dns.get("recursiveOk").and_then(Value::as_bool);
    let ttl = dns.get("ttl").and_then(Value::as_i64);
    let include_ali_dns = dns.get("includeAliDns").and_then(Value::as_bool);
    let mut dns_summary = match recursive_ok {
        Some(true) => "✅ 递归解析正常".to_string(),
        Some(false) => "⚠️ 递归解析异常".to_string(),
        None => "待确认".to_string(),
    };
    if let Some(t) = ttl {
        dns_summary.push_str(&format!("（TTL `{t}s`）"));
    }
    if include_ali_dns == Some(true) {
        dns_summary.push_str(" · 阿里 DNS");
    }

    let website = &data["website"];
    let ping_ok = website.get("pingOk").and_then(Value::as_bool);
    let http_code = website.get("httpCode").and_then(Value::as_i64);
    let http_timeout = website.get("httpTimeout").and_then(Value::as_bool) == Some(true);
    let ping_str = match ping_ok {
        Some(true) => "Ping ✅ 可达",
        Some(false) => "Ping ❌ 不可达",
        None => "Ping 未知",
    };
    let http_str = if http_timeout {
        "HTTP ⚠️ 超时".to_string()
    } else if let Some(code) = http_code {
        if (200..400).contains(&code) {
            format!("HTTP ✅ `{code}`")
        } else {
            format!("HTTP ⚠️ `{code}`")
        }
    } else {
        "HTTP 未返回".to_string()
    };

    let is_local_fallback = data.get("source").and_then(Value::as_str) == Some("cloudhub_dev_toolbox_local_fallback");
    let mut out = String::new();
    if is_local_fallback {
        out.push_str(&format!("### 域名检测 · `{domain}`\n\n"));
        out.push_str("> 阿里云拨测服务暂不可用，已自动切换本机实时检测（DNS / HTTP / 证书 / 云枢归属）\n\n");
    } else {
        out.push_str(&format!("### 阿里云域名检测 · `{domain}`\n\n"));
    }
    out.push_str("| 检测项 | 结果 |\n");
    out.push_str("| --- | --- |\n");
    out.push_str(&format!("| 域名状态 | {domain_status} |\n"));
    if !is_local_fallback || registrar.is_some() {
        out.push_str(&format!("| 注册商 | {registrar_text} |\n"));
    }
    if !is_local_fallback || beian_registered.is_some() {
        out.push_str(&format!("| ICP 备案 | {beian_text} |\n"));
    }
    out.push_str(&format!("| DNS 状态 | {dns_summary} |\n"));
    out.push_str(&format!("| 网站连通性 | {ping_str} · {http_str} |\n"));
    if !statuses.is_empty() {
        let joined = statuses
            .iter()
            .take(5)
            .map(|s| format!("`{s}`"))
            .collect::<Vec<_>>()
            .join(" ");
        out.push_str(&format!("| 状态标识 | {joined} |\n"));
    }

    let auth_records = dns
        .get("authRecords")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let recursive_records = dns
        .get("recursiveRecords")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let dns_servers: Vec<&str> = dns
        .get("dnsServers")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();

    let record_lines = if !auth_records.is_empty() {
        format_dns_record_lines(auth_records)
    } else {
        format_dns_record_lines(recursive_records)
    };
    if !record_lines.is_empty() || !dns_servers.is_empty() {
        out.push_str("\n### DNS 解析详情\n");
        for line in record_lines {
            out.push_str(&line);
            out.push('\n');
        }
        if !dns_servers.is_empty() {
            let ns_list = dns_servers
                .iter()
                .take(4)
                .map(|s| format!("`{s}`"))
                .collect::<Vec<_>>()
                .join("、");
            out.push_str(&format!("- **NS 服务器**：{ns_list}\n"));
        }
    }

    if let Some(ownership) = data.get("ownership").filter(|v| !v.is_null()) {
        let panels = ownership
            .get("panels")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let accounts = ownership
            .get("accounts")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        if !panels.is_empty() || !accounts.is_empty() {
            out.push_str("\n### 云枢本地归属\n");
            for acc in accounts.iter().take(4) {
                let name = acc.get("accountName").and_then(Value::as_str).unwrap_or("");
                let cloud = acc.get("cloudType").and_then(Value::as_str).unwrap_or("");
                if !name.is_empty() {
                    out.push_str(&format!("- **云账号**：{name}（{cloud}）\n"));
                }
            }
            for panel in panels.iter().take(4) {
                let name = panel.get("panelName").and_then(Value::as_str).unwrap_or("");
                let site = panel.get("matchedSiteName").and_then(Value::as_str);
                if !name.is_empty() {
                    if let Some(site) = site.filter(|s| !s.is_empty()) {
                        out.push_str(&format!("- **运维面板**：{name} · 站点 `{site}`\n"));
                    } else {
                        out.push_str(&format!("- **运维面板**：{name}\n"));
                    }
                }
            }
        }
    }

    if let Some(tls) = data.get("tlsCert").filter(|v| v.is_object()) {
        if let Some(err) = tls.get("error").and_then(Value::as_str) {
            out.push_str(&format!("\n### HTTPS 证书\n- ⚠️ 检测失败：{err}\n"));
        } else {
            let verified = tls.get("verified").and_then(Value::as_bool).unwrap_or(false);
            let days = tls.get("daysRemaining").and_then(Value::as_i64);
            let issuer = tls.get("issuer").and_then(Value::as_str).unwrap_or("未知");
            let trust = if verified { "✅ 校验通过" } else { "⚠️ 校验未通过" };
            let days_str = days.map(|d| format!("剩余 `{d}` 天")).unwrap_or_default();
            out.push_str("\n### HTTPS 证书\n");
            out.push_str(&format!("- **状态**：{trust} {days_str}\n"));
            out.push_str(&format!("- **签发机构**：{issuer}\n"));
        }
    }

    Ok(out.trim_end().to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PortScanInput {
    host: String,
    #[serde(default)]
    ports: Option<Vec<u16>>,
}

pub async fn port_scan(input: &Value) -> Result<Value, String> {
    let parsed = PortScanInput::deserialize(input).map_err(|_| "端口扫描参数无效")?;
    let (extracted, _, _) = extract_domain_and_https(&parsed.host);
    let host = if extracted.is_empty() {
        parsed.host.trim().to_string()
    } else {
        extracted
    };
    let ports = match parsed.ports {
        Some(list) if !list.is_empty() => list,
        _ => DEFAULT_SCAN_PORTS.to_vec(),
    };
    let items = crate::commands::dev_toolbox::dev_toolbox_port_scan(host.clone(), ports)
        .await
        .map_err(|e| e.message)?;
    let open_ports: Vec<u16> = items
        .iter()
        .filter(|i| i.status == "open")
        .map(|i| i.port)
        .collect();
    let resolved_ip = items.iter().find_map(|i| i.resolved_ip.clone());
    let tunnel_suspected = items.iter().any(|i| i.tunnel_suspected == Some(true));
    Ok(json!({
        "source": "cloudhub_dev_toolbox_port_scan",
        "host": host,
        "resolvedIp": resolved_ip,
        "tunnelSuspected": tunnel_suspected,
        "openPorts": open_ports,
        "results": items
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TlsCertInput {
    domain: String,
    #[serde(default)]
    port: Option<u16>,
}

pub async fn tls_cert(input: &Value) -> Result<Value, String> {
    let parsed = TlsCertInput::deserialize(input).map_err(|_| "TLS 证书检测参数无效")?;
    let (domain, _, parsed_port) = extract_domain_and_https(&parsed.domain);
    let target = if domain.is_empty() {
        parsed.domain.trim().to_string()
    } else {
        domain
    };
    let port = parsed.port.or(parsed_port);
    let report = crate::commands::dev_toolbox::dev_toolbox_check_tls_cert(target, port)
        .await
        .map_err(|e| e.message)?;
    serde_json::to_value(report).map_err(|e| format!("序列化证书结果失败：{e}"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HashDigestInput {
    algorithm: String,
    input: String,
    #[serde(default)]
    salt: Option<String>,
    #[serde(default, rename = "saltMode")]
    salt_mode: Option<String>,
}

pub fn hash_digest(input: &Value) -> Result<Value, String> {
    let parsed = HashDigestInput::deserialize(input).map_err(|_| "摘要计算参数无效")?;
    let res = crate::commands::dev_toolbox::dev_toolbox_hash_digest(
        parsed.algorithm.clone(),
        parsed.input,
        parsed.salt,
        parsed.salt_mode,
        Some(false),
    )
    .map_err(|e| e.message)?;
    Ok(json!({
        "source": "cloudhub_dev_toolbox_hash_digest",
        "algorithm": parsed.algorithm,
        "lower": res.lower,
        "upper": res.upper,
        "lower16": res.lower16,
        "upper16": res.upper16
    }))
}
