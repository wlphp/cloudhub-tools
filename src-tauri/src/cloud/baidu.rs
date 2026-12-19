use serde_json::{json, Value};
use std::collections::BTreeMap;
use chrono::Utc;
use hmac::{Hmac, Mac};
use sha2::Sha256;

use crate::ResourceResponse;

const REGIONS: [&str; 6] = ["bj", "bd", "gz", "su", "hkg", "fwh"];

fn canonical_uri(path: &str) -> String { let value = path.split('/').map(crate::rpc_encode).collect::<Vec<_>>().join("/"); if value.is_empty() { "/".into() } else { value } }
fn canonical_query(query: &BTreeMap<String, String>, include_empty: bool) -> String { let mut values = query.iter().filter(|(_, value)| include_empty || !value.is_empty()).map(|(key, value)| (crate::rpc_encode(key), crate::rpc_encode(value))).collect::<Vec<_>>(); values.sort(); values.into_iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>().join("&") }
fn canonical_headers(headers: &[(&str, &str)]) -> String { let mut values = headers.iter().map(|(name, value)| (name.to_ascii_lowercase(), value.trim())).filter(|(_, value)| !value.is_empty()).map(|(name, value)| format!("{}:{}", crate::rpc_encode(&name), crate::rpc_encode(value))).collect::<Vec<_>>(); values.sort(); values.join("\n") }
fn error_message(message: String) -> String {
    let lower = message.to_ascii_lowercase();
    if message.contains("BceServiceRole_console_dns") { "DNS 服务未完成控制台服务角色授权。请用主账号登录百度智能云控制台并开通/访问一次智能云解析 DNS，或为当前子用户授予 DNS 只读权限后重试。".into() }
    else if lower.contains("duplicated") || lower.contains("already exists") { "该规则已存在：百度云不允许重复添加相同规则（协议、端口范围、来源一致即视为重复，备注也参与判重）。改一下描述或端口后重试；若刚提交过，刷新列表就能看到已有规则。".into() }
    else { message }
}
async fn request_with_options(id: i64, host: &str, path: &str, query: BTreeMap<String, String>, method: &str, body: Option<Value>, include_empty: bool) -> Result<(Value, String), String> {
    if crate::account_cloud_type(id)? != "baidu" { return Err("当前账号不是百度智能云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let uri = canonical_uri(path); let query_text = canonical_query(&query, include_empty); let date = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(); let auth_prefix = format!("bce-auth-v1/{access_key_id}/{date}/1800");
    let body_text = body.map(|value| serde_json::to_string(&value).map_err(|error| format!("BCC 请求体序列化失败: {error}"))).transpose()?;
    let content_length = body_text.as_ref().map(|value| value.len().to_string()); let mut signed_values = vec![("host", host), ("x-bce-date", date.as_str())];
    if body_text.is_some() { signed_values.push(("content-type", "application/json")); signed_values.push(("content-length", content_length.as_deref().unwrap_or("0"))); }
    let headers = canonical_headers(&signed_values); let mut signed_names = signed_values.iter().map(|(name, _)| (*name).to_string()).collect::<Vec<_>>(); signed_names.sort(); let signed = signed_names.join(";");
    let canonical = format!("{method}\n{uri}\n{query_text}\n{headers}"); let mut key_mac: Hmac<Sha256> = <Hmac<Sha256> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|error| error.to_string())?; key_mac.update(auth_prefix.as_bytes()); let signing_key = hex::encode(key_mac.finalize().into_bytes()); let mut signature_mac: Hmac<Sha256> = <Hmac<Sha256> as Mac>::new_from_slice(signing_key.as_bytes()).map_err(|error| error.to_string())?; signature_mac.update(canonical.as_bytes()); let authorization = format!("{auth_prefix}/{signed}/{}", hex::encode(signature_mac.finalize().into_bytes()));
    let url = format!("https://{host}{uri}{}", if query_text.is_empty() { String::new() } else { format!("?{query_text}") }); let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(30)))?; let mut request = match method { "PUT" => client.put(url), "POST" => client.post(url), "DELETE" => client.delete(url), _ => client.get(url) }.header("Host", host).header("X-Bce-Date", &date).header("Authorization", authorization);
    if let Some(body) = body_text { request = request.header("Content-Type", "application/json").header("Content-Length", content_length.unwrap_or_default()).body(body); }
    let response = request.send().await.map_err(|error| format!("百度智能云请求失败: {error}"))?; let status = response.status(); let response_body = response.text().await.map_err(|error| format!("百度智能云返回读取失败: {error}"))?; let data: Value = serde_json::from_str(&response_body).unwrap_or_else(|_| json!({"message": response_body}));
    if !status.is_success() { let message = error_message(data.get("message").or_else(|| data.pointer("/error/message")).or_else(|| data.get("code")).and_then(Value::as_str).unwrap_or(&format!("百度智能云 {status}")).to_string()); crate::write_api_log(&access_key_id, host, &format!("{method} {path}"), &json!(query), Some(&data), "失败", Some(&message)); return Err(message); }
    crate::write_api_log(&access_key_id, host, &format!("{method} {path}"), &json!(query), Some(&data), "成功", None); Ok((data, response_body))
}

