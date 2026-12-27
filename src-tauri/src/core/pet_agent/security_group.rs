//! 小小驼安全组与轻量防火墙快捷开放端口工具（桌面端 / 移动端通用）：
//! - `cloudhub_current_public_ip`（只读）：获取本机当前出口公网 IP（x.x.x.x/32）
//! - `cloudhub_list_server_security_groups`（只读）：按名称/实例ID/IP 查找云枢已缓存服务器及其安全组/防火墙信息
//! - `cloudhub_open_security_group_port`（写操作，强制审批）：向目标服务器安全组或轻量防火墙添加入方向放行规则

use crate::commands::app_lock;
#[cfg(desktop)]
use crate::commands::desktop_pet::activity;
#[cfg(mobile)]
use crate::commands::monitoring::activity;
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::IpAddr;
use std::time::Duration;

pub fn definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "cloudhub_current_public_ip",
            "description": "Query the user's current public egress IPv4 address (returns ip and /32 CIDR). Use this BEFORE calling cloudhub_open_security_group_port whenever the user asks to allow their current IP (当前IP / 本机IP / 我的IP).",
            "input_schema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
        json!({
            "name": "cloudhub_list_server_security_groups",
            "description": "Find cached CloudHub ECS/SWAS servers by name, instance ID, IP, account name, or region, and list attached security groups (or light firewall info) plus existing inbound allow rules. When the user mentions a port purpose (e.g. '宝塔', '远程', 'SSH', 'RDP') without specifying a port number, pass it in rule_keyword to infer the port from existing rule remarks.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "keyword": {
                        "type": "string",
                        "description": "Server name, instance ID, public IP, account name, or region keyword. Omit to list recent cached servers."
                    },
                    "rule_keyword": {
                        "type": "string",
                        "description": "Optional remark/description keyword (e.g. '宝塔', '远程', 'SSH') to match existing allow rules and infer the port when the user did not give an exact port number."
                    }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "cloudhub_open_security_group_port",
            "description": "Add an inbound ALLOW rule to a cloud server's security group or light firewall. Always requires explicit user approval via the confirmation card. Always resolve the server/security group via cloudhub_list_server_security_groups (and current IP via cloudhub_current_public_ip if needed) first.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "account_id": {
                        "type": "integer",
                        "description": "CloudHub account_id from cloudhub_list_server_security_groups"
                    },
                    "instance_id": {
                        "type": "string",
                        "description": "Server instance ID (asset_key) from cloudhub_list_server_security_groups"
                    },
                    "server_name": {
                        "type": "string",
                        "description": "Human-readable server name for display in the approval confirmation card"
                    },
                    "region_id": {
                        "type": "string",
                        "description": "Server region_id from cloudhub_list_server_security_groups"
                    },
                    "resource_type": {
                        "type": "string",
                        "enum": ["ecs", "swas"],
                        "description": "Server resource type: ecs (standard ECS/CVM/OCI/etc.) or swas (lightweight server firewall)"
                    },
                    "security_group_id": {
                        "type": "string",
                        "description": "Target security group / firewall group ID (required for ecs; omit or leave empty for swas light firewall)"
                    },
                    "ip_protocol": {
                        "type": "string",
                        "enum": ["TCP", "UDP", "ICMP", "ALL"],
                        "description": "Protocol to allow (default TCP)"
                    },
                    "port_range": {
                        "type": "string",
                        "description": "Single port like '8080' or range like '8000-8010' or '8000/8010' (use 'ALL' for ICMP/ALL)"
                    },
                    "source_cidr_ip": {
                        "type": "string",
                        "description": "Source IP or CIDR (e.g. '1.2.3.4/32', '1.2.3.4', '0.0.0.0/0', or 'current_ip')"
                    },
                    "description": {
                        "type": "string",
                        "description": "Optional rule note/description (default '小小驼快捷放行')"
                    }
                },
                "required": ["account_id", "instance_id", "region_id", "port_range", "source_cidr_ip"],
                "additionalProperties": false
            }
        }),
    ]
}

