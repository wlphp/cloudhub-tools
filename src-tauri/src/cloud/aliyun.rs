use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hmac::{Hmac, Mac};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use md5::Md5;
use serde_json::{json, Value};
use chrono::Utc;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use uuid::Uuid;
use std::path::Path;
use std::collections::BTreeMap;
use tokio_util::io::ReaderStream;
use tokio::io::AsyncWriteExt;
use crate::ResourceResponse;

const RPC_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');

pub(crate) fn encode(value: &str) -> String { utf8_percent_encode(value, RPC_ENCODE_SET).to_string() }

pub(crate) async fn request(endpoint: &str, version: &str, action: &str, params: std::collections::BTreeMap<String, String>, access_key_id: &str, access_key_secret: &str) -> Result<Value, String> {
    let mut query = params;
    query.insert("AccessKeyId".into(), access_key_id.into()); query.insert("Action".into(), action.into()); query.insert("Format".into(), "JSON".into()); query.insert("SignatureMethod".into(), "HMAC-SHA1".into()); query.insert("SignatureNonce".into(), Uuid::new_v4().to_string()); query.insert("SignatureVersion".into(), "1.0".into()); query.insert("Timestamp".into(), Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()); query.insert("Version".into(), version.into());
    let mut encoded = query.iter().map(|(key, value)| (encode(key), encode(value))).collect::<Vec<_>>();
    encoded.sort();
    let canonical = encoded.iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>().join("&");
    let string_to_sign = format!("GET&%2F&{}", encode(&canonical));
    let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(format!("{access_key_secret}&").as_bytes()).map_err(|error| error.to_string())?;
    mac.update(string_to_sign.as_bytes());
    query.insert("Signature".into(), B64.encode(mac.finalize().into_bytes()));
    let mut request_params = query.iter().map(|(key, value)| (encode(key), encode(value))).collect::<Vec<_>>();
    request_params.sort();
    let url = format!("https://{endpoint}/?{}", request_params.iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>().join("&"));
    let client = crate::core::network::http_client_for_access_key_with(access_key_id, |b| b.timeout(std::time::Duration::from_secs(25)))?;
    let response = match client.get(url).send().await {
        Ok(response) => response,
        Err(error) => { let message = format!("阿里云请求失败: {error}"); crate::write_api_log(access_key_id, endpoint, action, &json!(query), None, "失败", Some(&message)); return Err(message); }
    };
    let status = response.status();
    let data: Value = match response.json().await {
        Ok(data) => data,
        Err(error) => { let message = format!("阿里云返回解析失败: {error}"); crate::write_api_log(access_key_id, endpoint, action, &json!(query), None, "失败", Some(&message)); return Err(message); }
    };
    let api_code = data.get("Code").and_then(Value::as_str);
    if !status.is_success() || api_code.is_some_and(|code| code != "200" && code != "Success") {
        let message = error_message(&data);
        crate::write_api_log(access_key_id, endpoint, action, &json!(query), Some(&data), "失败", Some(&message));
        return Err(message);
    }
    crate::write_api_log(access_key_id, endpoint, action, &json!(query), Some(&data), "成功", None);
    Ok(data)
}

/// 把阿里云英文错误码翻译成可操作的中文；未覆盖的错误保持原文。
fn error_message(data: &Value) -> String {
    let code = data.get("Code").and_then(Value::as_str).unwrap_or("");
    let raw = data.get("Message").and_then(Value::as_str).or_else(|| data.get("Code").and_then(Value::as_str)).unwrap_or("阿里云 API 返回错误");
    match code {
        "FirewallRuleAlreadyExist" => "该防火墙规则已存在：阿里云轻量按「协议 + 端口 + 来源」判重，同一组合不能重复添加。改一下端口或来源后重试；若刚提交过，刷新列表就能看到已有规则。".into(),
        "InvalidPort.ValueNotSupported" => "端口格式无效：单端口填 8888，端口范围填 2000/3000，ICMP 不需要端口。".into(),
        "InvalidProtocol.ValueNotSupported" => "协议类型无效：阿里云轻量仅支持 TCP、UDP、ICMP。".into(),
        "FirewallRuleLimitExceed" => "该轻量服务器的防火墙规则数量已达上限，请先删除不再使用的规则。".into(),
        _ => raw.to_string(),
    }
}

fn xml_text(body: &str, tag: &str) -> String { let open = format!("<{tag}>"); let close = format!("</{tag}>"); body.find(&open).and_then(|start| body[start + open.len()..].find(&close).map(|end| body[start + open.len()..start + open.len() + end].to_string())).unwrap_or_default() }
fn xml_blocks(body: &str, tag: &str) -> Vec<String> { let open = format!("<{tag}>"); let close = format!("</{tag}>"); let mut values = Vec::new(); let mut rest = body; while let Some(start) = rest.find(&open) { let chunk = &rest[start + open.len()..]; let Some(end) = chunk.find(&close) else { break }; values.push(chunk[..end].to_string()); rest = &chunk[end + close.len()..]; } values }

async fn oss_buckets(access_key_id: &str, access_key_secret: &str) -> Result<Vec<Value>, String> {
    let host = "oss-cn-hangzhou.aliyuncs.com";
    let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string();
    let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?;
    mac.update(format!("GET\n\n\n{date}\n/").as_bytes());
    let authorization = format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes()));
    let client = crate::core::network::http_client_for_access_key_with(access_key_id, |b| b.timeout(std::time::Duration::from_secs(25)))?;
    let response = client.get(format!("https://{host}/")).header("Date", &date).header("Host", host).header("Authorization", authorization).send().await.map_err(|error| format!("OSS 请求失败: {error}"))?;
    let status = response.status(); let body = response.text().await.map_err(|error| format!("OSS 返回读取失败: {error}"))?;
    if !status.is_success() { let message = format!("OSS 返回错误（{status}）"); crate::write_api_log(access_key_id, host, "ListBuckets", &json!({}), Some(&json!({"body": body})), "失败", Some(&message)); return Err(message); }
    let values = xml_blocks(&body, "Bucket").into_iter().map(|bucket| { let name = xml_text(&bucket, "Name"); let location = xml_text(&bucket, "Location"); json!({"Name": name, "Location": location, "CreationDate": xml_text(&bucket, "CreationDate"), "StorageClass": "Standard", "ExtranetEndpoint": format!("{name}.{location}.aliyuncs.com")}) }).filter(|item| item.get("Name").and_then(Value::as_str).is_some_and(|name| !name.is_empty())).collect::<Vec<_>>();
    crate::write_api_log(access_key_id, host, "ListBuckets", &json!({}), Some(&json!({"count": values.len()})), "成功", None);
    Ok(values)
}

fn security_group_source_param(source: &str) -> Result<(&'static str, String), String> {
    let value = source.trim();
    if value.is_empty() || value.len() > 128 || value.chars().any(char::is_control) { return Err("安全组规则来源无效".into()); }
    if value.starts_with("sg-") && value.len() > 3 && value[3..].bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_') { return Ok(("SourceGroupId", value.to_string())); }
    if value.starts_with("pl-") && value.len() > 3 && value[3..].bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_') { return Ok(("SourcePrefixListId", value.to_string())); }
    let (ip, mask) = value.split_once('/').unwrap_or_else(|| (value, if value.contains(':') { "128" } else { "32" }));
    let address = ip.parse::<std::net::IpAddr>().map_err(|_| "来源地址必须是有效的 CIDR".to_string())?;
    let max_prefix = if address.is_ipv4() { 32 } else { 128 };
    let prefix = mask.parse::<u8>().map_err(|_| "来源地址 CIDR 前缀无效".to_string())?;
    if prefix > max_prefix { return Err("来源地址 CIDR 前缀无效".into()); }
    Ok(("SourceCidrIp", value.to_string()))
}

fn security_group_params(region_id: String, security_group_id: String, ip_protocol: String, port_range: String, source_cidr_ip: String, policy: String, priority: i32, nic_type: Option<String>) -> Result<std::collections::BTreeMap<String, String>, String> {
    let protocol = ip_protocol.trim().to_ascii_lowercase(); let range = port_range.trim().to_string();
    let (source_key, source_value) = security_group_source_param(&source_cidr_ip)?;
    if region_id.is_empty() || security_group_id.trim().is_empty() { return Err("缺少安全组地域或安全组 ID".into()); }
    if !matches!(protocol.as_str(), "tcp" | "udp" | "icmp" | "gre" | "all") { return Err("不支持的安全组协议".into()); }
    let valid = range.split_once('/').and_then(|(start, end)| Some((start.parse::<i32>().ok()?, end.parse::<i32>().ok()?))).is_some_and(|(start, end)| if matches!(protocol.as_str(), "tcp" | "udp") { (start == -1 && end == -1) || (start >= 1 && end >= start && end <= 65535) } else { start == -1 && end == -1 });
    if !valid { return Err("端口范围与协议不匹配，请使用 80/80、8000/9000 或 -1/-1".into()); }
    if !(1..=100).contains(&priority) { return Err("安全组规则优先级必须在 1 到 100 之间".into()); }
    let mut params = crate::string_params(&[("RegionId", region_id), ("SecurityGroupId", security_group_id), ("IpProtocol", protocol), ("PortRange", range), ("Policy", if policy.eq_ignore_ascii_case("drop") { "drop".into() } else { "accept".into() }), ("Priority", priority.to_string())]);
    params.insert(source_key.into(), source_value);
    if let Some(nic_type) = nic_type.map(|value| value.trim().to_ascii_lowercase()).filter(|value| matches!(value.as_str(), "internet" | "intranet")) { params.insert("NicType".into(), nic_type); }
    Ok(params)
}

fn validate_region_id(region_id: &str) -> Result<String, String> {
    let trimmed = region_id.trim();
    if trimmed.is_empty() || trimmed.len() > 64 || !trimmed.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-') {
        return Err("阿里云地域 ID 无效".into());
    }
    Ok(trimmed.to_string())
}

fn validate_security_group_id(sg_id: &str) -> Result<String, String> {
    let trimmed = sg_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || !trimmed.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return Err("阿里云安全组 ID 无效".into());
    }
    Ok(trimmed.to_string())
}