async fn request(id: i64, host: &str, path: &str, query: BTreeMap<String, String>) -> Result<(Value, String), String> { request_with_options(id, host, path, query, "GET", None, false).await }
async fn pages(id: i64, host: &str, path: &str, keys: &[&str]) -> Result<Vec<Value>, String> { let mut items = Vec::new(); let mut marker = String::new(); for _ in 0..100 { let (data, _) = request(id, host, path, crate::string_params(&[("marker", marker.clone()), ("maxKeys", "1000".into())])).await?; items.extend(keys.iter().flat_map(|key| crate::array_at(&data, &[*key]).into_iter().cloned())); let next = data.get("nextMarker").or_else(|| data.get("NextMarker")).and_then(Value::as_str).unwrap_or("").to_string(); if next.is_empty() || next == marker || data.get("isTruncated").and_then(Value::as_bool) == Some(false) || data.get("IsTruncated").and_then(Value::as_bool) == Some(false) { return Ok(items); } marker = next; } Err("分页超过 100 页，已停止读取".into()) }

fn regions(id: i64) -> Result<Vec<String>, String> {
    let value = crate::account_repository::region_id(&crate::open_db()?, id)?;
    let mut values = value.unwrap_or_else(|| "bj".into()).split(|c: char| c == ',' || c == '，' || c.is_whitespace()).filter(|v| !v.is_empty()).map(String::from).collect::<Vec<_>>();
    if values.is_empty() { values.push("bj".into()); }
    for region in REGIONS { if !values.iter().any(|value| value == region) { values.push(region.into()); } }
    Ok(values)
}

fn instance(item: &Value, region: &str) -> Value {
    let public = item.get("publicIps").or_else(|| item.get("publicIp")).and_then(Value::as_array).and_then(|v| v.first()).cloned().or_else(|| item.get("publicIp").cloned()).unwrap_or(json!(""));
    let private = item.get("internalIps").or_else(|| item.get("privateIps")).and_then(Value::as_array).and_then(|v| v.first()).cloned().or_else(|| item.get("internalIp").cloned()).unwrap_or(json!(""));
    let memory = item.get("memoryCapacityInGB").and_then(|value| value.as_f64().or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))).filter(|value| value.is_finite() && *value > 0.0);
    let os = ["osName", "osVersion"].iter().filter_map(|key| item.get(key).and_then(Value::as_str)).filter(|value| !value.is_empty()).collect::<Vec<_>>().join(" ");
    let nic_ips = crate::array_at(item, &["nicInfo", "ips"]);
    let primary_ip = nic_ips.iter().find(|ip| ip.get("primary").is_some_and(|value| value == true || value == "true"));
    let eip_bandwidth = primary_ip.and_then(|ip| ip.get("eipSize")).and_then(|value| value.as_f64().or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))).filter(|value| value.is_finite() && *value > 0.0);
    let disks = crate::array_at(item, &["volumes"]).into_iter().map(|disk| json!({
        "DiskId": disk.get("volumeId"), "DiskName": if disk.get("isSystemVolume").and_then(Value::as_bool) == Some(true) { "系统盘" } else { "数据盘" },
        "Size": disk.get("diskSizeInGB"), "Category": disk.get("storageType").or_else(|| disk.get("type")), "Status": disk.get("status")
    })).collect::<Vec<_>>();
    json!({"InstanceId": item.get("id").or_else(|| item.get("instanceId")), "InstanceName": item.get("name").or_else(|| item.get("instanceName")).or_else(|| item.get("id")),
        "InstanceStatus": item.get("status"), "Status": item.get("status"), "PublicIpAddress": public, "PrivateIpAddress": private,
        "Cpu": item.get("cpuCount"), "Memory": memory.map(|value| value * 1024.0), "MemoryInGB": memory,
        "InstanceType": item.get("spec").or_else(|| item.get("instanceType")), "VpcId": item.get("vpcId"), "ZoneId": item.get("zoneName"),
        "InternetMaxBandwidthOut": eip_bandwidth.map(|value| json!(value)).or_else(|| item.get("networkCapacityInMbps").cloned()),
        "OSName": if os.is_empty() { item.get("imageName").cloned().unwrap_or(Value::Null) } else { json!(os) },
        "ImageId": item.get("imageId"), "CreationTime": item.get("createTime"), "ExpiredTime": item.get("expireTime"),
        "PaymentTiming": item.get("paymentTiming"), "Disks": disks, "_detail_error": item.get("_detail_error"), "_region_id": region, "_raw": item})
}

