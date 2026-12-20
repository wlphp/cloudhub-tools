use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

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

async fn run_aliyun_domain_detect(domain: &str) -> Result<DomainDetectAcc, String> {
    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(8),
        tokio_tungstenite::connect_async(ALIYUN_DETECT_WS_URL),
    )
    .await
    .map_err(|_| "连接阿里云域名检测服务超时".to_string())?
    .map_err(|e| format!("连接阿里云域名检测服务失败：{e}"))?;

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

pub async fn domain_check(input: &Value) -> Result<Value, String> {
    let parsed = DomainCheckInput::deserialize(input).map_err(|_| "域名检测参数无效")?;
    let (domain, is_https, parsed_port) = extract_domain_and_https(&parsed.domain);
    if !is_valid_domain_chars(&domain) {
        return Err("请输入有效的域名，例如 www.wlphp.com 或 wlphp.com".into());
    }

    let acc = run_aliyun_domain_detect(&domain).await?;
    let resolved_ips = collect_resolved_ips(&acc);
    let ownership = crate::commands::dev_toolbox::dev_toolbox_lookup_site_ownership(
        domain.clone(),
        Some(resolved_ips),
    )
    .ok();

    let want_tls = parsed.include_tls.unwrap_or(is_https);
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
        "source": "cloudhub_dev_toolbox_aliyun_detect",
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