fn normalize_security_group_rule(rule: &Value) -> Value {
    json!({
        "Direction": rule.get("Direction").cloned().unwrap_or(json!("")),
        "IpProtocol": rule.get("IpProtocol").cloned().unwrap_or(json!("")),
        "PortRange": rule.get("PortRange").cloned().unwrap_or(json!("")),
        "SourceCidrIp": rule.get("SourceCidrIp").cloned().unwrap_or(json!("")),
        "SourceGroupId": rule.get("SourceGroupId").cloned().unwrap_or(json!("")),
        "SourcePrefixListId": rule.get("SourcePrefixListId").cloned().unwrap_or(json!("")),
        "Policy": rule.get("Policy").cloned().unwrap_or(json!("accept")),
        "Priority": rule.get("Priority").cloned().unwrap_or(json!(1)),
        "Description": rule.get("Description").cloned().unwrap_or(json!("")),
        "NicType": rule.get("NicType").cloned().unwrap_or(json!("")),
        "SecurityGroupRuleId": rule.get("SecurityGroupRuleId").cloned().unwrap_or(Value::Null),
    })
}

fn normalize_security_group(group: &Value, region_id: &str) -> Option<Value> {
    let gid = group.get("SecurityGroupId").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
    let name = group.get("SecurityGroupName").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(gid);
    let vpc_id = group.get("VpcId").and_then(Value::as_str).unwrap_or("");
    let project_id = group.get("ResourceGroupId").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("default");
    Some(json!({
        "SecurityGroupId": gid,
        "SecurityGroupName": name,
        "Description": group.get("Description").and_then(Value::as_str).unwrap_or(""),
        "VpcId": vpc_id,
        "RegionId": region_id,
        "CreateTime": group.get("CreationTime").and_then(Value::as_str).unwrap_or(""),
        "ProjectId": project_id,
        "InstanceCount": Value::Null,
        "NicType": if vpc_id.is_empty() { "internet" } else { "intranet" },
    }))
}

async fn fetch_security_group_attribute(endpoint: &str, region_id: &str, sg_id: &str, ak: &str, sk: &str) -> Result<(Value, Vec<Value>), String> {
    let detail = request(endpoint, "2014-05-26", "DescribeSecurityGroupAttribute", crate::string_params(&[("RegionId", region_id.to_string()), ("SecurityGroupId", sg_id.to_string())]), ak, sk).await?;
    let rules = crate::array_at(&detail, &["Permissions", "Permission"])
        .into_iter()
        .filter(|rule| rule.get("Direction").and_then(Value::as_str).is_some_and(|direction| direction.eq_ignore_ascii_case("ingress")))
        .map(normalize_security_group_rule)
        .collect::<Vec<_>>();
    Ok((detail, rules))
}

async fn fetch_region_security_groups(region_id: &str, ak: &str, sk: &str) -> Result<Vec<Value>, String> {
    let endpoint = format!("ecs.{region_id}.aliyuncs.com");
    let mut items = Vec::new();
    let mut page = 1usize;
    loop {
        let data = request(
            &endpoint,
            "2014-05-26",
            "DescribeSecurityGroups",
            crate::string_params(&[
                ("RegionId", region_id.to_string()),
                ("PageSize", "100".into()),
                ("PageNumber", page.to_string()),
            ]),
            ak,
            sk,
        ).await?;
        let batch = crate::array_at(&data, &["SecurityGroups", "SecurityGroup"]);
        let count = batch.len();
        for group in batch {
            if let Some(normalized) = normalize_security_group(group, region_id) {
                items.push(normalized);
            }
        }
        let total = data.get("TotalCount").and_then(Value::as_u64);
        if count < 100 || total.is_some_and(|t| items.len() as u64 >= t) {
            break;
        }
        page += 1;
    }
    Ok(items)
}

pub(crate) async fn list_security_groups(id: i64, region_id: &str, instance_id: &str, security_group_id: Option<String>) -> Result<Value, String> {
    ensure_account(id)?;
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let trimmed_region = region_id.trim();
    let trimmed_instance = instance_id.trim();
    let requested_sg = security_group_id.as_deref().map(str::trim).filter(|s| !s.is_empty());

    // 账号级安全组管理模式：instance_id 为空
    if trimmed_instance.is_empty() {
        if let Some(sg_id) = requested_sg {
            let reg = validate_region_id(trimmed_region)?;
            let sg_id = validate_security_group_id(sg_id)?;
            let endpoint = format!("ecs.{reg}.aliyuncs.com");
            let (detail, rules) = fetch_security_group_attribute(&endpoint, &reg, &sg_id, &access_key_id, &access_key_secret).await?;
            let sg_name = detail.get("SecurityGroupName").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&sg_id);
            let vpc_id = detail.get("VpcId").and_then(Value::as_str).unwrap_or("");
            let groups = vec![json!({
                "SecurityGroupId": sg_id,
                "SecurityGroupName": sg_name,
                "Description": detail.get("Description").and_then(Value::as_str).unwrap_or(""),
                "VpcId": vpc_id,
                "RegionId": reg,
                "NicType": if vpc_id.is_empty() { "internet" } else { "intranet" },
            })];
            return Ok(json!({"groups": groups, "selectedSecurityGroupId": sg_id, "rules": rules}));
        }

        let mut target_regions: Vec<String> = Vec::new();
        let mut region_names: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
        if !trimmed_region.is_empty() {
            for (reg, _) in server_regions(Some(trimmed_region))? {
                if !target_regions.iter().any(|x| x == &reg) {
                    target_regions.push(reg);
                }
            }
        } else {
            if let Ok(default_region) = crate::account_region_id(id) {
                if let Ok(configured) = server_regions(Some(default_region.as_str())) {
                    for (reg, _) in configured {
                        if !target_regions.iter().any(|x| x == &reg) {
                            target_regions.push(reg);
                        }
                    }
                }
            }
            match request("ecs.aliyuncs.com", "2014-05-26", "DescribeRegions", std::collections::BTreeMap::new(), &access_key_id, &access_key_secret).await {
                Ok(data) => {
                    for item in crate::array_at(&data, &["Regions", "Region"]) {
                        if let Some(reg) = item.get("RegionId").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                            if let Some(local_name) = item.get("LocalName").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                                region_names.entry(reg.to_string()).or_insert_with(|| local_name.to_string());
                            }
                            if validate_region_id(reg).is_ok() && !target_regions.iter().any(|x| x == reg) {
                                target_regions.push(reg.to_string());
                            }
                        }
                    }
                }
                Err(error) => {
                    if target_regions.is_empty() {
                        return Err(error);
                    }
                }
            }
        }

        let mut all_groups: Vec<Value> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        let mut any_ok = false;
        let mut join_set = tokio::task::JoinSet::new();
        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
        for reg in target_regions.clone() {
            let permit = sem.clone().acquire_owned().await.map_err(|_| "并发调度失败".to_string())?;
            let ak_c = access_key_id.clone();
            let sk_c = access_key_secret.clone();
            join_set.spawn(async move {
                let _permit = permit;
                let res = fetch_region_security_groups(&reg, &ak_c, &sk_c).await;
                (reg, res)
            });
        }
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(60);
        loop {
            if join_set.is_empty() { break; }
            match tokio::time::timeout_at(deadline, join_set.join_next()).await {
                Ok(Some(Ok((reg, Ok(groups))))) => {
                    any_ok = true;
                    let region_name = region_names.get(&reg).cloned().unwrap_or_default();
                    for mut group in groups {
                        if !region_name.is_empty() {
                            if let Some(obj) = group.as_object_mut() {
                                obj.insert("RegionName".into(), json!(region_name));
                                obj.insert("_region_name".into(), json!(region_name));
                            }
                        }
                        all_groups.push(group);
                    }
                }
                Ok(Some(Ok((reg, Err(error))))) => {
                    errors.push(format!("{reg}: {error}"));
                }
                Ok(Some(Err(_))) => errors.push("安全组查询任务失败".into()),
                Ok(None) => break,
                Err(_) => {
                    join_set.abort_all();
                    errors.push("部分地域安全组查询超时".into());
                    break;
                }
            }
        }
        if all_groups.is_empty() && !any_ok && !errors.is_empty() {
            return Err(errors[0].clone());
        }
        return Ok(json!({"groups": all_groups, "selectedSecurityGroupId": "", "rules": [], "regions": target_regions}));
    }

    let reg = validate_region_id(trimmed_region)?;
    let endpoint = format!("ecs.{reg}.aliyuncs.com");
    let instance = request(&endpoint, "2014-05-26", "DescribeInstanceAttribute", crate::string_params(&[("RegionId", reg.clone()), ("InstanceId", trimmed_instance.to_string())]), &access_key_id, &access_key_secret).await?;
    let attached = crate::array_at(&instance, &["SecurityGroupIds", "SecurityGroupId"]).into_iter().filter_map(Value::as_str).map(String::from).collect::<Vec<_>>();
    let response = request(&endpoint, "2014-05-26", "DescribeSecurityGroups", crate::string_params(&[("RegionId", reg.clone()), ("PageSize", "100".into())]), &access_key_id, &access_key_secret).await?;
    let groups = crate::array_at(&response, &["SecurityGroups", "SecurityGroup"])
        .into_iter()
        .filter_map(|group| normalize_security_group(group, &reg))
        .filter(|group| attached.is_empty() || group.get("SecurityGroupId").and_then(Value::as_str).is_some_and(|value| attached.iter().any(|id| id == value)))
        .collect::<Vec<_>>();
    let selected = security_group_id.filter(|value| groups.iter().any(|group| group.get("SecurityGroupId").and_then(Value::as_str) == Some(value.as_str()))).or_else(|| groups.first().and_then(|group| group.get("SecurityGroupId")).and_then(Value::as_str).map(String::from)).unwrap_or_default();
    let rules = if selected.is_empty() {
        Vec::new()
    } else {
        fetch_security_group_attribute(&endpoint, &reg, &selected, &access_key_id, &access_key_secret).await?.1
    };
    Ok(json!({"groups":groups,"selectedSecurityGroupId":selected,"rules":rules}))
}