async fn instance_with_details(id: i64, host: &str, item: Value, region: &str) -> Value {
    let instance_id = item.get("id").or_else(|| item.get("instanceId")).and_then(Value::as_str).unwrap_or("");
    // Encode path segments through canonical_uri; reject separators from provider responses.
    if instance_id.is_empty() || !instance_id.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_') {
        return instance(&item, region);
    }
    let mut merged = item.clone();
    match request(id, host, &format!("/v2/instance/{instance_id}"), BTreeMap::new()).await {
        Ok((data, _)) => {
            if let (Some(target), Some(detail)) = (merged.as_object_mut(), data.get("instance").and_then(Value::as_object)) {
                target.extend(detail.clone());
            } else { merged["_detail_error"] = json!("实例详情返回不完整，请重新拉取"); }
        }
        Err(_) => { merged["_detail_error"] = json!("实例详情读取失败，请检查权限或稍后重试"); }
    }
    instance(&merged, region)
}
fn rds(item: &Value, region: &str) -> Value { json!({"DBInstanceId": item.get("instanceId").or_else(|| item.get("id")), "DBInstanceDescription": item.get("instanceName").or_else(|| item.get("name")).or_else(|| item.get("instanceId")), "DBInstanceStatus": item.get("status"), "DBInstanceClass": item.get("instanceClass").or_else(|| item.get("instanceType")), "DBInstanceStorage": item.get("volumeCapacity").or_else(|| item.get("capacity")).unwrap_or(&json!(0)), "ConnectionString": item.get("endpoint").or_else(|| item.get("vip")), "Port": item.get("port"), "Engine": item.get("engine").or_else(|| item.get("engineType")), "EngineVersion": item.get("engineVersion"), "CreateTime": item.get("createTime"), "_region_id": region, "_raw": item}) }
fn redis(item: &Value, region: &str) -> Value { json!({"InstanceId": item.get("instanceId").or_else(|| item.get("id")), "InstanceName": item.get("instanceName").or_else(|| item.get("name")).or_else(|| item.get("instanceId")), "InstanceStatus": item.get("instanceStatus").or_else(|| item.get("status")), "InstanceType": item.get("engine").unwrap_or(&json!("Redis")), "InstanceClass": item.get("instanceClass").or_else(|| item.get("nodeType")), "Capacity": item.get("capacity").or_else(|| item.get("memorySize")).unwrap_or(&json!(0)), "ConnectionDomain": item.get("domain").or_else(|| item.get("endpoint")).or_else(|| item.get("vip")), "Port": item.get("port"), "EngineVersion": item.get("engineVersion"), "NetworkType": item.get("vnetIp").or_else(|| item.get("vpcId")), "CreateTime": item.get("instanceCreateTime"), "_region_id": region, "_raw": item}) }
fn zone(item: &Value) -> Value { json!({"DomainName": item.get("domain").or_else(|| item.get("name")).or_else(|| item.get("zoneName")), "DomainStatus": item.get("status").unwrap_or(&json!("ACTIVE")), "ZoneId": item.get("id").or_else(|| item.get("domainId")).or_else(|| item.get("domain")), "RecordCount": item.get("recordCount").or_else(|| item.get("recordNum")).unwrap_or(&json!(0)), "RegistrationDate": item.get("createTime"), "_region_id": "global", "_baidu_public_zone": true, "_raw": item}) }
fn bucket(item: &Value) -> Value { let name = item.get("name").or_else(|| item.get("bucketName")).and_then(Value::as_str).unwrap_or(""); let region = item.get("location").or_else(|| item.get("region")).and_then(Value::as_str).unwrap_or("bj"); json!({"Name": name, "BucketName": name, "Location": region, "CreationDate": item.get("creationDate").or_else(|| item.get("createTime")), "StorageClass": item.get("storageClass").unwrap_or(&json!("STANDARD")), "Acl": item.get("acl").unwrap_or(&json!("private")), "ExtranetEndpoint": if name.is_empty() { "-".into() } else { format!("{name}.{region}.bcebos.com") }, "IntranetEndpoint": "-", "_region_id": region, "_raw": item}) }