fn payload_str(payload: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| {
            payload
                .get(*key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_default()
}

fn payload_public_ip(payload: &Value) -> String {
    let direct = payload_str(
        payload,
        &["PublicIp", "public_ip", "PublicIpAddress", "main_ip", "IpAddress"],
    );
    if !direct.is_empty() {
        return direct;
    }
    for path in [
        &["PublicIpAddress", "IpAddress"][..],
        &["PublicIpAddresses"][..],
        &["EipAddress", "IpAddress"][..],
    ] {
        let mut cursor = payload;
        for key in path {
            let Some(next) = cursor.get(*key) else {
                cursor = &Value::Null;
                break;
            };
            cursor = next;
        }
        if let Some(ip) = cursor.as_str().map(str::trim).filter(|v| !v.is_empty()) {
            return ip.to_string();
        }
        if let Some(ip) = cursor
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            return ip.to_string();
        }
    }
    String::new()
}

struct CachedServer {
    account_id: i64,
    account_name: String,
    cloud_type: String,
    resource_type: String,
    instance_id: String,
    instance_name: String,
    region_id: String,
    public_ip: String,
    compartment_id: String,
    firewall_group_id: String,
}

fn load_cached_servers(app: &tauri::AppHandle, keyword: &str) -> Result<Vec<CachedServer>, String> {
    let db = crate::open_db()?;
    app_lock::require_unlocked(app, &db)?;
    let mut stmt = db
        .prepare(
            "SELECT assets.account_id, a.account_name, a.cloud_type, assets.resource_type, \
                    assets.asset_key, COALESCE(assets.region_id, ''), assets.payload_json \
             FROM cloud_assets assets \
             JOIN cloud_accounts a ON a.id = assets.account_id \
             WHERE assets.resource_type IN ('ecs', 'swas') \
             ORDER BY assets.fetched_at DESC, assets.asset_key ASC",
        )
        .map_err(|e| format!("读取本地服务器缓存失败：{e}"))?;

    let kw = keyword.trim().to_ascii_lowercase();
    let rows = stmt
        .query_map([], |row| {
            let payload_json: String = row.get(6)?;
            let payload: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
            let instance_id: String = row.get(4)?;
            let instance_name = {
                let name = payload_str(
                    &payload,
                    &[
                        "InstanceName",
                        "Name",
                        "name",
                        "displayName",
                        "label",
                        "ServerName",
                    ],
                );
                if name.is_empty() {
                    instance_id.clone()
                } else {
                    name
                }
            };
            let region_id: String = {
                let r: String = row.get(5)?;
                if r.trim().is_empty() {
                    payload_str(&payload, &["RegionId", "regionId", "region", "Region"])
                } else {
                    r
                }
            };
            let public_ip = payload_public_ip(&payload);
            let compartment_id = payload_str(&payload, &["compartmentId", "CompartmentId"]);
            let firewall_group_id = payload_str(&payload, &["firewall_group_id", "FirewallGroupId"]);
            Ok(CachedServer {
                account_id: row.get(0)?,
                account_name: row.get(1)?,
                cloud_type: row.get(2)?,
                resource_type: row.get(3)?,
                instance_id,
                instance_name,
                region_id,
                public_ip,
                compartment_id,
                firewall_group_id,
            })
        })
        .map_err(|e| format!("读取本地服务器缓存失败：{e}"))?;

    let mut all = Vec::new();
    for item in rows {
        let server = item.map_err(|e| format!("解析本地服务器缓存失败：{e}"))?;
        if kw.is_empty()
            || server.instance_name.to_ascii_lowercase().contains(&kw)
            || server.instance_id.to_ascii_lowercase().contains(&kw)
            || server.public_ip.to_ascii_lowercase().contains(&kw)
            || server.account_name.to_ascii_lowercase().contains(&kw)
            || server.cloud_type.to_ascii_lowercase().contains(&kw)
            || server.region_id.to_ascii_lowercase().contains(&kw)
        {
            all.push(server);
        }
    }
    Ok(all)
}

async fn resolve_public_ip_fallback() -> Result<(String, String), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("CloudHubTools/1.0")
        .build()
        .map_err(|_| "无法初始化网络请求客户端".to_string())?;

    if let Ok(resp) = client.get("https://api.ipify.org?format=json").send().await {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(raw) = val.get("ip").and_then(Value::as_str).map(str::trim) {
                    if let Ok(ip) = raw.parse::<IpAddr>() {
                        if is_public_ip(ip) {
                            return Ok((ip.to_string(), "ipify".into()));
                        }
                    }
                }
            }
        }
    }

    if let Ok(resp) = client.get("https://icanhazip.com/").send().await {
        if resp.status().is_success() {
            if let Ok(text) = resp.text().await {
                let raw = text.trim();
                if let Ok(ip) = raw.parse::<IpAddr>() {
                    if is_public_ip(ip) {
                        return Ok((ip.to_string(), "icanhazip".into()));
                    }
                }
            }
        }
    }

    Err("无法获取当前公网 IP，请检查网络连接或手动提供 IP 地址。".into())
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            !v4.is_private()
                && !v4.is_loopback()
                && !v4.is_link_local()
                && !v4.is_broadcast()
                && !v4.is_documentation()
                && !v4.is_unspecified()
                && !v4.is_multicast()
        }
        IpAddr::V6(v6) => !v6.is_loopback() && !v6.is_unspecified() && !v6.is_multicast(),
    }
}