pub(crate) async fn authorize_security_group_rule(id: i64, region_id: &str, security_group_id: &str, ip_protocol: String, port_range: String, source_cidr_ip: String, description: Option<String>, nic_type: Option<String>, policy: Option<String>) -> Result<String, String> {
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let mut params = security_group_params(region_id.to_string(), security_group_id.to_string(), ip_protocol, port_range, source_cidr_ip, policy.unwrap_or_else(|| "accept".into()), 1, nic_type)?;
    if let Some(description) = description.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) { params.insert("Description".into(), description); }
    let result = request(&format!("ecs.{region_id}.aliyuncs.com"), "2014-05-26", "AuthorizeSecurityGroup", params, &access_key_id, &access_key_secret).await?; Ok(result.get("RequestId").and_then(Value::as_str).unwrap_or_default().to_string())
}

pub(crate) async fn revoke_security_group_rule(id: i64, region_id: &str, security_group_id: &str, ip_protocol: String, port_range: String, source_cidr_ip: String, policy: String, priority: i32, nic_type: Option<String>) -> Result<String, String> {
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let params = security_group_params(region_id.to_string(), security_group_id.to_string(), ip_protocol, port_range, source_cidr_ip, policy, priority, nic_type)?;
    let result = request(&format!("ecs.{region_id}.aliyuncs.com"), "2014-05-26", "RevokeSecurityGroup", params, &access_key_id, &access_key_secret).await?; Ok(result.get("RequestId").and_then(Value::as_str).unwrap_or_default().to_string())
}

pub(crate) async fn modify_security_group_rule(id: i64, region_id: &str, security_group_id: &str, rule_id: &str, original: Value, updated: Value) -> Result<String, String> {
    if region_id.trim().is_empty() || security_group_id.trim().is_empty() || rule_id.trim().is_empty() { return Err("缺少安全组地域、安全组 ID 或规则 ID".into()); }
    let protocol = updated.get("protocol").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    let ports = updated.get("ports").and_then(Value::as_str).unwrap_or("");
    let source = updated.get("source").and_then(Value::as_str).unwrap_or("");
    let (source_key, _) = security_group_source_param(source)?;
    if let Some(original_source) = original.get("source").and_then(Value::as_str) {
        let (original_key, _) = security_group_source_param(original_source)?;
        if original_key != source_key { return Err("当前阿里云接口不支持修改来源类型".into()); }
    }
    let policy = updated.get("policy").and_then(Value::as_str).unwrap_or("accept");
    let priority = updated.get("priority").and_then(Value::as_i64).unwrap_or(1) as i32;
    let description = updated.get("description").and_then(Value::as_str).unwrap_or("");
    let mut params = security_group_params(region_id.to_string(), security_group_id.to_string(), protocol, ports.to_string(), source.to_string(), policy.to_string(), priority, None)?;
    params.insert("SecurityGroupRuleId".into(), rule_id.to_string());
    params.insert("Direction".into(), "ingress".into());
    params.insert("Description".into(), description.to_string());
    let (ak, sk) = crate::account_credentials(id)?;
    let result = request(&format!("ecs.{region_id}.aliyuncs.com"), "2014-05-26", "ModifySecurityGroupRule", params, &ak, &sk).await?;
    Ok(result.get("RequestId").and_then(Value::as_str).unwrap_or_default().to_string())
}

fn ensure_account(id: i64) -> Result<(), String> { if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } Ok(()) }

pub(crate) async fn instance_status(id: i64, region_id: String, instance_id: String) -> Result<String, String> {
    ensure_account(id)?; if region_id.trim().is_empty() || instance_id.trim().is_empty() { return Err("缺少服务器地域或实例 ID".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let data = request(&format!("ecs.{region_id}.aliyuncs.com"), "2014-05-26", "DescribeInstanceStatus", crate::string_params(&[("RegionId", region_id), ("InstanceId.1", instance_id)]), &access_key_id, &access_key_secret).await?;
    Ok(crate::array_at(&data, &["InstanceStatuses", "InstanceStatus"]).first().and_then(|item| item.get("Status")).and_then(Value::as_str).unwrap_or("Unknown").to_string())
}

pub(crate) async fn instance_action(id: i64, region_id: String, instance_id: String, action: &str, force_stop: bool) -> Result<Value, String> {
    ensure_account(id)?; if region_id.trim().is_empty() || instance_id.trim().is_empty() { return Err("缺少服务器地域或实例 ID".into()); }
    let action_name = match action { "reboot" => "RebootInstance", "start" => "StartInstance", "stop" => "StopInstance", _ => return Err("不支持的阿里云服务器操作".into()) };
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let mut params = crate::string_params(&[("RegionId", region_id.clone()), ("InstanceId", instance_id)]); if action == "reboot" { params.insert("ForceStop".into(), force_stop.to_string()); }
    request(&format!("ecs.{region_id}.aliyuncs.com"), "2014-05-26", action_name, params, &access_key_id, &access_key_secret).await
}

pub(crate) async fn rename_instance(id: i64, region_id: &str, instance_id: &str, instance_name: &str) -> Result<String, String> {
    ensure_account(id)?; if region_id.trim().is_empty() || instance_id.trim().is_empty() { return Err("缺少服务器地域或实例 ID".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let data = request(&format!("ecs.{region_id}.aliyuncs.com"), "2014-05-26", "ModifyInstanceAttribute", crate::string_params(&[("RegionId", region_id.to_string()), ("InstanceId", instance_id.to_string()), ("InstanceName", instance_name.to_string())]), &access_key_id, &access_key_secret).await?;
    Ok(data.get("RequestId").and_then(Value::as_str).unwrap_or_default().to_string())
}

pub(crate) async fn swas_instance_action(id: i64, region_id: &str, instance_id: &str, action: &str, force_stop: bool) -> Result<Value, String> {
    ensure_account(id)?;
    let action_name = match action { "start" => "StartInstance", "reboot" => "RebootInstance", "stop" => "StopInstance", _ => return Err("不支持的轻量服务器操作".into()) };
    let force_reboot = action == "reboot" && force_stop;
    let params = if force_reboot { crate::string_params(&[("RegionId", region_id.to_string()), ("InstanceIds", json!([instance_id]).to_string()), ("ForceReboot", "true".into())]) } else { crate::string_params(&[("RegionId", region_id.to_string()), ("InstanceId", instance_id.to_string())]) };
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    request(&format!("swas.{region_id}.aliyuncs.com"), "2020-06-01", if force_reboot { "RebootInstances" } else { action_name }, params, &access_key_id, &access_key_secret).await
}

pub(crate) async fn instance_disks(id: i64, region_id: &str, instance_id: &str) -> Result<Vec<Value>, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let result = request(&format!("ecs.{region_id}.aliyuncs.com"), "2014-05-26", "DescribeDisks", crate::string_params(&[("RegionId", region_id.to_string()), ("InstanceId", instance_id.to_string())]), &access_key_id, &access_key_secret).await?;
    Ok(crate::array_at(&result, &["Disks", "Disk"]).into_iter().cloned().collect())
}

pub(crate) async fn list_rds_databases(id: i64, region_id: &str, instance_id: &str) -> Result<Vec<Value>, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let result = request("rds.aliyuncs.com", "2014-08-15", "DescribeDatabases", crate::string_params(&[("RegionId", region_id.to_string()), ("DBInstanceId", instance_id.to_string())]), &access_key_id, &access_key_secret).await?;
    Ok(crate::array_at(&result, &["Databases", "Database"]).into_iter().cloned().collect())
}

pub(crate) async fn rds_storage_usage(id: i64, region_id: &str, instance_id: &str) -> Result<Value, String> {
    if region_id.trim().is_empty() || instance_id.trim().is_empty() {
        return Err("RDS 区域和实例 ID 不能为空".into());
    }
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let result = request("rds.aliyuncs.com", "2014-08-15", "DescribeDBInstanceAttribute", crate::string_params(&[("RegionId", region_id.to_string()), ("DBInstanceId", instance_id.to_string())]), &access_key_id, &access_key_secret).await?;
    let attribute = crate::array_at(&result, &["Items", "DBInstanceAttribute"]).into_iter().next()
        .or_else(|| result.get("DBInstanceAttribute").and_then(Value::as_object).map(|_| &result["DBInstanceAttribute"]))
        .ok_or_else(|| "阿里云未返回 RDS 实例空间信息".to_string())?;
    let total_gb = attribute.get("DBInstanceStorage").and_then(Value::as_f64)
        .or_else(|| attribute.get("DBInstanceStorage").and_then(Value::as_str).and_then(|value| value.parse::<f64>().ok()))
        .ok_or_else(|| "阿里云未返回 RDS 总空间".to_string())?;
    let used_bytes = attribute.get("DBInstanceDiskUsed").and_then(Value::as_f64)
        .or_else(|| attribute.get("DBInstanceDiskUsed").and_then(Value::as_str).and_then(|value| value.parse::<f64>().ok()))
        .ok_or_else(|| "阿里云未返回 RDS 已用空间".to_string())?;
    if !total_gb.is_finite() || total_gb < 0.0 || !used_bytes.is_finite() || used_bytes < 0.0 {
        return Err("阿里云返回了无效的 RDS 空间数据".into());
    }
    let total_bytes = total_gb * 1024_f64.powi(3);
    Ok(json!({"totalGb": total_gb, "usedBytes": used_bytes, "remainingBytes": (total_bytes - used_bytes).max(0.0)}))
}

pub(crate) async fn rds_connection_addresses(id: i64, region_id: &str, instance_id: &str) -> Result<Vec<Value>, String> {
    if region_id.trim().is_empty() || instance_id.trim().is_empty() {
        return Err("RDS 区域和实例 ID 不能为空".into());
    }
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let result = request("rds.aliyuncs.com", "2014-08-15", "DescribeDBInstanceNetInfo", crate::string_params(&[("DBInstanceId", instance_id.to_string())]), &access_key_id, &access_key_secret).await?;
    let items = crate::array_at(&result, &["DBInstanceNetInfos", "DBInstanceNetInfo"]);
    let items = if items.is_empty() { crate::array_at(&result, &["dBInstanceNetInfos", "dBInstanceNetInfo"]) } else { items };
    let items = if items.is_empty() { crate::array_at(&result, &["DBInstanceNetInfos"]) } else { items };
    let items = if items.is_empty() { crate::array_at(&result, &["dBInstanceNetInfos"]) } else { items };
    Ok(items.into_iter().filter_map(|item| {
        let address = item.get("ConnectionString").or_else(|| item.get("connectionString"))
            .and_then(Value::as_str).filter(|value| !value.is_empty())?;
        Some(json!({
            "connectionString": address,
            "port": item.get("Port").or_else(|| item.get("port")),
            "ipType": item.get("IPType").or_else(|| item.get("iPType")),
            "connectionStringType": item.get("ConnectionStringType").or_else(|| item.get("connectionStringType"))
        }))
    }).collect())
}

pub(crate) async fn list_rds_accounts(id: i64, region_id: &str, instance_id: &str) -> Result<Vec<Value>, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let result = request("rds.aliyuncs.com", "2014-08-15", "DescribeAccounts", crate::string_params(&[("RegionId", region_id.to_string()), ("DBInstanceId", instance_id.to_string())]), &access_key_id, &access_key_secret).await?;
    Ok(crate::array_at(&result, &["Accounts", "DBInstanceAccount"]).into_iter().cloned().collect())
}

pub(crate) async fn list_redis_accounts(id: i64, instance_id: &str, region_id: &str) -> Result<Vec<Value>, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let result = request("r-kvstore.aliyuncs.com", "2015-01-01", "DescribeAccounts", crate::string_params(&[("InstanceId", instance_id.to_string()), ("RegionId", region_id.to_string())]), &access_key_id, &access_key_secret).await?;
    Ok(crate::array_at(&result, &["Accounts", "Account"]).into_iter().cloned().collect())
}