pub(crate) async fn resource_items(id: i64, resource_type: &str) -> ResourceResponse {
    let now = Utc::now().timestamp_millis(); let regions = match regions(id) { Ok(v) => v, Err(e) => return ResourceResponse { resource_type: resource_type.into(), items: vec![], errors: vec![e], fetched_at: now } }; let mut items = Vec::new(); let mut errors = Vec::new();
    if resource_type == "domain" { match pages(id, "dns.baidubce.com", "/v1/dns/zone", &["zones"]).await { Ok(v) => items.extend(v.into_iter().map(|item| zone(&item))), Err(e) => errors.push(e) }; return ResourceResponse { resource_type: resource_type.into(), items, errors, fetched_at: now }; }
    if resource_type == "oss" { match request(id, "bj.bcebos.com", "/", BTreeMap::new()).await { Ok((data, body)) => { let values = if crate::array_at(&data, &["buckets"]).is_empty() { crate::xml_blocks(&body, "Bucket").into_iter().map(|block| json!({"name": crate::xml_text(&block, "Name"), "location": crate::xml_text(&block, "Location"), "creationDate": crate::xml_text(&block, "CreationDate")})).collect::<Vec<_>>() } else { crate::array_at(&data, &["buckets"]).into_iter().cloned().collect() }; items.extend(values.into_iter().map(|item| bucket(&item)).filter(|item| item.get("Name").and_then(Value::as_str).is_some_and(|v| !v.is_empty()))); }, Err(e) => errors.push(e) }; return ResourceResponse { resource_type: resource_type.into(), items, errors, fetched_at: now }; }
    let service = match resource_type { "ecs" => Some(("bcc", "/v2/instance", vec!["instances", "instanceList"])), "rds" => Some(("rds", "/v1/instance", vec!["instances", "instanceList"])), "redis" => Some(("redis", "/v2/instance", vec!["instances", "instanceList"])), _ => None };
    let Some((service, path, keys)) = service else { return ResourceResponse { resource_type: resource_type.into(), items, errors: vec![format!("百度智能云暂未接入 {resource_type} 资源")], fetched_at: now }; };
    for region in regions { match pages(id, &format!("{service}.{region}.baidubce.com"), path, &keys).await { Ok(values) => for item in values { items.push(match resource_type { "ecs" => instance_with_details(id, &format!("bcc.{region}.baidubce.com"), item, &region).await, "rds" => rds(&item, &region), "redis" => redis(&item, &region), _ => item }); }, Err(e) => errors.push(format!("{region}: {e}")) } }
    ResourceResponse { resource_type: resource_type.into(), items, errors, fetched_at: now }
}

pub(crate) async fn finance_snapshot(id: i64) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "baidu" { return Err("当前账号不是百度智能云账号".into()); }
    let (access_key_id, _) = crate::account_credentials(id)?;
    let mut payload = crate::cloud::finance::base("baidu");
    crate::cloud::finance::set_cloud_identity(&mut payload, Some(access_key_id.clone()), Some("百度智能云账号"));
    match request_with_options(id, "billing.baidubce.com", "/v1/finance/cash/balance", BTreeMap::new(), "POST", None, false).await {
        Ok((data, _)) => match crate::cloud::finance::number(data.get("cashBalance")) {
            Some(balance) => {
                crate::cloud::finance::set_balance_ok(&mut payload, Some(balance), Some(balance), None);
                payload["currency"] = json!("CNY");
            }
            None => crate::cloud::finance::set_balance_error(&mut payload, "余额接口未返回 cashBalance"),
        },
        Err(error) => crate::cloud::finance::set_balance_error(&mut payload, &error),
    }
    let cycle = Utc::now().format("%Y-%m").to_string();
    match request(id, "billing.baidubce.com", "/v1/bill/month/summary", crate::string_params(&[("billMonth", cycle)])).await {
        Ok((data, _)) => {
            match data.get("data").or_else(|| data.get("billSummaryList")) {
                Some(Value::Array(items)) => {
                    let mut consume = 0.0;
                    let mut bill = 0.0;
                    let mut saw_amount = false;
                    for item in items {
                        let cash = crate::cloud::finance::number(item.get("cash"));
                        let credit = crate::cloud::finance::number(item.get("creditCost"));
                        let coupon = crate::cloud::finance::number(item.get("couponPrice"));
                        let origin = crate::cloud::finance::number(item.get("originPrice"));
                        if cash.is_some() || credit.is_some() || coupon.is_some() || origin.is_some() {
                            saw_amount = true;
                        }
                        let item_consume = cash.unwrap_or(0.0) + credit.unwrap_or(0.0) + coupon.unwrap_or(0.0);
                        consume += item_consume;
                        bill += origin.unwrap_or(item_consume);
                    }
                    if saw_amount || items.is_empty() {
                        crate::cloud::finance::set_consume_ok(&mut payload, Some(consume), Some(bill));
                    } else {
                        crate::cloud::finance::set_consume_error(&mut payload, "账单接口未返回费用字段");
                    }
                }
                Some(Value::Object(info)) => {
                    let cash = crate::cloud::finance::number(info.get("cash"));
                    let credit = crate::cloud::finance::number(info.get("creditCost"));
                    let coupon = crate::cloud::finance::number(info.get("couponPrice"));
                    let origin = crate::cloud::finance::number(info.get("originPrice"));
                    if cash.is_none() && credit.is_none() && coupon.is_none() && origin.is_none() {
                        crate::cloud::finance::set_consume_error(&mut payload, "账单接口未返回费用字段");
                    } else {
                        let consume = cash.unwrap_or(0.0) + credit.unwrap_or(0.0) + coupon.unwrap_or(0.0);
                        crate::cloud::finance::set_consume_ok(&mut payload, Some(consume), Some(origin.unwrap_or(consume)));
                    }
                }
                _ => crate::cloud::finance::set_consume_error(&mut payload, "账单接口返回格式不兼容"),
            }
        }
        Err(error) => crate::cloud::finance::set_consume_error(&mut payload, &error),
    }
    Ok(payload)
}