pub async fn current_public_ip() -> Result<Value, String> {
    let info = crate::core::speed_test::network_info::query().await;
    if let Some(ip) = info.public_ip {
        let cidr = if ip.contains(':') {
            format!("{ip}/128")
        } else {
            format!("{ip}/32")
        };
        return Ok(json!({
            "ip": ip,
            "cidr": cidr,
            "location": info.location.unwrap_or_default(),
            "source": info.source,
        }));
    }
    let (ip, source) = resolve_public_ip_fallback().await?;
    let cidr = if ip.contains(':') {
        format!("{ip}/128")
    } else {
        format!("{ip}/32")
    };
    Ok(json!({
        "ip": ip,
        "cidr": cidr,
        "location": "",
        "source": source,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListGroupsInput {
    #[serde(default)]
    keyword: String,
    #[serde(default)]
    rule_keyword: String,
}

fn canonical_port_display(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "-1/-1" || trimmed.eq_ignore_ascii_case("all") {
        return "ALL".into();
    }
    let normalized = trimmed.replace(['-', ':'], "/");
    if let Some((a, b)) = normalized.split_once('/') {
        let a = a.trim();
        let b = b.trim();
        if !a.is_empty() && a == b {
            return a.to_string();
        }
        if !a.is_empty() && !b.is_empty() {
            return format!("{a}-{b}");
        }
    }
    trimmed.to_string()
}

/// 从已放行的入方向规则中提取摘要，并按 `rule_keyword`（如“宝塔”“远程”）匹配备注推导目标端口。
fn summarize_existing_rules(raw_rules: Option<&Value>, rule_keyword: &str) -> Value {
    let mut existing_rules = Vec::new();
    let kw = rule_keyword.trim().to_ascii_lowercase();
    let mut candidate_order: Vec<(String, String)> = Vec::new();
    let mut candidate_descriptions: std::collections::HashMap<(String, String), Vec<String>> = std::collections::HashMap::new();

    for rule in raw_rules.and_then(Value::as_array).into_iter().flatten() {
        let policy = rule
            .get("Policy")
            .and_then(Value::as_str)
            .unwrap_or("accept")
            .trim()
            .to_ascii_lowercase();
        if !policy.is_empty() && !matches!(policy.as_str(), "accept" | "allow") {
            continue;
        }
        let proto = rule
            .get("IpProtocol")
            .and_then(Value::as_str)
            .unwrap_or("TCP")
            .trim()
            .to_ascii_uppercase();
        let port = canonical_port_display(
            rule.get("PortRange").and_then(Value::as_str).unwrap_or(""),
        );
        let source = rule
            .get("SourceCidrIp")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let desc = rule
            .get("Description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();

        if existing_rules.len() < 60 {
            existing_rules.push(json!({
                "ipProtocol": proto,
                "portRange": port,
                "sourceCidrIp": source,
                "description": desc,
            }));
        }

        if !kw.is_empty() && desc.to_ascii_lowercase().contains(&kw) {
            let key = (proto.clone(), port.clone());
            if !candidate_descriptions.contains_key(&key) {
                candidate_order.push(key.clone());
            }
            let list = candidate_descriptions.entry(key).or_default();
            if !desc.is_empty() && !list.iter().any(|item| item == &desc) {
                list.push(desc);
            }
        }
    }

    let matched_candidates: Vec<Value> = candidate_order
        .into_iter()
        .map(|key| {
            let descriptions = candidate_descriptions.remove(&key).unwrap_or_default();
            json!({
                "ipProtocol": key.0,
                "portRange": key.1,
                "descriptions": descriptions,
            })
        })
        .collect();

    let (status, inferred) = if kw.is_empty() {
        ("none", Value::Null)
    } else if matched_candidates.len() == 1 {
        let first = &matched_candidates[0];
        let desc = first["descriptions"]
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(Value::as_str)
            .unwrap_or(rule_keyword.trim());
        (
            "unique",
            json!({
                "ipProtocol": first["ipProtocol"],
                "portRange": first["portRange"],
                "description": desc,
            }),
        )
    } else if matched_candidates.len() > 1 {
        ("ambiguous", Value::Null)
    } else {
        ("not_found", Value::Null)
    };

    json!({
        "existingRules": existing_rules,
        "ruleKeyword": rule_keyword.trim(),
        "portInferenceStatus": status,
        "inferredPort": inferred,
        "matchedPortCandidates": matched_candidates,
    })
}

pub async fn list_server_security_groups(
    app: Option<&tauri::AppHandle>,
    input: &Value,
) -> Result<Value, String> {
    let app = app.ok_or("当前环境无法访问云枢本地服务器列表")?;
    let parsed = ListGroupsInput::deserialize(input).map_err(|_| "查询服务器参数无效")?;
    let matches = load_cached_servers(app, &parsed.keyword)?;

    if matches.is_empty() {
        return Ok(json!({
            "matchedCount": 0,
            "servers": [],
            "hint": "未在本地缓存中找到匹配的服务器，请先在云枢中同步云账号服务器列表或核对服务器名称/IP。"
        }));
    }

    if matches.len() > 1 {
        // 如果存在实例 ID 精确匹配，优先锁定该唯一实例
        let kw = parsed.keyword.trim();
        let exact = matches
            .iter()
            .position(|s| s.instance_id.eq_ignore_ascii_case(kw) || s.instance_name.eq_ignore_ascii_case(kw));
        if let Some(idx) = exact {
            return inspect_single_server(&matches[idx], &parsed.rule_keyword).await;
        }
        let servers: Vec<Value> = matches
            .iter()
            .take(12)
            .map(|s| {
                json!({
                    "account_id": s.account_id,
                    "account_name": s.account_name,
                    "cloud_type": s.cloud_type,
                    "resource_type": s.resource_type,
                    "instance_id": s.instance_id,
                    "server_name": s.instance_name,
                    "region_id": s.region_id,
                    "public_ip": s.public_ip,
                })
            })
            .collect();
        return Ok(json!({
            "matchedCount": matches.len(),
            "servers": servers,
            "hint": "匹配到多台服务器，请向用户确认目标服务器名称或用具体 instance_id 再次调用本工具。"
        }));
    }

    inspect_single_server(&matches[0], &parsed.rule_keyword).await
}

async fn inspect_single_server(server: &CachedServer, rule_keyword: &str) -> Result<Value, String> {
    let base = json!({
        "account_id": server.account_id,
        "account_name": server.account_name,
        "cloud_type": server.cloud_type,
        "resource_type": server.resource_type,
        "instance_id": server.instance_id,
        "server_name": server.instance_name,
        "region_id": server.region_id,
        "public_ip": server.public_ip,
    });

    if server.resource_type == "swas" {
        let supported = matches!(server.cloud_type.as_str(), "aliyun" | "tencent" | "jdcloud");
        let raw_rules = if supported {
            match server.cloud_type.as_str() {
                "aliyun" => crate::cloud::aliyun::list_light_firewall_rules(
                    server.account_id,
                    &server.region_id,
                    &server.instance_id,
                )
                .await
                .ok(),
                "tencent" => crate::cloud::tencent::list_light_firewall_rules(
                    server.account_id,
                    &server.region_id,
                    &server.instance_id,
                )
                .await
                .ok(),
                "jdcloud" => crate::cloud::jdcloud::list_firewall_rules(
                    server.account_id,
                    &server.region_id,
                    &server.instance_id,
                )
                .await
                .ok(),
                _ => None,
            }
        } else {
            None
        };
        let rule_summary = summarize_existing_rules(
            raw_rules.as_ref().and_then(|v| v.get("rules")),
            rule_keyword,
        );
        return Ok(json!({
            "matchedCount": 1,
            "server": base,
            "firewallMode": "light_firewall",
            "supported": supported,
            "securityGroups": [],
            "selectedSecurityGroupId": "",
            "existingRules": rule_summary["existingRules"],
            "ruleKeyword": rule_summary["ruleKeyword"],
            "portInferenceStatus": rule_summary["portInferenceStatus"],
            "inferredPort": rule_summary["inferredPort"],
            "matchedPortCandidates": rule_summary["matchedPortCandidates"],
            "hint": if supported {
                "该服务器为轻量服务器，开放端口时无需安全组 ID（resource_type 传 swas 即可直接写入防火墙规则）。"
            } else {
                "当前云厂商的轻量服务器暂不支持通过接口管理防火墙规则。"
            }
        }));
    }

    if server.cloud_type == "vultr" {
        let raw_rules = if server.firewall_group_id.is_empty() {
            None
        } else {
            crate::cloud::vultr::list_vultr_firewall_rules(
                server.account_id,
                server.firewall_group_id.clone(),
            )
            .await
            .ok()
        };
        let rule_summary = summarize_existing_rules(
            raw_rules.as_ref().and_then(|v| v.get("rules")),
            rule_keyword,
        );
        return Ok(json!({
            "matchedCount": 1,
            "server": base,
            "firewallMode": "vultr_firewall",
            "supported": !server.firewall_group_id.is_empty(),
            "securityGroups": if server.firewall_group_id.is_empty() {
                vec![]
            } else {
                vec![json!({
                    "securityGroupId": server.firewall_group_id,
                    "name": "Vultr 防火墙组",
                })]
            },
            "selectedSecurityGroupId": server.firewall_group_id,
            "existingRules": rule_summary["existingRules"],
            "ruleKeyword": rule_summary["ruleKeyword"],
            "portInferenceStatus": rule_summary["portInferenceStatus"],
            "inferredPort": rule_summary["inferredPort"],
            "matchedPortCandidates": rule_summary["matchedPortCandidates"],
            "hint": if server.firewall_group_id.is_empty() {
                "该 Vultr 实例未绑定防火墙组，请先在 Vultr 控制台或云枢中为其绑定防火墙组。"
            } else {
                "已定位 Vultr 实例关联的防火墙组。"
            }
        }));
    }

    let sg_data = match server.cloud_type.as_str() {
        "aliyun" => {
            crate::cloud::aliyun::list_security_groups(
                server.account_id,
                &server.region_id,
                &server.instance_id,
                None,
            )
            .await?
        }
        "tencent" => {
            crate::cloud::tencent::list_security_groups(
                server.account_id,
                &server.region_id,
                &server.instance_id,
                None,
            )
            .await?
        }
        "baidu" => {
            crate::cloud::baidu::list_security_groups(
                server.account_id,
                &server.region_id,
                &server.instance_id,
                None,
            )
            .await?
        }
        "volc" => {
            crate::cloud::volc::servers::list_security_groups(
                server.account_id,
                &server.region_id,
                &server.instance_id,
                None,
            )
            .await?
        }
        "ctyun" => {
            crate::cloud::ctyun::list_security_groups(
                server.account_id,
                &server.region_id,
                &server.instance_id,
                None,
            )
            .await?
        }
        "oracle" => {
            if server.compartment_id.is_empty() {
                return Err("该 Oracle 实例缓存缺少区间 OCID，请先同步 Oracle 云服务器后重试。".into());
            }
            crate::cloud::oracle::list_security_groups(
                server.account_id,
                &server.region_id,
                &server.instance_id,
                &server.compartment_id,
                None,
            )
            .await?
        }
        other => {
            return Err(format!("暂不支持通过小小驼管理 {other} 服务器的安全组。"));
        }
    };

    let groups: Vec<Value> = sg_data
        .get("groups")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|g| {
            json!({
                "securityGroupId": g.get("SecurityGroupId").and_then(Value::as_str).unwrap_or(""),
                "name": g.get("SecurityGroupName").and_then(Value::as_str).unwrap_or(""),
                "description": g.get("Description").and_then(Value::as_str).unwrap_or(""),
            })
        })
        .collect();
    let selected = sg_data
        .get("selectedSecurityGroupId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let rule_summary = summarize_existing_rules(sg_data.get("rules"), rule_keyword);

    Ok(json!({
        "matchedCount": 1,
        "server": base,
        "firewallMode": "security_group",
        "supported": !selected.is_empty(),
        "securityGroups": groups,
        "selectedSecurityGroupId": selected,
        "existingRules": rule_summary["existingRules"],
        "ruleKeyword": rule_summary["ruleKeyword"],
        "portInferenceStatus": rule_summary["portInferenceStatus"],
        "inferredPort": rule_summary["inferredPort"],
        "matchedPortCandidates": rule_summary["matchedPortCandidates"],
    }))
}

fn default_resource_type() -> String {
    "ecs".into()
}

fn default_protocol() -> String {
    "TCP".into()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenPortInput {
    account_id: i64,
    instance_id: String,
    #[serde(default)]
    server_name: String,
    region_id: String,
    #[serde(default = "default_resource_type")]
    resource_type: String,
    #[serde(default)]
    security_group_id: String,
    #[serde(default = "default_protocol")]
    ip_protocol: String,
    port_range: String,
    source_cidr_ip: String,
    #[serde(default)]
    description: String,
}

/// 将用户/模型给出的端口格式（如 "8080"、"8000-8010"、"8000/8010"、"ALL"）归一化为：
/// - 通用斜杠格式（`"8080/8080"` / `"8000/8010"` / `"-1/-1"`）
/// - Vultr 格式（`"8080"` / `"8000:8010"` / `""`）
fn normalize_port_range(protocol: &str, raw: &str) -> Result<(String, String), String> {
    let proto = protocol.trim().to_ascii_lowercase();
    let trimmed = raw.trim();
    if matches!(proto.as_str(), "icmp" | "all") {
        return Ok(("-1/-1".into(), String::new()));
    }
    if trimmed.eq_ignore_ascii_case("all") || trimmed == "-1/-1" || trimmed == "-1" {
        return Ok(("1/65535".into(), "1:65535".into()));
    }
    let normalized = trimmed.replace(['-', ':'], "/");
    let parts: Vec<&str> = normalized.split('/').map(str::trim).collect();
    let (start, end) = match parts.as_slice() {
        [single] => {
            let p = single
                .parse::<u16>()
                .map_err(|_| "端口格式无效，请使用 1-65535 的端口或区间（如 8080 或 8000-8010）")?;
            (p, p)
        }
        [a, b] => {
            let s = a
                .parse::<u16>()
                .map_err(|_| "起始端口无效，必须在 1 到 65535 之间")?;
            let e = b
                .parse::<u16>()
                .map_err(|_| "结束端口无效，必须在 1 到 65535 之间")?;
            (s, e)
        }
        _ => return Err("端口范围格式无效，请使用如 8080 或 8000-8010".into()),
    };
    if start == 0 || end < start {
        return Err("端口范围必须在 1 到 65535 之间，且结束端口不能小于起始端口".into());
    }
    let slash = format!("{start}/{end}");
    let vultr = if start == end {
        start.to_string()
    } else {
        format!("{start}:{end}")
    };
    Ok((slash, vultr))
}

/// 归一化来源 IP / CIDR：裸 IPv4 自动补 `/32`，裸 IPv6 自动补 `/128`，并校验前缀长度合法。
fn normalize_source_cidr(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请指定来源 IP 或 CIDR（如 1.2.3.4/32 或 0.0.0.0/0）".into());
    }
    if let Some((ip_part, prefix_part)) = trimmed.split_once('/') {
        let ip: IpAddr = ip_part
            .trim()
            .parse()
            .map_err(|_| format!("来源 IP 格式无效：{trimmed}"))?;
        let prefix: u8 = prefix_part
            .trim()
            .parse()
            .map_err(|_| format!("CIDR 前缀长度无效：{trimmed}"))?;
        let max = match ip {
            IpAddr::V4(_) => 32,
            IpAddr::V6(_) => 128,
        };
        if prefix > max {
            return Err(format!("CIDR 前缀长度超出范围：{trimmed}"));
        }
        Ok(format!("{ip}/{prefix}"))
    } else {
        let ip: IpAddr = trimmed
            .parse()
            .map_err(|_| format!("来源 IP 格式无效：{trimmed}"))?;
        let suffix = match ip {
            IpAddr::V4(_) => 32,
            IpAddr::V6(_) => 128,
        };
        Ok(format!("{ip}/{suffix}"))
    }
}

pub async fn open_security_group_port(
    app: Option<&tauri::AppHandle>,
    input: &Value,
) -> Result<Value, String> {
    let app = app.ok_or("当前环境无法操作云端安全组")?;
    let parsed = OpenPortInput::deserialize(input).map_err(|_| "开放端口参数无效")?;

    {
        let db = crate::open_db()?;
        app_lock::require_unlocked(app, &db)?;
    }

    let protocol = parsed.ip_protocol.trim().to_ascii_lowercase();
    if !matches!(protocol.as_str(), "tcp" | "udp" | "icmp" | "all") {
        return Err("仅支持 TCP、UDP、ICMP 或 ALL 协议".into());
    }
    let (port_slash, port_vultr) = normalize_port_range(&protocol, &parsed.port_range)?;

    let source_raw = parsed.source_cidr_ip.trim();
    let source_cidr = if matches!(
        source_raw.to_ascii_lowercase().as_str(),
        "current_ip" | "my_ip" | "self" | "当前ip" | "本机ip" | "我的ip"
    ) {
        let ip_info = current_public_ip().await?;
        ip_info
            .get("cidr")
            .and_then(Value::as_str)
            .ok_or("无法获取当前公网 IP")?
            .to_string()
    } else {
        normalize_source_cidr(source_raw)?
    };

    let description = {
        let d = parsed.description.trim();
        if d.is_empty() {
            "小小驼快捷放行".to_string()
        } else {
            d.chars().take(120).collect()
        }
    };
    let cloud_type = crate::account_cloud_type(parsed.account_id)?;
    let region_id = parsed.region_id.trim().to_string();
    let instance_id = parsed.instance_id.trim().to_string();
    let resource_type = parsed.resource_type.trim().to_ascii_lowercase();
    let server_label = if parsed.server_name.trim().is_empty() {
        instance_id.clone()
    } else {
        parsed.server_name.trim().to_string()
    };

    if region_id.is_empty() || instance_id.is_empty() {
        return Err("缺少服务器地域或实例 ID".into());
    }

    let mut security_group_id = parsed.security_group_id.trim().to_string();
    let started = std::time::Instant::now();

    let request_id: String = if resource_type == "swas" {
        match cloud_type.as_str() {
            "aliyun" => {
                let res = crate::cloud::aliyun::create_light_firewall_rule(
                    parsed.account_id,
                    &region_id,
                    &instance_id,
                    &protocol,
                    &port_slash,
                    &source_cidr,
                    &description,
                )
                .await?;
                res.get("RequestId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string()
            }
            "tencent" => {
                let res = crate::cloud::tencent::create_light_firewall_rule(
                    parsed.account_id,
                    &region_id,
                    &instance_id,
                    &protocol,
                    &port_slash,
                    &source_cidr,
                    &description,
                    "accept",
                    None,
                )
                .await?;
                res.get("RequestId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string()
            }
            "jdcloud" => {
                let res = crate::cloud::jdcloud::create_firewall_rule(
                    parsed.account_id,
                    &region_id,
                    &instance_id,
                    &protocol,
                    &port_slash,
                    &source_cidr,
                    &description,
                )
                .await?;
                res.pointer("/result/firewallRule/ruleId")
                    .or_else(|| res.pointer("/result/ruleId"))
                    .or_else(|| res.get("ruleId"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string()
            }
            other => return Err(format!("暂不支持 {other} 轻量服务器防火墙规则创建")),
        }
    } else {
        if security_group_id.is_empty() {
            // 未指定安全组 ID 时自动查询实例默认安全组
            let listed = list_server_security_groups(Some(app), &json!({ "keyword": instance_id })).await?;
            security_group_id = listed
                .get("selectedSecurityGroupId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if security_group_id.is_empty() {
                return Err("未能自动定位该服务器的安全组 ID，请先查询安全组后重试。".into());
            }
        }

        match cloud_type.as_str() {
            "aliyun" => {
                crate::cloud::aliyun::authorize_security_group_rule(
                    parsed.account_id,
                    &region_id,
                    &security_group_id,
                    protocol.clone(),
                    port_slash.clone(),
                    source_cidr.clone(),
                    Some(description.clone()),
                    None,
                    Some("accept".into()),
                )
                .await?
            }
            "tencent" => {
                crate::cloud::tencent::authorize_security_group_rule(
                    parsed.account_id,
                    &region_id,
                    &security_group_id,
                    protocol.clone(),
                    port_slash.clone(),
                    source_cidr.clone(),
                    Some(description.clone()),
                    Some("accept".into()),
                )
                .await?
            }
            "baidu" => {
                crate::cloud::baidu::authorize_security_group_rule(
                    parsed.account_id,
                    &region_id,
                    &security_group_id,
                    protocol.clone(),
                    port_slash.clone(),
                    source_cidr.clone(),
                    Some(description.clone()),
                    None,
                )
                .await?
            }
            "volc" => {
                crate::cloud::volc::servers::mutate_rule(
                    parsed.account_id,
                    &region_id,
                    &instance_id,
                    &security_group_id,
                    &protocol,
                    &port_slash,
                    &source_cidr,
                    "accept",
                    1,
                    Some(description.clone()),
                    false,
                )
                .await?;
                "ok".to_string()
            }
            "ctyun" => {
                crate::cloud::ctyun::authorize_security_group_rule(
                    parsed.account_id,
                    &region_id,
                    &security_group_id,
                    protocol.clone(),
                    port_slash.clone(),
                    source_cidr.clone(),
                    Some(description.clone()),
                    Some("accept".into()),
                    Some(1),
                )
                .await?
            }
            "oracle" => {
                crate::cloud::oracle::authorize_security_group_rule(
                    parsed.account_id,
                    &region_id,
                    &security_group_id,
                    &protocol,
                    &port_slash,
                    &source_cidr,
                    Some(description.clone()),
                )
                .await?
            }
            "vultr" => {
                let res = crate::cloud::vultr::create_vultr_firewall_rule(
                    parsed.account_id,
                    security_group_id.clone(),
                    protocol.clone(),
                    port_vultr,
                    source_cidr.clone(),
                    Some(description.clone()),
                )
                .await?;
                res.pointer("/firewall_rule/id")
                    .and_then(Value::as_i64)
                    .map(|id| id.to_string())
                    .unwrap_or_default()
            }
            other => return Err(format!("暂不支持 {other} 服务器安全组放行")),
        }
    };

    let detail = format!(
        "{server_label} · {} {} ← {source_cidr}",
        protocol.to_ascii_uppercase(),
        port_slash
    );
    activity::record(
        app,
        activity::Kind::Operation,
        started,
        "开放安全组端口",
        "成功",
        Some(&detail),
    );

    Ok(json!({
        "ok": true,
        "cloudType": cloud_type,
        "resourceType": resource_type,
        "serverName": server_label,
        "instanceId": instance_id,
        "regionId": region_id,
        "securityGroupId": security_group_id,
        "ipProtocol": protocol.to_ascii_uppercase(),
        "portRange": port_slash,
        "sourceCidrIp": source_cidr,
        "description": description,
        "requestId": request_id,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_ports_and_cidrs() {
        assert_eq!(normalize_port_range("TCP", "8080").unwrap(), ("8080/8080".into(), "8080".into()));
        assert_eq!(normalize_port_range("tcp", "8000-8010").unwrap(), ("8000/8010".into(), "8000:8010".into()));
        assert_eq!(normalize_port_range("UDP", "53/53").unwrap(), ("53/53".into(), "53".into()));
        assert_eq!(normalize_port_range("ICMP", "ALL").unwrap(), ("-1/-1".into(), "".into()));
        assert!(normalize_port_range("TCP", "0").is_err());
        assert!(normalize_port_range("TCP", "9000-8000").is_err());

        assert_eq!(normalize_source_cidr("1.2.3.4").unwrap(), "1.2.3.4/32");
        assert_eq!(normalize_source_cidr("1.2.3.4/32").unwrap(), "1.2.3.4/32");
        assert_eq!(normalize_source_cidr("0.0.0.0/0").unwrap(), "0.0.0.0/0");
        assert!(normalize_source_cidr("1.2.3.4/33").is_err());
        assert!(normalize_source_cidr("not-an-ip").is_err());
    }

    #[test]
    fn infers_port_from_rule_remarks() {
        let rules = json!([
            {"IpProtocol": "tcp", "PortRange": "18888/18888", "SourceCidrIp": "1.1.1.1/32", "Policy": "accept", "Description": "宝塔面板"},
            {"IpProtocol": "tcp", "PortRange": "18888/18888", "SourceCidrIp": "2.2.2.2/32", "Policy": "accept", "Description": "宝塔面板-办公室"},
            {"IpProtocol": "tcp", "PortRange": "22022/22022", "SourceCidrIp": "1.1.1.1/32", "Policy": "accept", "Description": "远程 SSH"},
            {"IpProtocol": "tcp", "PortRange": "3389/3389", "SourceCidrIp": "1.1.1.1/32", "Policy": "accept", "Description": "远程桌面"},
            {"IpProtocol": "tcp", "PortRange": "9999/9999", "SourceCidrIp": "0.0.0.0/0", "Policy": "drop", "Description": "禁止宝塔测试"}
        ]);

        // 同端口多条旧 IP 规则合并去重 -> unique
        let bt = summarize_existing_rules(Some(&rules), "宝塔");
        assert_eq!(bt["portInferenceStatus"], "unique");
        assert_eq!(bt["inferredPort"]["portRange"], "18888");
        assert_eq!(bt["inferredPort"]["ipProtocol"], "TCP");

        // 多个不同端口都含“远程” -> ambiguous
        let remote = summarize_existing_rules(Some(&rules), "远程");
        assert_eq!(remote["portInferenceStatus"], "ambiguous");
        assert_eq!(remote["matchedPortCandidates"].as_array().unwrap().len(), 2);

        // 无匹配备注 -> not_found
        let missing = summarize_existing_rules(Some(&rules), "MySQL");
        assert_eq!(missing["portInferenceStatus"], "not_found");
    }
}