pub(crate) async fn list_objects(id: i64, bucket: &str, location: &str, prefix: &str, marker: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let location = if location.is_empty() { "oss-cn-hangzhou" } else { location }; let host = format!("{bucket}.{location}.aliyuncs.com"); let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string(); let resource = format!("/{bucket}/"); let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(format!("GET\n\n\n{date}\n{resource}").as_bytes()); let mut query = "delimiter=%2F&max-keys=1000".to_string(); if !prefix.is_empty() { query.push_str(&format!("&prefix={}", crate::rpc_encode(prefix))); } if !marker.is_empty() { query.push_str(&format!("&marker={}", crate::rpc_encode(marker))); }
    let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(25)))?;
    let response = client.get(format!("https://{host}/?{query}")).header("Date", date).header("Host", &host).header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes()))).send().await.map_err(|error| format!("OSS 请求失败: {error}"))?; let status = response.status(); let body = response.text().await.map_err(|error| error.to_string())?; if !status.is_success() { let code = xml_text(&body, "Code"); return Err(format!("OSS 返回错误（{status}）：{}", if code.is_empty() { "请求被拒绝" } else { &code })); }
    let objects = xml_blocks(&body, "Contents").into_iter().map(|object| json!({"Key": xml_text(&object, "Key"), "Size": xml_text(&object, "Size"), "LastModified": xml_text(&object, "LastModified"), "ETag": xml_text(&object, "ETag")})).filter(|object| object.get("Key").and_then(Value::as_str).is_some_and(|key| !key.is_empty() && key != prefix)).collect::<Vec<_>>(); Ok(json!({"objects": objects, "prefixes": xml_blocks(&body, "CommonPrefixes").into_iter().map(|entry| xml_text(&entry, "Prefix")).filter(|value| !value.is_empty()).collect::<Vec<_>>(), "isTruncated": xml_text(&body, "IsTruncated").eq_ignore_ascii_case("true"), "nextMarker": xml_text(&body, "NextMarker")}))
}

pub(crate) async fn get_acl(id: i64, bucket: &str, location: &str) -> Result<String, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let location = if location.is_empty() { "oss-cn-hangzhou" } else { location }; let host = format!("{bucket}.{location}.aliyuncs.com"); let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string(); let resource = format!("/{bucket}/?acl"); let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(format!("GET\n\n\n{date}\n{resource}").as_bytes()); let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(25)))?; let response = client.get(format!("https://{host}/?acl")).header("Date", date).header("Host", &host).header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes()))).send().await.map_err(|error| format!("OSS 请求失败: {error}"))?; let status = response.status(); let body = response.text().await.map_err(|error| error.to_string())?; if !status.is_success() { return Err(format!("OSS 返回错误（{status}）：{}", xml_text(&body, "Code"))); } Ok(xml_text(&body, "Permission"))
}

pub(crate) async fn set_public_read(id: i64, bucket: &str, location: &str) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let location = if location.is_empty() { "oss-cn-hangzhou" } else { location }; let host = format!("{bucket}.{location}.aliyuncs.com"); let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string(); let resource = format!("/{bucket}/?acl"); let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(format!("PUT\n\n\n{date}\nx-oss-acl:public-read\n{resource}").as_bytes()); let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(25)))?; let response = client.put(format!("https://{host}/?acl")).header("Date", date).header("Host", &host).header("x-oss-acl", "public-read").header("Content-Length", "0").header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes()))).send().await.map_err(|error| format!("OSS 请求失败: {error}"))?; if !response.status().is_success() { return Err(format!("OSS 返回错误（{}）", response.status())); } Ok(())
}

pub(crate) async fn set_cors(id: i64, bucket: &str, location: &str, origins: &str) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let location = if location.is_empty() { "oss-cn-hangzhou" } else { location }; let host = format!("{bucket}.{location}.aliyuncs.com"); let safe_origin = origins.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;"); let body = format!(r#"<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration><CORSRule><AllowedOrigin>{safe_origin}</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>POST</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>DELETE</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><ExposeHeader>x-oss-request-id</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>"#); let md5 = B64.encode(Md5::digest(body.as_bytes())); let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string(); let resource = format!("/{bucket}/?cors"); let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(format!("PUT\n{md5}\napplication/xml\n{date}\n{resource}").as_bytes()); let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(25)))?; let response = client.put(format!("https://{host}/?cors")).header("Date", date).header("Host", &host).header("Content-Type", "application/xml").header("Content-MD5", &md5).header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes()))).body(body).send().await.map_err(|error| format!("OSS 请求失败: {error}"))?; if !response.status().is_success() { return Err(format!("OSS 返回错误（{}）", response.status())); } Ok(())
}

fn dns_params(record_type: &str, ttl: Option<i64>, line: Option<String>) -> std::collections::BTreeMap<String, String> {
    let mut params = crate::string_params(&[("Type", record_type.to_string()), ("TTL", ttl.unwrap_or(600).to_string()), ("Line", line.unwrap_or_else(|| "default".into()))]);
    if record_type == "MX" { params.insert("Priority".into(), "10".into()); } params
}

pub(crate) async fn add_dns_record(id: i64, domain: &str, record_type: &str, rr: &str, value: &str, ttl: Option<i64>, priority: Option<i64>, line: Option<String>) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let mut params = dns_params(record_type, ttl, line); params.insert("DomainName".into(), domain.into()); params.insert("RR".into(), rr.into()); params.insert("Value".into(), value.into()); if record_type == "MX" { params.insert("Priority".into(), priority.unwrap_or(10).to_string()); } request("alidns.aliyuncs.com", "2015-01-09", "AddDomainRecord", params, &access_key_id, &access_key_secret).await
}

pub(crate) async fn update_dns_record(id: i64, record_id: &str, record_type: &str, rr: &str, value: &str, ttl: Option<i64>, priority: Option<i64>, line: Option<String>) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let mut params = dns_params(record_type, ttl, line); params.insert("RecordId".into(), record_id.into()); params.insert("RR".into(), rr.into()); params.insert("Value".into(), value.into()); if record_type == "MX" { params.insert("Priority".into(), priority.unwrap_or(10).to_string()); } request("alidns.aliyuncs.com", "2015-01-09", "UpdateDomainRecord", params, &access_key_id, &access_key_secret).await
}

pub(crate) async fn delete_dns_record(id: i64, record_id: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; request("alidns.aliyuncs.com", "2015-01-09", "DeleteDomainRecord", crate::string_params(&[("RecordId", record_id.to_string())]), &access_key_id, &access_key_secret).await
}

pub(crate) async fn toggle_dns_record(id: i64, record_id: &str, status: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; request("alidns.aliyuncs.com", "2015-01-09", "SetDomainRecordStatus", crate::string_params(&[("RecordId", record_id.to_string()), ("Status", status.to_string())]), &access_key_id, &access_key_secret).await
}

pub(crate) async fn list_dns_records(id: i64, domain: &str, record_type: Option<String>, keyword: Option<String>) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let mut params = crate::string_params(&[("DomainName", domain.to_string()), ("PageNumber", "1".into()), ("PageSize", "500".into())]); if let Some(value) = record_type.filter(|value| !value.is_empty()) { params.insert("TypeKeyWord".into(), value); } if let Some(value) = keyword.filter(|value| !value.is_empty()) { params.insert("RRKeyWord".into(), value); } let result = request("alidns.aliyuncs.com", "2015-01-09", "DescribeDomainRecords", params, &access_key_id, &access_key_secret).await?; Ok(json!({"items": crate::array_at(&result, &["DomainRecords", "Record"]).into_iter().cloned().collect::<Vec<_>>(), "total": result.get("TotalCount").cloned().unwrap_or(json!(0))}))
}

pub(crate) async fn list_domain_logs(id: i64, domain: &str, start_date: Option<String>, end_date: Option<String>, keyword: Option<String>) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let mut params = crate::string_params(&[("DomainName", domain.to_string()), ("PageNumber", "1".into()), ("PageSize", "100".into())]); if let Some(value) = start_date.filter(|value| !value.is_empty()) { params.insert("StartDate".into(), value); } if let Some(value) = end_date.filter(|value| !value.is_empty()) { params.insert("EndDate".into(), value); } if let Some(value) = keyword.filter(|value| !value.is_empty()) { params.insert("KeyWord".into(), value); } let result = request("alidns.aliyuncs.com", "2015-01-09", "DescribeRecordLogs", params, &access_key_id, &access_key_secret).await?; Ok(json!({"items": crate::array_at(&result, &["RecordLogs", "RecordLog"]).into_iter().cloned().collect::<Vec<_>>(), "total": result.get("TotalCount").cloned().unwrap_or(json!(0))}))
}

fn display(value: Option<&Value>) -> String { match value { Some(Value::String(value)) => value.clone(), Some(Value::Null) | None => "-".into(), Some(value) => value.to_string() } }