pub(crate) async fn verify_baidu_account(id: i64) -> Result<Value, String> { verify_account(id).await }

pub(crate) async fn verify_account(id: i64) -> Result<Value, String> { let regions = regions(id)?; let first = regions.first().cloned().unwrap_or_else(|| "bj".into()); pages(id, &format!("bcc.{first}.baidubce.com"), "/v2/instance", &["instances", "instanceList"]).await?; Ok(json!({"provider":"baidu","verified":true,"region_count":regions.len(),"regions":regions,"default_region":first})) }

pub(crate) async fn instance_action(id: i64, region_id: &str, instance_id: &str, action: &str, force_stop: bool) -> Result<Value, String> {
    if region_id.trim().is_empty() || instance_id.trim().is_empty() { return Err("缺少服务器地域或实例 ID".into()); }
    let host = format!("bcc.{region_id}.baidubce.com"); let path = format!("/v2/instance/{instance_id}");
    if action == "status" { let (data, _) = request(id, &host, &path, BTreeMap::new()).await?; let instance = data.get("instance").unwrap_or(&data); return Ok(json!({"status": instance.get("status").and_then(Value::as_str).unwrap_or("Unknown")})); }
    if !["start", "stop", "reboot"].contains(&action) { return Err("不支持的 BCC 服务器操作".into()); }
    let mut query = BTreeMap::new(); query.insert(action.to_string(), String::new()); let body = if force_stop && (action == "stop" || action == "reboot") { Some(json!({"forceStop": true})) } else { None };
    let (data, _) = request_with_options(id, &host, &path, query, "PUT", body, true).await?; Ok(data)
}

/// 百度云普通安全组：protocol 仅支持 tcp / udp / icmp，空值代表 all。
fn security_group_protocol(value: &str) -> String {
    let value = value.trim().to_ascii_lowercase();
    if value.is_empty() { "all".into() } else { value }
}

/// ICMP 与 ALL 不按端口控制，百度云以空 portRange 表示全部端口；TCP/UDP 的空 portRange 表示 1-65535。
fn security_group_port_range(protocol: &str, ports: &str) -> Result<String, String> {
    if matches!(protocol, "icmp" | "all") {
        return match ports.trim().to_ascii_lowercase().as_str() {
            "" | "-1/-1" | "all" | "1/65535" | "1-65535" => Ok(String::new()),
            _ => Err("ICMP 与 ALL 协议不按端口控制，请勿指定端口范围".into()),
        };
    }
    if matches!(ports.trim().to_ascii_lowercase().as_str(), "-1/-1" | "all" | "") { return Ok("1-65535".into()); }
    let (start_text, end_text, extra) = match ports.trim().split_once('/') { Some(value) => (value.0, value.1, false), None => (ports.trim(), "", true) };
    if extra { return Err("端口范围格式无效，请使用 80/80 或 8000/9000".into()); }
    let start = start_text.parse::<u16>().map_err(|_| "端口范围格式无效，请使用 80/80 或 8000/9000".to_string())?;
    let end = end_text.parse::<u16>().map_err(|_| "端口范围格式无效，请使用 80/80 或 8000/9000".to_string())?;
    if start == 0 || end < start { return Err("端口范围必须在 1 到 65535 之间".into()); }
    Ok(format!("{start}-{end}"))
}

/// 百度云把“全部地址”返回为 all，统一换成 0.0.0.0/0，避免表单校验与改前比对失败。
fn security_group_source(value: &str) -> String {
    let value = value.trim();
    if value.eq_ignore_ascii_case("all") { "0.0.0.0/0".into() } else { value.to_string() }
}

fn security_group_source_check(source: &str) -> Result<(), String> {
    if source.is_empty() { return Err("来源地址不能为空".into()); }
    if let Some(id) = source.strip_prefix("sg-") {
        if id.is_empty() || source.len() > 128 || !id.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_') { return Err("来源安全组 ID 无效".into()); }
        return Ok(());
    }
    if source.starts_with("pl-") { return Err("百度云普通安全组不支持前缀列表引用".into()); }
    let (ip, mask) = source.split_once('/').ok_or("来源地址必须是 IPv4 CIDR，例如 0.0.0.0/0")?;
    let address = ip.parse::<std::net::IpAddr>().map_err(|_| "来源地址必须是有效的 CIDR".to_string())?;
    if !address.is_ipv4() { return Err("百度云普通安全组暂不支持 IPv6 来源".into()); }
    if mask.parse::<u8>().map_err(|_| "来源地址必须是有效的 CIDR".to_string())? > 32 { return Err("来源地址必须是有效的 CIDR".into()); }
    Ok(())
}