pub(crate) async fn query_whois(id: i64, domain: &str) -> Result<String, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let result = request("domain.aliyuncs.com", "2018-01-29", "QueryDomainByDomainName", crate::string_params(&[("DomainName", domain.to_string())]), &access_key_id, &access_key_secret).await?; let get = |key: &str| display(result.get(key)); let registrant_org = result.get("ZhRegistrantOrganization").or_else(|| result.get("RegistrantOrganization")); let registrant_name = result.get("ZhRegistrantName").or_else(|| result.get("RegistrantName")); Ok(format!("域名信息查询结果\n=====================================\n\n域名: {}\n域名持有者: {}\n持有者类型: {}\n联系人: {}\n联系邮箱: {}\n\n注册时间: {}\n到期时间: {}\n注册商: 阿里云\n\n实名认证: {}\n域名状态: {}\nDNS服务器: {}", get("DomainName"), display(registrant_org), get("RegistrantType"), display(registrant_name), get("Email"), get("RegistrationDate"), get("ExpirationDate"), get("RealNameStatus"), get("DomainStatus"), display(result.get("DnsList"))))
}

pub(crate) async fn finance_snapshot(id: i64) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let billing_cycle = Utc::now().format("%Y-%m").to_string();
    let (identity, balance, bill) = tokio::join!(
        request("sts.aliyuncs.com", "2015-04-01", "GetCallerIdentity", BTreeMap::new(), &access_key_id, &access_key_secret),
        request("business.aliyuncs.com", "2017-12-14", "QueryAccountBalance", BTreeMap::new(), &access_key_id, &access_key_secret),
        request("business.aliyuncs.com", "2017-12-14", "QueryBill", crate::string_params(&[("BillingCycle", billing_cycle)]), &access_key_id, &access_key_secret)
    );
    let mut payload = crate::cloud::finance::base("aliyun");
    let identity_data = identity.as_ref().ok();
    let cloud_account_id = identity_data.and_then(|data| data.get("AccountId")).and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| access_key_id.clone());
    let account_type = identity_data.and_then(|data| data.get("IdentityType")).and_then(Value::as_str).map(|value| match value {
        "Account" => "主账号",
        "RAMUser" => "RAM子用户",
        "AssumedRoleUser" => "角色用户",
        other => other,
    });
    crate::cloud::finance::set_cloud_identity(&mut payload, Some(cloud_account_id), account_type);
    match balance {
        Ok(data) => match data.get("Data") {
            Some(info) => {
                let available = crate::cloud::finance::number(info.get("AvailableAmount"));
                let cash = crate::cloud::finance::number(info.get("AvailableCashAmount"));
                let credit = crate::cloud::finance::number(info.get("CreditAmount"));
                if available.is_none() && cash.is_none() && credit.is_none() {
                    crate::cloud::finance::set_balance_error(&mut payload, "余额接口未返回可用金额字段");
                } else {
                    crate::cloud::finance::set_balance_ok(&mut payload, available, cash, credit);
                }
                if let Some(currency) = info.get("Currency").and_then(Value::as_str).filter(|value| !value.trim().is_empty()) {
                    payload["currency"] = json!(currency);
                }
            }
            None => crate::cloud::finance::set_balance_error(&mut payload, "余额接口返回格式不兼容"),
        },
        Err(error) => crate::cloud::finance::set_balance_error(&mut payload, &error),
    }
    match bill {
        Ok(data) => {
            if data.get("Data").is_some() {
                let items = crate::array_at(&data, &["Data", "Items", "Item"]);
                let bill_total = items.iter().filter_map(|item| crate::cloud::finance::number(item.get("PretaxAmount"))).sum::<f64>();
                let consume_total = items.iter().filter_map(|item| crate::cloud::finance::number(item.get("PretaxAmount")).or_else(|| crate::cloud::finance::number(item.get("PaymentAmount")))).sum::<f64>();
                crate::cloud::finance::set_consume_ok(&mut payload, Some(consume_total), Some(bill_total));
            } else {
                crate::cloud::finance::set_consume_error(&mut payload, "账单接口返回格式不兼容");
            }
        }
        Err(error) => crate::cloud::finance::set_consume_error(&mut payload, &error),
    }
    Ok(payload)
}

pub(crate) async fn finance_summary(id: i64) -> (Value, Value, Value, Value) {
    if crate::account_cloud_type(id).as_deref() != Ok("aliyun") { return (json!({}), json!({}), json!({}), json!({})); }
    let Ok((access_key_id, access_key_secret)) = crate::account_credentials(id) else { return (json!({}), json!({}), json!({}), json!({})); }; let billing_cycle = Utc::now().format("%Y-%m").to_string(); let (identity, balance, bill, dns) = tokio::join!(request("sts.aliyuncs.com", "2015-04-01", "GetCallerIdentity", BTreeMap::new(), &access_key_id, &access_key_secret), request("business.aliyuncs.com", "2017-12-14", "QueryAccountBalance", BTreeMap::new(), &access_key_id, &access_key_secret), request("business.aliyuncs.com", "2017-12-14", "QueryBill", crate::string_params(&[("BillingCycle", billing_cycle)]), &access_key_id, &access_key_secret), request("alidns.aliyuncs.com", "2015-01-09", "DescribeDomains", crate::string_params(&[("PageNumber", "1".into()), ("PageSize", "20".into())]), &access_key_id, &access_key_secret)); (identity.unwrap_or_else(|_| json!({})), balance.unwrap_or_else(|_| json!({})), bill.unwrap_or_else(|_| json!({})), dns.unwrap_or_else(|_| json!({})))
}

pub(crate) async fn list_light_firewall_rules(id: i64, region: &str, instance_id: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let result = request(&format!("swas.{region}.aliyuncs.com"), "2020-06-01", "ListFirewallRules", crate::string_params(&[("RegionId", region.to_string()), ("InstanceId", instance_id.to_string()), ("PageNumber", "1".into()), ("PageSize", "100".into())]), &access_key_id, &access_key_secret).await?; let rules = crate::array_at(&result, &["FirewallRules"]).into_iter().filter(|rule| rule.get("Policy").and_then(Value::as_str).unwrap_or("accept").eq_ignore_ascii_case("accept")).map(|rule| json!({"RuleId": rule.get("RuleId").cloned().unwrap_or(json!("")), "IpProtocol": rule.get("RuleProtocol").cloned().unwrap_or(json!("")), "PortRange": json!(light_firewall_port(rule.get("Port").and_then(Value::as_str).unwrap_or(""))), "SourceCidrIp": rule.get("SourceCidrIp").cloned().unwrap_or(json!("")), "Policy": rule.get("Policy").cloned().unwrap_or(json!("accept")), "Description": rule.get("Remark").cloned().unwrap_or(json!(""))})).collect::<Vec<_>>(); Ok(json!({"rules": rules}))
}

pub(crate) async fn create_light_firewall_rule(id: i64, region: &str, instance_id: &str, protocol: &str, port: &str, source: &str, description: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let rule = json!({"Port": light_firewall_port_input(port), "RuleProtocol": protocol.to_ascii_uppercase(), "SourceCidrIp": source, "Remark": description}); request(&format!("swas.{region}.aliyuncs.com"), "2020-06-01", "CreateFirewallRules", crate::string_params(&[("RegionId", region.to_string()), ("InstanceId", instance_id.to_string()), ("FirewallRules", json!([rule]).to_string())]), &access_key_id, &access_key_secret).await
}

pub(crate) async fn delete_light_firewall_rule(id: i64, region: &str, instance_id: &str, rule_id: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前账号不是阿里云账号".into()); } let (access_key_id, access_key_secret) = crate::account_credentials(id)?; request(&format!("swas.{region}.aliyuncs.com"), "2020-06-01", "DeleteFirewallRules", crate::string_params(&[("RegionId", region.to_string()), ("InstanceId", instance_id.to_string()), ("RuleIds", rule_id.to_string())]), &access_key_id, &access_key_secret).await
}

/// 阿里云轻量返回的 Port：单端口是 `80`，范围是 `2000/3000`，ICMP 是 `-1`。统一成界面用的 `80/80`、`2000/3000`、`-1/-1`。
fn light_firewall_port(port_range: &str) -> String {
    let value = port_range.trim();
    if value.is_empty() || value == "-1" { return "-1/-1".into(); }
    match value.split_once('/') { Some((start, end)) => format!("{start}/{end}"), None => format!("{value}/{value}") }
}

/// 界面格式转回阿里云要求的 Port：单端口必须是 `80`，不能是 `80/80`；ICMP 是 `-1`。
fn light_firewall_port_input(port_range: &str) -> String {
    let value = port_range.trim();
    if value.is_empty() || value == "-1/-1" { return "-1".into(); }
    match value.split_once('/') {
        Some((start, end)) if start == end => start.to_string(),
        Some(_) => value.to_string(),
        None => value.to_string(),
    }
}

fn light_firewall_rule_fields(fields: &Value) -> Result<(String, String, String, String), String> {
    let protocol = fields.get("protocol").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
    if !matches!(protocol.as_str(), "tcp" | "udp" | "icmp") { return Err("阿里云轻量防火墙仅支持 TCP、UDP 或 ICMP 规则".into()); }
    let ports = fields.get("ports").and_then(Value::as_str).unwrap_or("").trim();
    let ports = if protocol == "icmp" {
        if !matches!(ports, "" | "-1/-1" | "-1" | "ALL") { return Err("ICMP 协议不按端口控制，端口范围应为 ALL".into()); }
        "-1/-1".to_string()
    } else {
        let (start_text, end_text, extra) = match ports.split_once('/') { Some(value) => (value.0, value.1, false), None => (ports, "", true) };
        if extra { return Err("端口范围格式无效，请使用 80/80 或 8000/9000".into()); }
        let start = start_text.parse::<u16>().map_err(|_| "端口范围格式无效，请使用 80/80 或 8000/9000".to_string())?;
        let end = end_text.parse::<u16>().map_err(|_| "端口范围格式无效，请使用 80/80 或 8000/9000".to_string())?;
        if start == 0 || end < start { return Err("端口范围必须在 1 到 65535 之间".into()); }
        format!("{start}/{end}")
    };
    let source = fields.get("source").and_then(Value::as_str).unwrap_or("").trim();
    let (ip, mask) = source.split_once('/').ok_or("来源地址必须是 IPv4 CIDR，例如 0.0.0.0/0")?;
    let address = ip.parse::<std::net::IpAddr>().map_err(|_| "来源地址必须是有效的 CIDR".to_string())?;
    if !address.is_ipv4() || mask.parse::<u8>().map_err(|_| "来源地址必须是有效的 CIDR".to_string())? > 32 { return Err("阿里云轻量防火墙暂不支持 IPv6 来源".into()); }
    let description = fields.get("description").and_then(Value::as_str).unwrap_or("").trim();
    if description.chars().count() > 80 || description.chars().any(char::is_control) { return Err("防火墙规则描述无效".into()); }
    Ok((ports, source.to_string(), protocol, description.to_string()))
}

pub(crate) async fn modify_light_firewall_rule(id: i64, region: &str, instance_id: &str, rule_id: &str, original: Value, updated: Value) -> Result<String, String> {
    ensure_account(id)?;
    if region.trim().is_empty() || instance_id.trim().is_empty() { return Err("缺少轻量服务器地域或实例 ID".into()); }
    if rule_id.is_empty() || rule_id.len() > 128 || !rule_id.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_') { return Err("阿里云轻量防火墙规则 ID 无效".into()); }
    let (ports, source, protocol, description) = light_firewall_rule_fields(&updated)?;
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let endpoint = format!("swas.{region}.aliyuncs.com");
    let before = request(&endpoint, "2020-06-01", "ListFirewallRules", crate::string_params(&[("RegionId", region.to_string()), ("InstanceId", instance_id.to_string()), ("PageNumber", "1".into()), ("PageSize", "100".into())]), &access_key_id, &access_key_secret).await?;
    let current = crate::array_at(&before, &["FirewallRules"]).into_iter().find(|rule| rule.get("RuleId").and_then(Value::as_str) == Some(rule_id)).ok_or("轻量防火墙规则不存在，请刷新后重试")?;
    let current_fields = json!({
        "protocol": current.get("RuleProtocol").cloned().unwrap_or(Value::Null),
        "ports": light_firewall_port(current.get("Port").and_then(Value::as_str).unwrap_or("")),
        "source": current.get("SourceCidrIp").cloned().unwrap_or(Value::Null),
        "description": current.get("Remark").cloned().unwrap_or(Value::Null),
    });
    if light_firewall_rule_fields(&original)? != light_firewall_rule_fields(&current_fields)? { return Err("轻量防火墙规则已被修改，请刷新后重试".into()); }
    let params = crate::string_params(&[
        ("RegionId", region.to_string()),
        ("InstanceId", instance_id.to_string()),
        ("RuleId", rule_id.to_string()),
        ("RuleProtocol", protocol.to_ascii_uppercase()),
        ("Port", light_firewall_port_input(&ports)),
        ("SourceCidrIp", source),
        ("Remark", description),
        ("ClientToken", Uuid::new_v4().to_string()),
    ]);
    let result = request(&endpoint, "2020-06-01", "ModifyFirewallRule", params, &access_key_id, &access_key_secret).await?;
    Ok(result.get("RequestId").and_then(Value::as_str).unwrap_or_default().to_string())
}

fn validate_object_key(key: &str) -> Result<(), String> { if key.is_empty() { return Err("对象路径不能为空".into()); } if key.as_bytes().len() > 1023 { return Err("对象路径不能超过 1023 字节".into()); } if key.starts_with('/') || key.starts_with('\\') { return Err("对象路径不能以斜杠开头".into()); } if key.chars().any(char::is_control) { return Err("对象路径不能包含控制字符".into()); } Ok(()) }
fn encode_object_path(key: &str) -> String { key.split('/').map(crate::rpc_encode).collect::<Vec<_>>().join("/") }

pub(crate) fn signed_object_url(id: i64, bucket: &str, location: &str, key: &str) -> Result<String, String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前仅支持阿里云 OSS 文件 URL".into()); } validate_object_key(key)?; let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let location = if location.is_empty() { "oss-cn-hangzhou" } else { location }; let expires = (Utc::now().timestamp() + 15 * 60).to_string(); let resource = format!("/{bucket}/{key}"); let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(format!("GET\n\n\n{expires}\n{resource}").as_bytes()); let signature = B64.encode(mac.finalize().into_bytes()); let host = format!("{bucket}.{location}.aliyuncs.com"); Ok(format!("https://{host}/{}?Expires={}&OSSAccessKeyId={}&Signature={}", encode_object_path(key), crate::rpc_encode(&expires), crate::rpc_encode(&access_key_id), crate::rpc_encode(&signature)))
}

pub(crate) async fn read_text_object(id: i64, bucket: &str, location: &str, key: &str) -> Result<String, String> {
    validate_object_key(key)?;
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let location = if location.is_empty() { "oss-cn-hangzhou" } else { location };
    let host = format!("{bucket}.{location}.aliyuncs.com");
    let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string();
    let resource = format!("/{bucket}/{key}");
    let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?;
    mac.update(format!("GET\n\n\n{date}\n{resource}").as_bytes());
    let client = crate::core::network::http_client_for_account_with(id, |b| {
        b.redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(30))
    })?;
    let mut response = client
        .get(format!("https://{host}/{}", encode_object_path(key))).header("Date", &date).header("Host", &host)
        .header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes())))
        .send().await.map_err(|error| format!("读取 OSS 文件失败: {error}"))?;
    let status = response.status();
    if !status.is_success() { return Err(format!("读取 OSS 文件失败（{status}）")); }
    const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
    if response.content_length().is_some_and(|length| length > MAX_TEXT_BYTES as u64) { return Err("在线编辑仅支持 2 MiB 以内的文本文件".into()); }
    let mut bytes = Vec::with_capacity(response.content_length().unwrap_or(0).min(MAX_TEXT_BYTES as u64) as usize);
    while let Some(chunk) = response.chunk().await.map_err(|error| format!("读取 OSS 文件内容失败: {error}"))? {
        if bytes.len() + chunk.len() > MAX_TEXT_BYTES { return Err("在线编辑仅支持 2 MiB 以内的文本文件".into()); }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "文件不是有效的 UTF-8 文本，无法在线编辑".into())
}

pub(crate) async fn write_text_object(id: i64, bucket: &str, location: &str, key: &str, content: &str) -> Result<(), String> {
    validate_object_key(key)?;
    if content.len() > 2 * 1024 * 1024 { return Err("在线编辑内容不能超过 2 MiB".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let location = if location.is_empty() { "oss-cn-hangzhou" } else { location };
    let host = format!("{bucket}.{location}.aliyuncs.com");
    let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string();
    let content_type = match key.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "jsonc" => "application/json; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "svg" => "image/svg+xml; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        _ => "text/plain; charset=utf-8",
    };
    let resource = format!("/{bucket}/{key}");
    let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?;
    mac.update(format!("PUT\n\n{content_type}\n{date}\n{resource}").as_bytes());
    let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(60)))?;
    let response = client.put(format!("https://{host}/{}", encode_object_path(key)))
        .header("Date", &date).header("Host", &host).header("Content-Type", content_type)
        .header("Content-Length", content.len())
        .header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes())))
        .body(content.to_owned())
        .send().await.map_err(|error| format!("保存 OSS 文件失败: {error}"))?;
    if !response.status().is_success() { return Err(format!("保存 OSS 文件失败（{}）", response.status())); }
    Ok(())
}

pub(crate) async fn upload_object(id: i64, bucket: &str, location: &str, key: &str, source_path: &Path, overwrite: bool) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前仅支持阿里云 OSS 文件上传".into()); } validate_object_key(key)?; let metadata = tokio::fs::metadata(source_path).await.map_err(|error| format!("读取本机文件失败: {error}"))?; if !metadata.is_file() { return Err("所选路径不是文件".into()); } if metadata.len() > 5 * 1024 * 1024 * 1024 { return Err("单文件上传不能超过 5 GB，请使用 OSS 分片上传工具".into()); } let location = if location.is_empty() { "oss-cn-hangzhou" } else { location }; let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let host = format!("{bucket}.{location}.aliyuncs.com"); let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string(); let content_type = "application/octet-stream"; let resource = format!("/{bucket}/{key}"); let overwrite_header = if overwrite { "" } else { "x-oss-forbid-overwrite:true\n" }; let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(format!("PUT\n\n{content_type}\n{date}\n{overwrite_header}{resource}").as_bytes()); let file = tokio::fs::File::open(source_path).await.map_err(|error| format!("打开本机文件失败: {error}"))?; let body = reqwest::Body::wrap_stream(ReaderStream::new(file)); let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(60 * 60)))?; let mut request = client.put(format!("https://{host}/{}", encode_object_path(key))).header("Date", date).header("Host", &host).header("Content-Type", content_type).header("Content-Length", metadata.len()).header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes()))); if !overwrite { request = request.header("x-oss-forbid-overwrite", "true"); } let response = request.body(body).send().await.map_err(|error| format!("OSS 上传失败: {error}"))?; let status = response.status(); if !status.is_success() { let body = response.text().await.unwrap_or_default(); let code = xml_text(&body, "Code"); let message = xml_text(&body, "Message"); return Err(if code == "FileAlreadyExists" { "同名对象已存在，请确认覆盖后重试".into() } else { format!("OSS 上传失败（{status}）：{}", if message.is_empty() { if code.is_empty() { "请求被拒绝" } else { &code } } else { &message }) }); } Ok(())
}