fn security_group_rule_body(protocol: &str, port_range: &str, source: &str, description: &str) -> Value {
    let mut rule = json!({"direction":"ingress","ethertype":"IPv4","portRange":port_range});
    if protocol != "all" { rule["protocol"] = json!(protocol); }
    if source.starts_with("sg-") { rule["sourceGroupId"] = json!(source); } else { rule["sourceIp"] = json!(source); }
    if !description.is_empty() { rule["remark"] = json!(description); }
    rule
}

/// 修改接口只接受规则自身字段，避免回传 direction / ethertype 这类不可变字段。
fn security_group_rule_patch(rule_id: &str, protocol: &str, port_range: &str, source: &str, description: &str) -> Value {
    let mut body = json!({"securityGroupRuleId": rule_id, "portRange": port_range, "remark": description});
    if protocol != "all" { body["protocol"] = json!(protocol); }
    if source.starts_with("sg-") { body["sourceGroupId"] = json!(source); } else { body["sourceIp"] = json!(source); }
    body
}

fn security_group_rule_input(ip_protocol: String, port_range: String, source_cidr_ip: String, description: Option<String>) -> Result<Value, String> {
    let fields = json!({"protocol": ip_protocol, "ports": port_range, "source": source_cidr_ip, "description": description.unwrap_or_default()});
    let (ports, source, protocol, description) = security_group_rule_fields(&fields)?;
    Ok(security_group_rule_body(&protocol, &ports, &source, &description))
}

fn security_group_port(port_range: &str) -> String { let value = port_range.trim(); if value.is_empty() { return "-1/-1".into(); } if let Some((start, end)) = value.split_once('-') { format!("{start}/{end}") } else { format!("{value}/{value}") } }

pub(crate) async fn list_security_groups(id: i64, region_id: &str, instance_id: &str, security_group_id: Option<String>) -> Result<Value, String> {
    if region_id.trim().is_empty() || instance_id.trim().is_empty() { return Err("缺少服务器地域或实例 ID".into()); }
    let host = format!("bcc.{region_id}.baidubce.com"); let (result, _) = request(id, &host, "/v2/securityGroup", crate::string_params(&[("instanceId", instance_id.to_string()), ("maxKeys", "1000".into())])).await?;
    let groups = crate::array_at(&result, &["securityGroups"]).into_iter().map(|group| json!({"SecurityGroupId":group.get("id").cloned().unwrap_or(json!("")),"SecurityGroupName":group.get("name").cloned().unwrap_or(json!("")),"Description":group.get("desc").cloned().unwrap_or(json!("")),"VpcId":group.get("vpcId").cloned().unwrap_or(json!("")),"NicType":""})).collect::<Vec<_>>();
    let selected = security_group_id.filter(|value| groups.iter().any(|group| group.get("SecurityGroupId").and_then(Value::as_str) == Some(value.as_str()))).or_else(|| groups.first().and_then(|group| group.get("SecurityGroupId")).and_then(Value::as_str).map(String::from)).unwrap_or_default();
    if selected.is_empty() { return Ok(json!({"groups":groups,"selectedSecurityGroupId":"","rules":[]})); }
    let (detail, _) = request(id, &host, &format!("/v2/securityGroup/{selected}"), BTreeMap::new()).await?;
    let rules = crate::array_at(&detail, &["rules"]).into_iter().filter(|rule| rule.get("direction").and_then(Value::as_str).is_some_and(|direction| direction.eq_ignore_ascii_case("ingress"))).map(|rule| json!({"Direction":rule.get("direction").cloned().unwrap_or(json!("ingress")),"IpProtocol":security_group_protocol(rule.get("protocol").and_then(Value::as_str).unwrap_or("")),"PortRange":security_group_port(rule.get("portRange").and_then(Value::as_str).unwrap_or("")),"SourceCidrIp":security_group_source(rule.get("sourceIp").and_then(Value::as_str).unwrap_or("")),"SourceGroupId":rule.get("sourceGroupId").cloned().unwrap_or(json!("")),"Policy":"accept","Description":rule.get("remark").cloned().unwrap_or(json!("")),"UpdateTime":rule.get("updatedTime").cloned().unwrap_or(json!("")),"NicType":"","SecurityGroupRuleId":rule.get("securityGroupRuleId").or_else(|| rule.get("ruleId")).or_else(|| rule.get("id")).cloned().unwrap_or(json!(""))})).collect::<Vec<_>>();
    Ok(json!({"groups":groups,"selectedSecurityGroupId":selected,"rules":rules,"sgVersion":detail.get("sgVersion").cloned().unwrap_or(Value::Null)}))
}

pub(crate) async fn authorize_security_group_rule(id: i64, region_id: &str, security_group_id: &str, ip_protocol: String, port_range: String, source_cidr_ip: String, description: Option<String>, sg_version: Option<i64>) -> Result<String, String> {
    if region_id.trim().is_empty() || security_group_id.trim().is_empty() { return Err("缺少安全组地域或安全组 ID".into()); }
    let mut query = crate::string_params(&[("authorizeRule", String::new()), ("clientToken", uuid::Uuid::new_v4().to_string())]); if let Some(version) = sg_version { query.insert("sgVersion".into(), version.to_string()); }
    let host = format!("bcc.{region_id}.baidubce.com"); let (result, _) = request_with_options(id, &host, &format!("/v2/securityGroup/{security_group_id}"), query, "PUT", Some(json!({"rule":security_group_rule_input(ip_protocol, port_range, source_cidr_ip, description)?})), true).await?;
    Ok(result.get("requestId").or_else(|| result.get("RequestId")).and_then(Value::as_str).unwrap_or_default().to_string())
}

pub(crate) async fn revoke_security_group_rule(id: i64, region_id: &str, _security_group_id: &str, rule_id: Option<String>, sg_version: Option<i64>) -> Result<String, String> {
    if region_id.trim().is_empty() { return Err("缺少安全组地域".into()); } let rule_id = rule_id.filter(|value| !value.trim().is_empty()).ok_or("缺少百度云安全组规则 ID")?;
    let mut query = crate::string_params(&[("clientToken", uuid::Uuid::new_v4().to_string())]); if let Some(version) = sg_version { query.insert("sgVersion".into(), version.to_string()); }
    let host = format!("bcc.{region_id}.baidubce.com"); let (result, _) = request_with_options(id, &host, &format!("/v2/securityGroup/rule/{rule_id}"), query, "DELETE", None, false).await?;
    Ok(result.get("requestId").or_else(|| result.get("RequestId")).and_then(Value::as_str).unwrap_or_default().to_string())
}

fn security_group_rule_fields(fields: &Value) -> Result<(String, String, String, String), String> {
    let protocol = security_group_protocol(fields.get("protocol").and_then(Value::as_str).unwrap_or(""));
    if !matches!(protocol.as_str(), "tcp" | "udp" | "icmp" | "all") { return Err("百度云安全组协议仅支持 TCP、UDP、ICMP 或 ALL".into()); }
    let ports = security_group_port_range(&protocol, fields.get("ports").and_then(Value::as_str).unwrap_or(""))?;
    let source = security_group_source(fields.get("source").and_then(Value::as_str).unwrap_or(""));
    security_group_source_check(&source)?;
    let description = fields.get("description").and_then(Value::as_str).unwrap_or("").trim();
    if description.chars().count() > 80 || description.chars().any(char::is_control) { return Err("安全组规则描述无效".into()); }
    Ok((ports, source, protocol, description.to_string()))
}

pub(crate) async fn modify_security_group_rule(id: i64, region_id: &str, security_group_id: &str, rule_id: &str, original: Value, updated: Value, sg_version: Option<i64>) -> Result<String, String> {
    if region_id.trim().is_empty() || security_group_id.trim().is_empty() { return Err("缺少安全组地域或安全组 ID".into()); }
    if rule_id.is_empty() || rule_id.len() > 128 || !rule_id.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_') { return Err("百度云安全组规则 ID 无效".into()); }
    let (ports, source, protocol, description) = security_group_rule_fields(&updated)?;
    let host = format!("bcc.{region_id}.baidubce.com");
    // Re-read before writing: a stale editor must not overwrite a rule changed elsewhere.
    let (detail, _) = request(id, &host, &format!("/v2/securityGroup/{security_group_id}"), BTreeMap::new()).await?;
    let current = crate::array_at(&detail, &["rules"]).into_iter().find(|rule| rule.get("securityGroupRuleId").or_else(|| rule.get("ruleId")).or_else(|| rule.get("id")).and_then(Value::as_str) == Some(rule_id)).ok_or("安全组规则不存在，请刷新后重试")?;
    let current_source = { let ip = security_group_source(current.get("sourceIp").and_then(Value::as_str).unwrap_or("")); if ip.is_empty() { current.get("sourceGroupId").and_then(Value::as_str).unwrap_or("").trim().to_string() } else { ip } };
    let current_fields = json!({
        "protocol": current.get("protocol").cloned().unwrap_or(Value::Null),
        "ports": security_group_port(current.get("portRange").and_then(Value::as_str).unwrap_or("")),
        "source": current_source,
        "description": current.get("remark").cloned().unwrap_or(Value::Null),
    });
    if security_group_rule_fields(&original)? != security_group_rule_fields(&current_fields)? { return Err("安全组规则已被修改，请刷新后重试".into()); }
    let mut query = crate::string_params(&[("clientToken", uuid::Uuid::new_v4().to_string())]); if let Some(version) = sg_version { query.insert("sgVersion".into(), version.to_string()); }
    let body = security_group_rule_patch(rule_id, &protocol, &ports, &source, &description);
    let (result, _) = request_with_options(id, &host, "/v2/securityGroup/rule/update", query, "PUT", Some(body), true).await?;
    Ok(result.get("requestId").or_else(|| result.get("RequestId")).and_then(Value::as_str).unwrap_or_default().to_string())
}