pub(crate) async fn download_object(id: i64, bucket: &str, location: &str, key: &str, target_path: &Path) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "aliyun" { return Err("当前仅支持阿里云 OSS 文件下载".into()); } validate_object_key(key)?; let location = if location.is_empty() { "oss-cn-hangzhou" } else { location }; let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let host = format!("{bucket}.{location}.aliyuncs.com"); let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string(); let resource = format!("/{bucket}/{key}"); let mut mac: Hmac<Sha1> = <Hmac<Sha1> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(format!("GET\n\n\n{date}\n{resource}").as_bytes()); let client = crate::core::network::http_client_for_account_with(id, |b| b.redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(60 * 60)))?; let response = client.get(format!("https://{host}/{}", encode_object_path(key))).header("Date", date).header("Host", &host).header("Authorization", format!("OSS {access_key_id}:{}", B64.encode(mac.finalize().into_bytes()))).send().await.map_err(|error| format!("OSS 下载失败: {error}"))?; let status = response.status(); if !status.is_success() { let body = response.text().await.unwrap_or_default(); let code = xml_text(&body, "Code"); let message = xml_text(&body, "Message"); return Err(format!("OSS 下载失败（{status}）：{}", if message.is_empty() { if code.is_empty() { "请求被拒绝" } else { &code } } else { &message })); } let parent = target_path.parent().ok_or_else(|| "下载位置无效".to_string())?; if !parent.is_dir() { return Err("下载目录不存在".into()); } let temp_path = parent.join(format!(".cloudhub-download-{}.part", Uuid::new_v4())); let result = async { let mut file = tokio::fs::File::create(&temp_path).await.map_err(|error| format!("创建临时文件失败: {error}"))?; let mut response = response; while let Some(chunk) = response.chunk().await.map_err(|error| format!("读取下载数据失败: {error}"))? { file.write_all(&chunk).await.map_err(|error| format!("写入下载文件失败: {error}"))?; } file.flush().await.map_err(|error| format!("刷新下载文件失败: {error}"))?; drop(file); if target_path.exists() { tokio::fs::remove_file(target_path).await.map_err(|error| format!("替换已有文件失败: {error}"))?; } tokio::fs::rename(&temp_path, target_path).await.map_err(|error| format!("保存下载文件失败: {error}")) }.await; if result.is_err() { let _ = tokio::fs::remove_file(&temp_path).await; } result
}

async fn esa_request(action: &str, params: std::collections::BTreeMap<String, String>, method: &str, access_key_id: &str, access_key_secret: &str) -> Result<Value, String> { let host = "esa.cn-hangzhou.aliyuncs.com"; let mut values = params.iter().map(|(key, value)| (encode(key), encode(value))).collect::<Vec<_>>(); values.sort(); let encoded_query = values.iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>().join("&"); let payload_hash = format!("{:x}", Sha256::digest(b"")); let acs_date = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(); let nonce = Uuid::new_v4().to_string(); let mut headers = std::collections::BTreeMap::new(); headers.insert("host", host.to_string()); headers.insert("x-acs-action", action.to_string()); headers.insert("x-acs-content-sha256", payload_hash.clone()); headers.insert("x-acs-date", acs_date.clone()); headers.insert("x-acs-signature-nonce", nonce.clone()); headers.insert("x-acs-version", "2024-09-10".to_string()); let canonical_headers = headers.iter().map(|(key, value)| format!("{key}:{value}\n")).collect::<String>(); let signed_headers = headers.keys().cloned().collect::<Vec<_>>().join(";"); let method = method.to_uppercase(); let canonical_request = format!("{method}\n/\n{encoded_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"); let string_to_sign = format!("ACS3-HMAC-SHA256\n{:x}", Sha256::digest(canonical_request.as_bytes())); let mut mac: Hmac<Sha256> = <Hmac<Sha256> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; mac.update(string_to_sign.as_bytes()); let authorization = format!("ACS3-HMAC-SHA256 Credential={access_key_id},SignedHeaders={signed_headers},Signature={}", hex::encode(mac.finalize().into_bytes())); let url = if encoded_query.is_empty() { format!("https://{host}/") } else { format!("https://{host}/?{encoded_query}") }; let client = crate::core::network::http_client_for_access_key_with(access_key_id, |b| b.timeout(std::time::Duration::from_secs(25)))?; let builder = if method == "POST" { client.post(url) } else { client.get(url) }; let response = builder.header("host", host).header("x-acs-action", action).header("x-acs-content-sha256", payload_hash).header("x-acs-date", acs_date).header("x-acs-signature-nonce", nonce).header("x-acs-version", "2024-09-10").header("authorization", authorization).send().await.map_err(|error| format!("ESA 请求失败: {error}"))?; let status = response.status(); let data: Value = response.json().await.map_err(|error| format!("ESA 返回解析失败: {error}"))?; if !status.is_success() || data.get("Code").is_some() { let message = data.get("Message").and_then(Value::as_str).or_else(|| data.get("Code").and_then(Value::as_str)).unwrap_or("ESA API 返回错误"); crate::write_api_log(access_key_id, host, action, &json!(params), Some(&data), "失败", Some(message)); return Err(message.to_string()); } crate::write_api_log(access_key_id, host, action, &json!(params), Some(&data), "成功", None); Ok(data) }

fn server_regions(configured: Option<&str>) -> Result<Vec<(String, String)>, String> {
    let mut regions = Vec::new();
    for region in configured.unwrap_or("").split(|c: char| c == ',' || c == '，' || c.is_whitespace()).filter(|v| !v.is_empty()) {
        if region.len() > 64 || !region.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-') {
            return Err("账号地域配置无效".into());
        }
        if !regions.iter().any(|(id, _)| id == region) { regions.push((region.to_string(), region.to_string())); }
    }
    Ok(regions)
}

fn swas_instance(item: &Value) -> Value {
    let mut value = item.clone();
    if let Some(target) = value.as_object_mut() {
        let system_disk = crate::array_at(item, &["Disks"]).into_iter().find(|disk| disk.get("DiskType").and_then(Value::as_str) == Some("system"));
        let fields = [
            ("Cpu", item.pointer("/ResourceSpec/Cpu")),
            ("MemoryInGB", item.pointer("/ResourceSpec/Memory")),
            ("Bandwidth", item.pointer("/ResourceSpec/Bandwidth")),
            ("SystemDiskSize", system_disk.and_then(|disk| disk.get("Size")).or_else(|| item.pointer("/ResourceSpec/DiskSize"))),
            ("PrivateIpAddress", item.get("InnerIpAddress")),
            ("CreateTime", item.get("CreationTime")),
            ("ImageName", item.pointer("/Image/ImageName")),
            ("OSType", item.pointer("/Image/OsType")),
        ];
        for (key, source) in fields {
            if let Some(source) = source.filter(|value| !value.is_null()) { target.insert(key.into(), source.clone()); }
        }
    }
    value
}

async fn server_items(
    resource_type: &str, regions: Vec<(String, String)>, access_key_id: &str, access_key_secret: &str,
) -> (Vec<Value>, Vec<String>) {
    let mut remaining = regions.into_iter();
    let mut pending = tokio::task::JoinSet::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(75);
    let mut items = Vec::new();
    let mut errors = Vec::new();
    loop {
        while pending.len() < 4 {
            let Some((region, name)) = remaining.next() else { break };
            let kind = resource_type.to_string();
            let key_id = access_key_id.to_string();
            let secret = access_key_secret.to_string();
            pending.spawn(async move {
                let (service, version, action, path) = if kind == "swas" {
                    ("swas", "2020-06-01", "ListInstances", vec!["Instances"])
                } else {
                    ("ecs", "2014-05-26", "DescribeInstances", vec!["Instances", "Instance"])
                };
                let endpoint = format!("{service}.{region}.aliyuncs.com");
                let mut values = Vec::new();
                let mut page = 1;
                loop {
                    let params = [("RegionId".into(), region.clone()), ("PageSize".into(), "100".into()), ("PageNumber".into(), page.to_string())].into_iter().collect();
                    match request(&endpoint, version, action, params, &key_id, &secret).await {
                        Ok(data) => {
                            let batch = crate::array_at(&data, &path);
                            let count = batch.len();
                            for item in batch {
                                let mut value = if kind == "swas" { swas_instance(item) } else { item.clone() };
                                if let Value::Object(object) = &mut value {
                                    object.insert("_region_id".into(), json!(region));
                                    object.insert("_region_name".into(), json!(name));
                                }
                                values.push(value);
                            }
                            let total = data.get("TotalCount").and_then(Value::as_u64);
                            if count < 100 || total.is_some_and(|total| values.len() as u64 >= total) { break; }
                            page += 1;
                        }
                        Err(error) => return (values, Some(format!("{region}: {error}"))),
                    }
                }
                (values, None)
            });
        }
        if pending.is_empty() { break; }
        match tokio::time::timeout_at(deadline, pending.join_next()).await {
            Ok(Some(Ok((values, error)))) => { items.extend(values); if let Some(error) = error { errors.push(error); } }
            Ok(Some(Err(_))) => errors.push("服务器地域查询任务失败".into()),
            Ok(None) => break,
            Err(_) => { pending.abort_all(); errors.push("服务器查询超时，部分地域未完成；请在账号中填写服务器所在地域后重试".into()); break; }
        }
    }
    (items, errors)
}

pub(crate) async fn resource_items(id: i64, resource_type: &str, access_key_id: &str, access_key_secret: &str) -> ResourceResponse {
    let now = Utc::now().timestamp_millis(); let mut items = Vec::new(); let mut errors = Vec::new();
    let regions = || async { let result = request("ecs.aliyuncs.com", "2014-05-26", "DescribeRegions", std::collections::BTreeMap::new(), access_key_id, access_key_secret).await?; Ok::<Vec<(String, String)>, String>(crate::array_at(&result, &["Regions", "Region"]).into_iter().filter_map(|v| Some((v.get("RegionId")?.as_str()?.to_string(), v.get("LocalName").and_then(Value::as_str).unwrap_or("").to_string()))).collect()) };
    match resource_type {
        "ecs" | "swas" => {
            let configured = crate::open_db().and_then(|conn| crate::core::repositories::accounts::region_id(&conn, id));
            let selected = match configured.and_then(|value| server_regions(value.as_deref())) {
                Ok(values) if !values.is_empty() => Ok(values),
                Ok(_) if resource_type == "swas" => Ok(["cn-hangzhou", "cn-shanghai", "cn-beijing", "cn-shenzhen", "cn-hongkong", "ap-southeast-1"].into_iter().map(|region| (region.into(), region.into())).collect()),
                Ok(_) => regions().await,
                Err(error) => Err(error),
            };
            match selected {
                Ok(values) => { let result = server_items(resource_type, values, access_key_id, access_key_secret).await; items = result.0; errors = result.1; }
                Err(error) => errors.push(error),
            }
        },
        "rds" => match regions().await { Ok(values) => for (region, name) in values { match request("rds.aliyuncs.com", "2014-08-15", "DescribeDBInstances", [("RegionId".into(), region.clone()), ("PageSize".into(), "100".into())].into_iter().collect(), access_key_id, access_key_secret).await { Ok(data) => for item in crate::array_at(&data, &["Items", "DBInstance"]) { let mut value = item.clone(); if let Value::Object(object) = &mut value { object.insert("_region_id".into(), json!(region)); object.insert("_region_name".into(), json!(name)); } items.push(value); }, Err(e) => errors.push(format!("{region}: {e}")) } }, Err(e) => errors.push(e) },
        "redis" => match regions().await { Ok(values) => for (region, name) in values { match request("r-kvstore.aliyuncs.com", "2015-01-01", "DescribeInstances", [("RegionId".into(), region.clone()), ("PageSize".into(), "100".into())].into_iter().collect(), access_key_id, access_key_secret).await { Ok(data) => for item in crate::array_at(&data, &["Instances", "KVStoreInstance"]) { let mut value = item.clone(); if let Value::Object(object) = &mut value { object.insert("_region_id".into(), json!(region)); object.insert("_region_name".into(), json!(name)); } items.push(value); }, Err(e) => errors.push(format!("{region}: {e}")) } }, Err(e) => errors.push(e) },
        "domain" => { let registration = request("domain.aliyuncs.com", "2018-01-29", "QueryDomainList", [("PageNum".into(), "1".into()), ("PageSize".into(), "100".into())].into_iter().collect(), access_key_id, access_key_secret).await; let dns = request("alidns.aliyuncs.com", "2015-01-09", "DescribeDomains", [("PageNumber".into(), "1".into()), ("PageSize".into(), "20".into())].into_iter().collect(), access_key_id, access_key_secret).await; let registration_failed = registration.is_err(); let dns_failed = dns.is_err(); let mut merged = std::collections::BTreeMap::new(); if let Ok(data) = registration { for item in crate::array_at(&data, &["Data", "Domain"]) { if let Some(name) = item.get("DomainName").and_then(Value::as_str) { merged.insert(name.to_lowercase(), item.clone()); } } } if let Ok(data) = dns { for item in crate::array_at(&data, &["Domains", "Domain"]) { if let Some(name) = item.get("DomainName").and_then(Value::as_str) { let entry = merged.entry(name.to_lowercase()).or_insert_with(|| json!({"DomainName": name})); if let (Some(target), Some(source)) = (entry.as_object_mut(), item.as_object()) { target.extend(source.clone()); target.insert("RecordCount".into(), item.get("RecordCount").cloned().unwrap_or(json!(0))); } } } } items.extend(merged.into_values()); if items.is_empty() && registration_failed && dns_failed { errors.push("域名注册和 DNS 接口均请求失败".into()); } },
        "esa" => match esa_request("ListSites", [("PageNumber".into(), "1".into()), ("PageSize".into(), "100".into())].into_iter().collect(), "GET", access_key_id, access_key_secret).await { Ok(data) => items.extend(crate::array_at(&data, &["Sites"]).into_iter().cloned()), Err(e) => errors.push(e) },
        "oss" => match oss_buckets(access_key_id, access_key_secret).await { Ok(values) => items.extend(values), Err(e) => errors.push(e) },
        "security_group" => match list_security_groups(id, "", "", None).await {
            Ok(data) => {
                for mut item in crate::array_at(&data, &["groups"]).into_iter().cloned() {
                    if let Value::Object(object) = &mut item {
                        if let Some(region) = object.get("RegionId").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string) {
                            object.entry("_region_id".to_string()).or_insert_with(|| json!(region));
                        }
                        if let Some(region_name) = object.get("RegionName").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string) {
                            object.entry("_region_name".to_string()).or_insert_with(|| json!(region_name));
                        }
                    }
                    items.push(item);
                }
            }
            Err(e) => errors.push(e),
        },
        other => errors.push(format!("暂不支持资源类型: {other}")),
    }
    ResourceResponse { resource_type: resource_type.into(), items, errors, fetched_at: now }
}

#[cfg(test)]
mod server_region_tests {
    use super::server_regions;

    #[test]
    fn normalizes_configured_server_regions() {
        assert!(server_regions(None).unwrap().is_empty());
        let regions = server_regions(Some("cn-hangzhou，cn-shanghai cn-hangzhou")).unwrap();
        assert_eq!(regions.len(), 2);
        assert_eq!(regions[0].0, "cn-hangzhou");
        assert_eq!(regions[1].0, "cn-shanghai");
    }

    #[test]
    fn rejects_region_values_that_could_change_the_endpoint() {
        assert!(server_regions(Some("cn-hangzhou.example/path")).is_err());
    }
}

#[cfg(test)]
mod swas_asset_tests {
    use super::*;
    #[test]
    fn maps_nested_swas_configuration_and_actual_system_disk() {
        let result = swas_instance(&json!({"ResourceSpec":{"Cpu":2,"Memory":2.0,"Bandwidth":3,"DiskSize":40},
            "Disks":[{"DiskType":"data","Size":100},{"DiskType":"system","Size":60}],
            "InnerIpAddress":"10.0.0.8", "CreationTime":"2026-01-01T00:00:00Z",
            "Image":{"ImageName":"Ubuntu 22.04", "OsType":"linux"}}));
        assert_eq!(result["Cpu"], 2);
        assert_eq!(result["MemoryInGB"], 2.0);
        assert_eq!(result["Bandwidth"], 3);
        assert_eq!(result["SystemDiskSize"], 60);
        assert_eq!(result["PrivateIpAddress"], "10.0.0.8");
        assert_eq!(result["CreateTime"], "2026-01-01T00:00:00Z");
        assert_eq!(result["ImageName"], "Ubuntu 22.04");
    }
    #[test]
    fn preserves_missing_and_existing_values() {
        let result = swas_instance(&json!({"Cpu":1,"SystemDiskSize":40,"ResourceSpec":null}));
        assert_eq!(result["Cpu"], 1);
        assert_eq!(result["SystemDiskSize"], 40);
        assert!(result.get("MemoryInGB").is_none());
        assert!(result.get("Bandwidth").is_none());
    }
}

#[cfg(test)]
mod security_group_source_tests {
    use super::{
        light_firewall_port, light_firewall_port_input, light_firewall_rule_fields,
        normalize_security_group, normalize_security_group_rule, security_group_source_param,
        validate_region_id, validate_security_group_id,
    };
    use serde_json::json;

    #[test]
    fn maps_cidr_and_reference_sources_to_aliyun_parameters() {
        assert_eq!(security_group_source_param("192.0.2.0/24").unwrap().0, "SourceCidrIp");
        assert_eq!(security_group_source_param("sg-example").unwrap().0, "SourceGroupId");
        assert_eq!(security_group_source_param("pl-example").unwrap().0, "SourcePrefixListId");
        assert!(security_group_source_param("sg-bad/id").is_err());
        assert!(security_group_source_param("192.0.2.0/33").is_err());
    }

    #[test]
    fn validates_light_firewall_modification_fields() {
        assert_eq!(light_firewall_port("8080"), "8080/8080");
        let fields = light_firewall_rule_fields(&json!({"protocol":"tcp","ports":"8080/8080","source":"192.0.2.0/24","description":"web"})).unwrap();
        assert_eq!(fields, ("8080/8080".into(), "192.0.2.0/24".into(), "tcp".into(), "web".into()));
        assert!(light_firewall_rule_fields(&json!({"protocol":"tcp","ports":"8080","source":"192.0.2.0/24"})).is_err());
    }

    #[test]
    fn converts_light_firewall_ports_to_aliyun_format() {
        // 阿里云单端口必须是 80，写成 80/80 会被拒（InvalidPort.ValueNotSupported）。
        assert_eq!(light_firewall_port_input("8080/8080"), "8080");
        assert_eq!(light_firewall_port_input("2000/3000"), "2000/3000");
        assert_eq!(light_firewall_port_input("-1/-1"), "-1");
        assert_eq!(light_firewall_port("-1"), "-1/-1");
        assert_eq!(light_firewall_port("2000/3000"), "2000/3000");
        assert_eq!(light_firewall_rule_fields(&json!({"protocol":"icmp","ports":"-1/-1","source":"192.0.2.0/24"})).unwrap().0, "-1/-1");
        assert!(light_firewall_rule_fields(&json!({"protocol":"icmp","ports":"8080/8080","source":"192.0.2.0/24"})).is_err());
    }

    #[test]
    fn validates_and_normalizes_aliyun_account_security_groups() {
        assert_eq!(validate_region_id(" cn-hangzhou ").unwrap(), "cn-hangzhou");
        assert!(validate_region_id("cn-hangzhou.evil.com").is_err());
        assert!(validate_region_id("").is_err());
        assert_eq!(validate_security_group_id(" sg-bp123_abc ").unwrap(), "sg-bp123_abc");
        assert!(validate_security_group_id("sg-bad/path").is_err());

        let vpc_group = normalize_security_group(&json!({
            "SecurityGroupId": "sg-bp1",
            "SecurityGroupName": "",
            "Description": "web",
            "VpcId": "vpc-1",
            "CreationTime": "2026-08-19T02:29:00Z",
            "ResourceGroupId": "rg-1"
        }), "cn-hangzhou").unwrap();
        assert_eq!(vpc_group["SecurityGroupName"], "sg-bp1");
        assert_eq!(vpc_group["RegionId"], "cn-hangzhou");
        assert_eq!(vpc_group["ProjectId"], "rg-1");
        assert_eq!(vpc_group["NicType"], "intranet");

        let classic_group = normalize_security_group(&json!({
            "SecurityGroupId": "sg-classic",
            "SecurityGroupName": "classic"
        }), "cn-beijing").unwrap();
        assert_eq!(classic_group["NicType"], "internet");
        assert_eq!(classic_group["ProjectId"], "default");

        let rule = normalize_security_group_rule(&json!({
            "Direction": "ingress",
            "IpProtocol": "TCP",
            "PortRange": "22/22",
            "SourceCidrIp": "0.0.0.0/0"
        }));
        assert_eq!(rule["Policy"], "accept");
        assert_eq!(rule["Priority"], 1);
    }
}