#[cfg(test)]
mod bcc_asset_tests {
    use super::*;
    #[test]
    fn maps_configuration_dates_os_and_disks() {
        let result = instance(&json!({"id":"i-fixture", "cpuCount":2, "memoryCapacityInGB":2,
            "spec":"bcc.g5.c2m2", "osName":"Ubuntu", "osVersion":"22.04", "imageId":"m-fixture",
            "networkCapacityInMbps":5, "createTime":"2026-01-01T00:00:00Z", "expireTime":"2027-01-01T00:00:00Z",
            "volumes":[{"volumeId":"v-fixture", "isSystemVolume":true, "diskSizeInGB":40}]}), "bd");
        assert_eq!(result["Cpu"], 2);
        assert_eq!(result["Memory"], 2048.0);
        assert_eq!(result["MemoryInGB"], 2.0);
        assert_eq!(result["InternetMaxBandwidthOut"], 5);
        assert_eq!(result["OSName"], "Ubuntu 22.04");
        assert_eq!(result["CreationTime"], "2026-01-01T00:00:00Z");
        assert_eq!(result["ExpiredTime"], "2027-01-01T00:00:00Z");
        assert_eq!(result["Disks"][0]["Size"], 40);
        assert_eq!(result["Disks"][0]["DiskName"], "系统盘");
    }
    #[test]
    fn preserves_unknown_fields_and_eip_bandwidth() {
        let missing = instance(&json!({"id":"i-fixture"}), "bd");
        assert!(missing["Memory"].is_null());
        assert!(missing["InternetMaxBandwidthOut"].is_null());
        assert!(missing["OSName"].is_null());
        let eip = instance(&json!({"networkCapacityInMbps":0, "nicInfo":{"ips":[{"primary":"true", "eipSize":"10"}]}}), "bd");
        assert_eq!(eip["InternetMaxBandwidthOut"], 10.0);
    }
}

#[cfg(test)]
mod security_group_rule_tests {
    use super::{error_message, security_group_rule_fields, security_group_source};
    use serde_json::json;

    #[test]
    fn translates_duplicate_rule_errors() {
        let message = error_message("Security group rule is duplicated.".into());
        assert!(message.contains("该规则已存在"));
        assert_eq!(error_message("InvalidAccessKeyId".into()), "InvalidAccessKeyId");
    }

    #[test]
    fn normalizes_modifiable_rule_fields() {
        let fields = security_group_rule_fields(&json!({"protocol":"TCP","ports":"8080/8080","source":"192.0.2.0/24","description":"web"})).unwrap();
        assert_eq!(fields, ("8080-8080".into(), "192.0.2.0/24".into(), "tcp".into(), "web".into()));
    }

    #[test]
    fn accepts_icmp_all_and_group_references() {
        assert_eq!(security_group_rule_fields(&json!({"protocol":"icmp","ports":"-1/-1","source":"192.0.2.0/24"})).unwrap(), ("".into(), "192.0.2.0/24".into(), "icmp".into(), "".into()));
        assert_eq!(security_group_rule_fields(&json!({"protocol":"","ports":"-1/-1","source":"0.0.0.0/0"})).unwrap(), ("".into(), "0.0.0.0/0".into(), "all".into(), "".into()));
        assert_eq!(security_group_rule_fields(&json!({"protocol":"tcp","ports":"22/22","source":"sg-abc123"})).unwrap(), ("22-22".into(), "sg-abc123".into(), "tcp".into(), "".into()));
        assert_eq!(security_group_source("all"), "0.0.0.0/0");
    }

    #[test]
    fn rejects_unsupported_baidu_rule_fields() {
        assert!(security_group_rule_fields(&json!({"protocol":"gre","ports":"-1/-1","source":"192.0.2.0/24"})).is_err());
        assert!(security_group_rule_fields(&json!({"protocol":"icmpv6","ports":"-1/-1","source":"0.0.0.0/0"})).is_err());
        assert!(security_group_rule_fields(&json!({"protocol":"icmp","ports":"8080/8080","source":"192.0.2.0/24"})).is_err());
        assert!(security_group_rule_fields(&json!({"protocol":"tcp","ports":"8080","source":"192.0.2.0/24"})).is_err());
        assert!(security_group_rule_fields(&json!({"protocol":"tcp","ports":"8080/8080","source":"2001:db8::/64"})).is_err());
        assert!(security_group_rule_fields(&json!({"protocol":"tcp","ports":"22/22","source":"pl-abc123"})).is_err());
    }
}
