use serde_json::{json, Value};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use chrono::Utc;
use reqwest::Method;
use std::{collections::BTreeMap, future::Future, path::Path};
use uuid::Uuid;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};

pub(crate) fn sign(key: &[u8], value: &str) -> Result<Vec<u8>, String> {
    let mut mac: Hmac<Sha256> = <Hmac<Sha256> as Mac>::new_from_slice(key).map_err(|error| error.to_string())?;
    mac.update(value.as_bytes());
    Ok(mac.finalize().into_bytes().to_vec())
}

pub(crate) fn total(data: &Value) -> Option<usize> {
    ["totalCount", "total", "totalNum", "totalSize"].into_iter().filter_map(|key| data.get(key)).find_map(|value| value.as_u64().map(|value| value as usize).or_else(|| value.as_str()?.parse::<usize>().ok()))
        .or_else(|| data.get("pageInfo").or_else(|| data.get("page")).and_then(|page| page.get("total")).and_then(|value| value.as_u64().map(|value| value as usize).or_else(|| value.as_str()?.parse::<usize>().ok())))
}

pub(crate) async fn pages<F, Fut>(mut fetch_page: F, path: &[&str], page_size: usize) -> Result<Vec<Value>, String>
where F: FnMut(usize) -> Fut, Fut: Future<Output = Result<Value, String>> {
    let mut items = Vec::new();
    for page in 1..=100 {
        let data = fetch_page(page).await?;
        let current = crate::array_at(&data, path).into_iter().cloned().collect::<Vec<_>>();
        let count = current.len(); items.extend(current);
        if count == 0 || count < page_size || total(&data).is_some_and(|value| items.len() >= value) { return Ok(items); }
    }
    Err("分页超过 100 页，已停止读取".into())
}

pub(crate) async fn request(endpoint: &str, method: Method, path: &str, payload: Option<Value>, query: BTreeMap<String, String>, access_key_id: &str, access_key_secret: &str) -> Result<Value, String> {
    request_with_headers(endpoint, method, path, payload, query, BTreeMap::new(), access_key_id, access_key_secret).await
}

pub(crate) async fn request_with_headers(endpoint: &str, method: Method, path: &str, payload: Option<Value>, query: BTreeMap<String, String>, extra_headers: BTreeMap<String, String>, access_key_id: &str, access_key_secret: &str) -> Result<Value, String> {
    let query_log = query.clone();
    let query = query.into_iter().map(|(key, value)| format!("{}={}", crate::rpc_encode(&key), crate::rpc_encode(&value))).collect::<Vec<_>>().join("&");
    let body = match payload.as_ref() { Some(value) => serde_json::to_string(value).map_err(|error| format!("天翼云请求序列化失败: {error}"))?, None => String::new() };
    let datetime = Utc::now().format("%Y%m%dT%H%M%SZ").to_string(); let request_id = Uuid::new_v4().to_string(); let payload_hash = format!("{:x}", Sha256::digest(body.as_bytes()));
    let string_to_sign = format!("ctyun-eop-request-id:{request_id}\neop-date:{datetime}\n\n{query}\n{payload_hash}");
    let date_key = sign(access_key_secret.as_bytes(), &datetime)?; let ak_key = sign(&date_key, access_key_id)?; let signing_key = sign(&ak_key, &datetime[..8])?; let signature = B64.encode(sign(&signing_key, &string_to_sign)?);
    let authorization = format!("{access_key_id} Headers=ctyun-eop-request-id;eop-date Signature={signature}");
    let url = format!("https://{endpoint}{path}{}", if query.is_empty() { String::new() } else { format!("?{query}") });
    let client = crate::core::network::http_client_for_access_key_with(access_key_id, |b| b.timeout(std::time::Duration::from_secs(25)))?;
    let mut request = client.request(method, url).header("ctyun-eop-request-id", request_id).header("Eop-date", datetime).header("Eop-Authorization", authorization);
    for (key, value) in extra_headers { request = request.header(key, value); }
    if !body.is_empty() { request = request.header("Content-Type", "application/json").body(body); }
    let response = request.send().await.map_err(|error| format!("天翼云请求失败: {error}"))?; let status = response.status(); let text = response.text().await.map_err(|error| format!("天翼云返回读取失败: {error}"))?; let data: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({"message": text}));
    let code = data.get("code").or_else(|| data.get("statusCode")).and_then(|value| match value { Value::String(value) => Some(value.clone()), Value::Number(value) => Some(value.to_string()), _ => None }).unwrap_or_default();
    let code_ok = code.is_empty() || code.eq_ignore_ascii_case("success") || code.eq_ignore_ascii_case("core.ok") || matches!(code.as_str(), "0" | "200" | "800");
    let log_params = payload.as_ref().cloned().unwrap_or_else(|| json!(query_log));
    if !status.is_success() || !code_ok { let message = data.get("message").or_else(|| data.get("msg")).or_else(|| data.pointer("/error/message")).and_then(Value::as_str).unwrap_or_else(|| if code.is_empty() { "天翼云 API 返回错误" } else { &code }); crate::write_api_log(access_key_id, endpoint, path, &log_params, Some(&data), "失败", Some(message)); return Err(message.into()); }
    crate::write_api_log(access_key_id, endpoint, path, &log_params, Some(&data), "成功", None);
    Ok(data.get("returnObj").or_else(|| data.get("result")).cloned().unwrap_or(data))
}

pub(crate) fn instance(item: &Value, region: &str) -> Value {
    let mut value = item.clone();
    if let Value::Object(ref mut target) = value {
        let instance_id = item.get("InstanceID").or_else(|| item.get("instanceID")).or_else(|| item.get("ResourceID")).or_else(|| item.get("resourceID")).cloned().unwrap_or(json!(""));
        let non_empty = |v: &Value| v.as_str().map(|s| !s.trim().is_empty()).unwrap_or(false);
        let name = ["DisplayName", "displayName", "InstanceName", "instanceName"]
            .into_iter()
            .filter_map(|key| item.get(key))
            .find(|v| non_empty(v))
            .cloned()
            .unwrap_or(instance_id.clone());
        let direct_bw = ["bandwidth", "bandWidth", "Bandwidth", "internetMaxBandwidthOut", "InternetMaxBandwidthOut"]
            .into_iter()
            .filter_map(|key| item.get(key))
            .find_map(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).or_else(|| v.as_str()?.trim().parse::<f64>().ok().map(|f| f as i64)))
            .filter(|bw| *bw > 0);
        let status = item.get("InstanceStatus").or_else(|| item.get("instanceStatus")).or_else(|| item.get("State")).or_else(|| item.get("state")).cloned().unwrap_or(json!(""));
        let flavor = item.get("flavor");
        let cpu = flavor.and_then(|f| f.get("flavorCPU")).or_else(|| item.get("cpu")).or_else(|| item.get("Cpu"));
        let memory = flavor.and_then(|f| f.get("flavorRAM")).or_else(|| item.get("memory")).or_else(|| item.get("Memory"));
        let os_name = item.pointer("/image/imageName").or_else(|| item.get("osName")).or_else(|| item.get("OSName")).or_else(|| item.get("osType")).cloned().unwrap_or(json!(""));
        let flavor_name = item.get("InstanceType").or_else(|| item.get("instanceType")).or_else(|| item.get("FlavorName")).or_else(|| item.get("flavorName")).or_else(|| flavor.and_then(|f| f.get("flavorName"))).cloned().unwrap_or(json!(""));
        let created_time = item.get("CreationTime").or_else(|| item.get("createdTime")).cloned().unwrap_or(json!(""));
        let expired_time = item.get("ExpiredTime").or_else(|| item.get("expiredTime")).cloned().unwrap_or(Value::Null);
        let on_demand = item.get("onDemand").and_then(Value::as_bool).unwrap_or(false);
        let vpc_name = item.get("addresses").and_then(Value::as_array)
            .and_then(|addrs| addrs.iter().find_map(|addr| addr.get("vpcName").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())))
            .map(|s| json!(s));
        let subnet_id = item.get("subnetIDList").and_then(Value::as_array)
            .and_then(|list| list.first().and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()))
            .or_else(|| item.get("networkCardList").and_then(Value::as_array).and_then(|nics| nics.first().and_then(|nic| nic.get("subnetID").and_then(Value::as_str)).map(str::trim).filter(|s| !s.is_empty())))
            .map(|s| json!(s));
        target.insert("InstanceId".into(), instance_id); target.insert("InstanceName".into(), name); target.insert("InstanceStatus".into(), status.clone()); target.insert("Status".into(), status);
        target.insert("PublicIpAddress".into(), item.get("FloatingIP").or_else(|| item.get("floatingIP")).or_else(|| item.get("PublicIP")).or_else(|| item.get("publicIP")).cloned().unwrap_or(json!("")));
        target.insert("PrivateIpAddress".into(), item.get("PrivateIP").or_else(|| item.get("privateIP")).or_else(|| item.get("FixedIP")).or_else(|| item.get("fixedIP")).cloned().unwrap_or(json!("")));
        target.insert("VpcId".into(), item.get("VpcID").or_else(|| item.get("vpcID")).or_else(|| item.get("VpcId")).cloned().unwrap_or(json!("")));
        if let Some(vpc_name) = vpc_name { target.insert("VpcName".into(), vpc_name); }
        if let Some(subnet_id) = subnet_id { target.insert("SubnetId".into(), subnet_id); }
        target.insert("InstanceType".into(), flavor_name);
        if let Some(cpu) = cpu { target.insert("Cpu".into(), cpu.clone()); }
        if let Some(memory) = memory { target.insert("Memory".into(), memory.clone()); }
        if let Some(bw) = direct_bw { target.insert("InternetMaxBandwidthOut".into(), json!(bw)); }
        target.insert("OSName".into(), os_name);
        target.insert("CreationTime".into(), created_time);
        target.insert("ExpiredTime".into(), expired_time);
        if on_demand { target.insert("PaymentTiming".into(), json!("Postpaid")); }
        target.insert("_region_id".into(), json!(region));
    }
    value
}

pub(crate) fn domain(item: &Value, region: &str) -> Value {
    let mut value = item.clone();
    if let Value::Object(ref mut target) = value {
        target.insert("DomainName".into(), item.get("name").or_else(|| item.get("ZoneName")).or_else(|| item.get("zoneName")).or_else(|| item.get("zoneID")).cloned().unwrap_or(json!("")));
        target.insert("DomainStatus".into(), json!("私有 DNS")); target.insert("ZoneId".into(), item.get("zoneID").or_else(|| item.get("ZoneID")).cloned().unwrap_or(json!("")));
        target.insert("RecordCount".into(), item.get("recordCount").cloned().unwrap_or(json!(0))); target.insert("_region_id".into(), json!(region)); target.insert("_ctyun_private_zone".into(), json!(true));
    }
    value
}

pub(crate) fn rds(item: &Value, region: &str) -> Value {
    let running = item.get("prodRunningStatus").and_then(Value::as_i64) == Some(0) || item.get("prodRunningStatus").and_then(Value::as_str).is_some_and(|value| value.eq_ignore_ascii_case("running"));
    json!({"DBInstanceId": item.get("outerProdInstId").or_else(|| item.get("prodInstId")).cloned().unwrap_or(json!("")), "DBInstanceDescription": item.get("prodInstName").or_else(|| item.get("outerProdInstId")).cloned().unwrap_or(json!("")), "DBInstanceStatus": if running { json!("Running") } else { item.get("prodRunningStatus").or_else(|| item.get("alive")).cloned().unwrap_or(json!("Unknown")) }, "DBInstanceType": item.get("prodType").cloned().unwrap_or(json!("")), "DBInstanceClass": item.get("machineSpec").or_else(|| item.get("resources")).cloned().unwrap_or(json!("")), "DBInstanceStorage": item.get("diskSize").cloned().unwrap_or(json!(0)), "ConnectionString": item.get("vip").cloned().unwrap_or(json!("")), "Port": item.get("writePort").cloned().unwrap_or(json!("")), "Engine": item.get("prodDbEngine").cloned().unwrap_or(json!("MySQL")), "EngineVersion": item.get("newMysqlVersion").or_else(|| item.get("dbMysqlVersion")).cloned().unwrap_or(json!("")), "CreateTime": item.get("createTime").cloned().unwrap_or(json!("")), "ExpireTime": item.get("expireTime").cloned().unwrap_or(json!("")), "_region_id": region, "_raw": item})
}

pub(crate) fn redis(item: &Value, region: &str) -> Value {
    let normal = item.get("status").and_then(Value::as_i64) == Some(0) || item.get("statusName").and_then(Value::as_str).is_some_and(|value| value.eq_ignore_ascii_case("normal"));
    let capacity = item.get("capacity").and_then(|value| value.as_f64().or_else(|| value.as_str()?.parse().ok())).unwrap_or(0.0) * 1024.0;
    json!({"InstanceId": item.get("prodInstId").or_else(|| item.get("user")).cloned().unwrap_or(json!("")), "InstanceName": item.get("instanceName").or_else(|| item.get("prodInstId")).cloned().unwrap_or(json!("")), "InstanceStatus": if normal { json!("Normal") } else { item.get("statusName").or_else(|| item.get("status")).cloned().unwrap_or(json!("Unknown")) }, "InstanceType": item.get("archTypeName").or_else(|| item.get("archType")).cloned().unwrap_or(json!("")), "InstanceClass": item.get("capacityInfo").or_else(|| item.get("capacity")).cloned().unwrap_or(json!("")), "Capacity": capacity, "ConnectionDomain": item.get("connectionAddress").or_else(|| item.get("vip")).cloned().unwrap_or(json!("")), "Port": item.get("vipPort").cloned().unwrap_or(json!("")), "EngineVersion": item.get("engineVersionName").or_else(|| item.get("engineVersion")).cloned().unwrap_or(json!("")), "NetworkType": item.get("netName").cloned().unwrap_or(json!("")), "EndTime": item.get("expTime").or_else(|| item.get("expiration")).cloned().unwrap_or(json!("")), "ArchitectureType": item.get("archTypeName").or_else(|| item.get("archType")).cloned().unwrap_or(json!("")), "_region_id": region, "_raw": item})
}

pub(crate) fn bucket(item: &Value, fallback_region: &str) -> Value {
    let region = item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str).unwrap_or(fallback_region);
    json!({"Name": item.get("bucket").or_else(|| item.get("Bucket")).cloned().unwrap_or(json!("")), "Location": region, "CreationDate": item.get("creationDate").or_else(|| item.get("CreationDate")).cloned().unwrap_or(json!("")), "StorageClass": item.get("storageType").or_else(|| item.get("StorageType")).cloned().unwrap_or(json!("STANDARD")), "Acl": "private", "ExtranetEndpoint": zos_endpoint(region).map(|host| format!("https://{host}")).unwrap_or_else(|| "-".into()), "IntranetEndpoint": "-", "_region_id": region, "_raw": item})
}

fn vpc_subnet(item: &Value) -> Value {
    let subnet_id = item.get("subnetID").or_else(|| item.get("subnetId")).or_else(|| item.get("id")).and_then(Value::as_str).unwrap_or("").trim();
    let name = item.get("name").or_else(|| item.get("subnetName")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(subnet_id);
    let cidr = item.get("CIDR").or_else(|| item.get("cidr")).or_else(|| item.get("cidrBlock")).and_then(Value::as_str).unwrap_or("").trim();
    let gateway = item.get("gatewayIP").or_else(|| item.get("gatewayIp")).or_else(|| item.get("gateway")).and_then(Value::as_str).unwrap_or("").trim();
    let avail_ips = item.get("availableIPCount").or_else(|| item.get("availableIpCount")).and_then(Value::as_i64);
    let zones = item.get("availabilityZones").and_then(Value::as_array).cloned().unwrap_or_default();
    json!({
        "SubnetId": subnet_id,
        "Name": name,
        "VpcId": item.get("vpcID").or_else(|| item.get("vpcId")).and_then(Value::as_str).unwrap_or(""),
        "CidrBlock": cidr,
        "GatewayIp": gateway,
        "AvailableIpCount": avail_ips,
        "AvailabilityZones": zones,
        "RouteTableId": item.get("routeTableID").or_else(|| item.get("routeTableId")).and_then(Value::as_str).unwrap_or(""),
        "NetworkAclId": item.get("networkAclID").or_else(|| item.get("networkAclId")).and_then(Value::as_str).unwrap_or(""),
        "Ipv6Cidr": item.get("ipv6CIDR").or_else(|| item.get("ipv6Cidr")).and_then(Value::as_str).unwrap_or(""),
        "Description": item.get("description").and_then(Value::as_str).unwrap_or(""),
        "CreateAt": item.get("createAt").or_else(|| item.get("createdAt")).and_then(Value::as_str).unwrap_or(""),
    })
}

pub(crate) fn vpc_network(item: &Value, region: &str, subnets_by_vpc: &BTreeMap<String, Vec<Value>>) -> Value {
    let vpc_id = item.get("vpcID").or_else(|| item.get("vpcId")).or_else(|| item.get("id")).and_then(Value::as_str).unwrap_or("").trim();
    let name = item.get("name").or_else(|| item.get("vpcName")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(vpc_id);
    let cidr = item.get("CIDR").or_else(|| item.get("cidr")).or_else(|| item.get("cidrBlock")).and_then(Value::as_str).unwrap_or("").trim();
    let subnets = subnets_by_vpc.get(vpc_id).cloned().unwrap_or_default();
    let mut subnet_ids = item.get("subnetIDs").and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect::<Vec<_>>())
        .unwrap_or_default();
    if subnet_ids.is_empty() && !subnets.is_empty() {
        subnet_ids = subnets.iter().filter_map(|s| s.get("SubnetId").and_then(Value::as_str).filter(|v| !v.is_empty()).map(String::from)).collect();
    }
    let subnet_count = if !subnets.is_empty() { subnets.len() } else { subnet_ids.len() };
    let ipv6_enabled = item.get("ipv6Enabled").and_then(Value::as_bool)
        .or_else(|| item.get("enableIpv6").and_then(Value::as_bool))
        .unwrap_or(false);
    json!({
        "AssetId": vpc_id,
        "VpcId": vpc_id,
        "Name": name,
        "Description": item.get("description").and_then(Value::as_str).unwrap_or(""),
        "CidrBlock": cidr,
        "CIDR": cidr,
        "SecondaryCidrs": item.get("secondaryCIDRs").cloned().unwrap_or_else(|| json!([])),
        "Ipv6Enabled": ipv6_enabled,
        "Ipv6Cidrs": item.get("ipv6CIDRS").cloned().unwrap_or_else(|| json!([])),
        "SubnetIds": subnet_ids,
        "Subnets": subnets,
        "SubnetCount": subnet_count,
        "NatGatewayIds": item.get("natGatewayIDs").cloned().unwrap_or_else(|| json!([])),
        "Status": "active",
        "RegionId": region,
        "_region_id": region,
    })
}

fn zos_endpoint(region: &str) -> Option<&'static str> {
    match region {
        // 天翼云 ZOS 官方“查询地域和 Endpoint”表。
        "200000001790" => Some("shanghai-9.zos.ctyun.cn"),
        "bb9fdb42056f11eda1610242ac110002" => Some("huadong-1.ctyunzos.cn"),
        "200000001703" => Some("shandong-20.zos.ctyun.cn"),
        "200000001704" => Some("guangxi-5.zos.ctyun.cn"),
        "200000001781" => Some("hubei-41.zos.ctyun.cn"),
        "200000001852" => Some("huabei-2.zos.ctyun.cn"),
        "200000002368" => Some("xinan1.zos.ctyun.cn"),
        "200000002401" => Some("changsha42.zos.ctyun.cn"),
        "200000002527" => Some("nanchang5.zos.ctyun.cn"),
        "200000002530" => Some("huanan2.zos.ctyun.cn"),
        "200000002374" => Some("hk2.zos.esurfingcloud.com"),
        "200000001851" => Some("xian7.zos.ctyun.cn"),
        "200000003330" => Some("shanghai15.zos.ctyun.cn"),
        "200000002689" => Some("taiyuan4.zos.ctyun.cn"),
        "200000003335" => Some("shenyang8.zos.ctyun.cn"),
        "200000003327" => Some("wuhu4.zos.ctyun.cn"),
        "200000002586" => Some("zhengzhou5.zos.ctyun.cn"),
        "200000002927" => Some("xinan2.zos.ctyun.cn"),
        "200000003329" => Some("hangzhou7.zos.ctyun.cn"),
        "200000003664" => Some("qingyang2.zos.ctyun.cn"),
        "200000003573" => Some("huhehaote3.zos.ctyun.cn"),
        "200000004098" => Some("wulumuqi-7.zos.ctyun.cn"),
        "a17034a4794111eaaa590242ac110002" => Some("shanghai-7.zos.ctyun.cn:10443"),
        "a10d954c70f411eab3650242ac110002" => Some("chongqing-2.zos.ctyun.cn:10443"),
        "2cdd393e876f11ea98880242ac110002" => Some("sichuan-2.zos.ctyun.cn"),
        "07323cf87fa811ea977e0242ac110002" => Some("lasa-3.zos.ctyun.cn"),
        "9859b8964d5d11eaba270242ac110002" => Some("jiujiang-2.zos.ctyun.cn:10443"),
        "6019b5007a0b11eab5db0242ac110002" => Some("neimeng-6.zos.ctyun.cn"),
        "dc3aceb4412211ecb8e70242ac110002" => Some("xian-5.zos.ctyun.cn"),
        "45d9efdad66f11ec9aab0242ac110002" => Some("anhui-4.zos.ctyun.cn"),
        "705213b6876e11eaa5740242ac110002" => Some("hainan-2.zos.ctyun.cn"),
        "415089caaea711eab0790242ac110002" => Some("yunnan-2.zos.ctyun.cn"),
        "995b39bae63811ec8c4b0242ac110002" => Some("guangdong-5.zos.ctyun.cn"),
        "21c52b2a876e11ea9f6a0242ac110002" => Some("hangzhou-2.zos.ctyun.cn:10443"),
        "b6bb383e876c11ea8a5e0242ac110002" => Some("beijing-5.zos.ctyun.cn"),
        "52c69bbc042411ec8dac0242ac110002" => Some("nanjing-5.zos.ctyun.cn"),
        "49829300a71211ea95240242ac110002" => Some("shanxi-2.zos.ctyun.cn"),
        "8062c840876e11ea9d060242ac110002" => Some("hubei-4.zos.ctyun.cn"),
        "200000001681" => Some("liaoning-5.zos.ctyun.cn"),
        "9833d24065a211eaa6070242ac110002" => Some("hunan-4.zos.ctyun.cn"),
        "aaf589124d5d11eaa04d0242ac110002" => Some("guizhou-3.zos.ctyun.cn"),
        "ee554404876e11eaab640242ac110002" => Some("qinghai-2.zos.ctyun.cn"),
        "200000001627" => Some("fujian-25.zos.ctyun.cn"),
        "57548b92758811ebb16c0242ac110002" => Some("xiamen3.zos.ctyun.cn"),
        "dff35c48876e11eaadc90242ac110002" => Some("gansu-2.zos.ctyun.cn"),
        "200000001788" => Some("wulumuqi27.zos.ctyun.cn"),
        "200000001747" => Some("hebei-3.zos.ctyun.cn"),
        "200000001748" => Some("zhongwei16.zos.ctyun.cn"),
        _ => None,
    }
}

fn validate_zos_bucket(bucket: &str) -> Result<(), String> {
    if bucket.is_empty() || bucket.len() > 255 || bucket.contains(['/', '\\', '?', '#']) || bucket.chars().any(char::is_control) {
        return Err("存储桶名称无效".into());
    }
    Ok(())
}

fn zos_query(query: &BTreeMap<String, String>) -> String {
    let mut pairs = query.iter().map(|(key, value)| (crate::rpc_encode(key), crate::rpc_encode(value))).collect::<Vec<_>>();
    pairs.sort();
    pairs.into_iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>().join("&")
}

async fn zos_request(
    method: Method,
    bucket: &str,
    region: &str,
    query: BTreeMap<String, String>,
    extra_headers: BTreeMap<String, String>,
    body: String,
    access_key_id: &str,
    access_key_secret: &str,
) -> Result<String, String> {
    validate_zos_bucket(bucket)?;
    let host = zos_endpoint(region).ok_or_else(|| format!("暂不支持 ZOS 地域 {region} 的对象接口"))?;
    let path = format!("/{}", crate::rpc_encode(bucket));
    let query_text = zos_query(&query);
    let datetime = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let date = &datetime[..8];
    let payload_hash = format!("{:x}", Sha256::digest(body.as_bytes()));
    let mut headers = BTreeMap::from([
        ("host".to_string(), host.to_string()),
        ("x-amz-content-sha256".to_string(), payload_hash.clone()),
        ("x-amz-date".to_string(), datetime.clone()),
    ]);
    for (key, value) in extra_headers {
        headers.insert(key.to_ascii_lowercase(), value.trim().to_string());
    }
    let canonical_headers = headers.iter().map(|(key, value)| format!("{key}:{value}\n")).collect::<String>();
    let signed_headers = headers.keys().cloned().collect::<Vec<_>>().join(";");
    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method.as_str(), path, query_text, canonical_headers, signed_headers, payload_hash
    );
    let scope = format!("{date}/us-east-1/s3/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{datetime}\n{scope}\n{:x}",
        Sha256::digest(canonical_request.as_bytes())
    );
    let date_key = sign(format!("AWS4{access_key_secret}").as_bytes(), date)?;
    let region_key = sign(&date_key, "us-east-1")?;
    let service_key = sign(&region_key, "s3")?;
    let signing_key = sign(&service_key, "aws4_request")?;
    let signature = hex::encode(sign(&signing_key, &string_to_sign)?);
    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={access_key_id}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );
    let url = format!(
        "https://{host}{path}{}",
        if query_text.is_empty() { String::new() } else { format!("?{query_text}") }
    );
    let is_put = method == Method::PUT;
    let client = crate::core::network::http_client_for_access_key_with(access_key_id, |b| b.timeout(std::time::Duration::from_secs(25)))?;
    let mut request = client.request(method, url)
        .header("Host", host)
        .header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", datetime)
        .header("Authorization", authorization);
    for (key, value) in headers {
        if key != "host" && key != "x-amz-content-sha256" && key != "x-amz-date" {
            request = request.header(key, value);
        }
    }
    if !body.is_empty() {
        request = request.body(body);
    } else if is_put {
        request = request.header("Content-Length", "0");
    }
    let response = request.send().await.map_err(|_| "天翼云 ZOS 请求失败，请检查网络连接".to_string())?;
    let status = response.status();
    let response_body = response.text().await.map_err(|_| "天翼云 ZOS 响应读取失败".to_string())?;
    if !status.is_success() {
        let code = crate::xml_text(&response_body, "Code");
        return Err(format!("天翼云 ZOS 返回错误（{status}）：{}", if code.is_empty() { "请求被拒绝" } else { &code }));
    }
    Ok(response_body)
}

fn zos_object_auth(
    method: &str,
    host: &str,
    path: &str,
    content_type: Option<&str>,
    payload_hash: &str,
    extra_headers: &BTreeMap<String, String>,
    access_key_id: &str,
    access_key_secret: &str,
) -> Result<(String, String), String> {
    let datetime = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let date = &datetime[..8];
    let mut headers = BTreeMap::from([
        ("host".to_string(), host.to_string()),
        ("x-amz-content-sha256".to_string(), payload_hash.to_string()),
        ("x-amz-date".to_string(), datetime.clone()),
    ]);
    if let Some(value) = content_type {
        headers.insert("content-type".into(), value.into());
    }
    headers.extend(extra_headers.iter().map(|(key, value)| (key.to_ascii_lowercase(), value.trim().to_string())));
    let canonical_headers = headers.iter().map(|(key, value)| format!("{key}:{value}\n")).collect::<String>();
    let signed_headers = headers.keys().cloned().collect::<Vec<_>>().join(";");
    let canonical_request = format!(
        "{method}\n{path}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}",
    );
    let scope = format!("{date}/us-east-1/s3/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{datetime}\n{scope}\n{:x}",
        Sha256::digest(canonical_request.as_bytes())
    );
    let date_key = sign(format!("AWS4{access_key_secret}").as_bytes(), date)?;
    let region_key = sign(&date_key, "us-east-1")?;
    let service_key = sign(&region_key, "s3")?;
    let signing_key = sign(&service_key, "aws4_request")?;
    let signature = hex::encode(sign(&signing_key, &string_to_sign)?);
    Ok((datetime, format!(
        "AWS4-HMAC-SHA256 Credential={access_key_id}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
    )))
}

fn zos_object_path(bucket: &str, key: &str) -> String {
    format!("/{}/{}", crate::rpc_encode(bucket), key.split('/').map(crate::rpc_encode).collect::<Vec<_>>().join("/"))
}

const MAX_ZOS_TEXT_BYTES: usize = 2 * 1024 * 1024;

pub(crate) async fn read_text_object(id: i64, bucket: &str, region: &str, key: &str) -> Result<String, String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    validate_zos_bucket(bucket)?;
    crate::validate_object_key(key)?;
    let host = zos_endpoint(region).ok_or_else(|| format!("暂不支持 ZOS 地域 {region} 的对象接口"))?;
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let payload_hash = format!("{:x}", Sha256::digest(b""));
    let path = zos_object_path(bucket, key);
    let (datetime, authorization) = zos_object_auth(
        "GET", host, &path, None, &payload_hash, &BTreeMap::new(), &access_key_id, &access_key_secret,
    )?;
    let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(30)))?;
    let response = client
        .get(format!("https://{host}{path}"))
        .header("Host", host)
        .header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", datetime)
        .header("Authorization", authorization)
        .send()
        .await
        .map_err(|_| "读取天翼云 ZOS 文件失败，请检查网络连接".to_string())?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let code = crate::xml_text(&body, "Code");
        return Err(format!("读取天翼云 ZOS 文件失败（{status}）：{}", if code.is_empty() { "请求被拒绝" } else { &code }));
    }
    if response.content_length().is_some_and(|len| len as usize > MAX_ZOS_TEXT_BYTES) {
        return Err("文件超过 2 MiB，暂不支持在线编辑".into());
    }
    let bytes = response.bytes().await.map_err(|_| "读取天翼云 ZOS 文件内容失败".to_string())?;
    if bytes.len() > MAX_ZOS_TEXT_BYTES {
        return Err("文件超过 2 MiB，暂不支持在线编辑".into());
    }
    if bytes.contains(&0) {
        return Err("检测到二进制内容，暂不支持在线编辑".into());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "文件不是 UTF-8 文本，暂不支持在线编辑".to_string())
}

pub(crate) async fn write_text_object(id: i64, bucket: &str, region: &str, key: &str, content: &str) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    validate_zos_bucket(bucket)?;
    crate::validate_object_key(key)?;
    if content.len() > MAX_ZOS_TEXT_BYTES {
        return Err("在线编辑内容不能超过 2 MiB".into());
    }
    let host = zos_endpoint(region).ok_or_else(|| format!("暂不支持 ZOS 地域 {region} 的对象接口"))?;
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let payload_hash = format!("{:x}", Sha256::digest(content.as_bytes()));
    let path = zos_object_path(bucket, key);
    let content_type = "text/plain; charset=utf-8";
    let (datetime, authorization) = zos_object_auth(
        "PUT", host, &path, Some(content_type), &payload_hash, &BTreeMap::new(), &access_key_id, &access_key_secret,
    )?;
    let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(30)))?;
    let response = client
        .put(format!("https://{host}{path}"))
        .header("Host", host)
        .header("Content-Type", content_type)
        .header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", datetime)
        .header("Authorization", authorization)
        .body(content.to_string())
        .send()
        .await
        .map_err(|_| "保存天翼云 ZOS 文件失败，请检查网络连接".to_string())?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let code = crate::xml_text(&body, "Code");
        return Err(format!("保存天翼云 ZOS 文件失败（{status}）：{}", if code.is_empty() { "请求被拒绝" } else { &code }));
    }
    Ok(())
}

pub(crate) async fn upload_object(
    id: i64, bucket: &str, region: &str, key: &str, source_path: &Path, overwrite: bool,
) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    validate_zos_bucket(bucket)?;
    crate::validate_object_key(key)?;
    let metadata = tokio::fs::metadata(source_path).await.map_err(|_| "读取本机文件失败".to_string())?;
    if !metadata.is_file() { return Err("所选路径不是文件".into()); }
    if metadata.len() > 5 * 1024 * 1024 * 1024 { return Err("单文件上传不能超过 5 GB".into()); }
    let host = zos_endpoint(region).ok_or_else(|| format!("暂不支持 ZOS 地域 {region} 的对象接口"))?;
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let mut hash_file = tokio::fs::File::open(source_path).await.map_err(|_| "打开本机文件失败".to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        let count = hash_file.read(&mut buffer).await.map_err(|_| "读取本机文件失败".to_string())?;
        if count == 0 { break; }
        hasher.update(&buffer[..count]);
    }
    let payload_hash = format!("{:x}", hasher.finalize());
    let path = zos_object_path(bucket, key);
    let extra = if overwrite { BTreeMap::new() } else {
        BTreeMap::from([("if-none-match".to_string(), "*".to_string())])
    };
    let (datetime, authorization) = zos_object_auth(
        "PUT", host, &path, Some("application/octet-stream"), &payload_hash, &extra,
        &access_key_id, &access_key_secret,
    )?;
    let file = tokio::fs::File::open(source_path).await.map_err(|_| "打开本机文件失败".to_string())?;
    let client = crate::core::network::http_client_for_account_with(id, |b| b.timeout(std::time::Duration::from_secs(60 * 60)))?;
    let mut request = client.put(format!("https://{host}{path}"))
        .header("Host", host).header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", datetime).header("Content-Type", "application/octet-stream")
        .header("Content-Length", metadata.len()).header("Authorization", authorization);
    for (name, value) in extra { request = request.header(name, value); }
    let response = request.body(reqwest::Body::wrap_stream(ReaderStream::new(file)))
        .send().await
        .map_err(|_| "天翼云 ZOS 上传失败，请检查网络连接".to_string())?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        let code = crate::xml_text(&body, "Code");
        return Err(if status == reqwest::StatusCode::PRECONDITION_FAILED || code == "PreconditionFailed" {
            "同名对象已存在，请确认覆盖后重试".into()
        } else {
            format!("天翼云 ZOS 上传失败（{status}）：{}", if code.is_empty() { "请求被拒绝" } else { &code })
        });
    }
    Ok(())
}

pub(crate) async fn download_object(
    id: i64, bucket: &str, region: &str, key: &str, target_path: &Path,
) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    validate_zos_bucket(bucket)?;
    crate::validate_object_key(key)?;
    let host = zos_endpoint(region).ok_or_else(|| format!("暂不支持 ZOS 地域 {region} 的对象接口"))?;
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let path = zos_object_path(bucket, key);
    let payload_hash = format!("{:x}", Sha256::digest(b""));
    let (datetime, authorization) = zos_object_auth(
        "GET", host, &path, None, &payload_hash, &BTreeMap::new(),
        &access_key_id, &access_key_secret,
    )?;
    let client = crate::core::network::http_client_for_account_with(id, |b| {
        b.redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(60 * 60))
    })?;
    let response = client.get(format!("https://{host}{path}")).header("Host", host)
        .header("x-amz-content-sha256", payload_hash).header("x-amz-date", datetime)
        .header("Authorization", authorization)
        .send().await.map_err(|_| "天翼云 ZOS 下载失败，请检查网络连接".to_string())?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        let code = crate::xml_text(&body, "Code");
        return Err(format!("天翼云 ZOS 下载失败（{status}）：{}", if code.is_empty() { "请求被拒绝" } else { &code }));
    }
    let parent = target_path.parent().ok_or_else(|| "下载位置无效".to_string())?;
    if !parent.is_dir() { return Err("下载目录不存在".into()); }
    let temp_path = parent.join(format!(".cloudhub-download-{}.part", Uuid::new_v4()));
    let result = async {
        let mut file = tokio::fs::File::create(&temp_path).await.map_err(|_| "创建临时文件失败".to_string())?;
        let mut response = response;
        while let Some(chunk) = response.chunk().await.map_err(|_| "读取下载数据失败".to_string())? {
            file.write_all(&chunk).await.map_err(|_| "写入下载文件失败".to_string())?;
        }
        file.flush().await.map_err(|_| "刷新下载文件失败".to_string())?;
        drop(file);
        if target_path.exists() { tokio::fs::remove_file(target_path).await.map_err(|_| "替换已有文件失败".to_string())?; }
        tokio::fs::rename(&temp_path, target_path).await.map_err(|_| "保存下载文件失败".to_string())
    }.await;
    if result.is_err() { let _ = tokio::fs::remove_file(&temp_path).await; }
    result
}

pub(crate) async fn list_objects(id: i64, bucket: &str, region: &str, prefix: &str, marker: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    if prefix.len() > 1024 || marker.len() > 2048 || prefix.contains('\0') || marker.contains('\0') {
        return Err("对象前缀或分页标记无效".into());
    }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let query = crate::string_params(&[
        ("delimiter", "/".into()), ("max-keys", "1000".into()),
        ("prefix", prefix.into()), ("marker", marker.into()),
    ]);
    let body = zos_request(Method::GET, bucket, region, query, BTreeMap::new(), String::new(), &access_key_id, &access_key_secret).await?;
    let objects = crate::xml_blocks(&body, "Contents").into_iter()
        .map(|object| json!({"Key": crate::xml_text(&object, "Key"), "Size": crate::xml_text(&object, "Size"), "LastModified": crate::xml_text(&object, "LastModified"), "ETag": crate::xml_text(&object, "ETag")}))
        .filter(|object| object.get("Key").and_then(Value::as_str).is_some_and(|key| !key.is_empty() && key != prefix))
        .collect::<Vec<_>>();
    Ok(json!({
        "objects": objects,
        "prefixes": crate::xml_blocks(&body, "CommonPrefixes").into_iter().map(|entry| crate::xml_text(&entry, "Prefix")).filter(|value| !value.is_empty()).collect::<Vec<_>>(),
        "isTruncated": crate::xml_text(&body, "IsTruncated").eq_ignore_ascii_case("true"),
        "nextMarker": crate::xml_text(&body, "NextMarker"),
    }))
}

pub(crate) async fn get_acl(id: i64, bucket: &str, region: &str) -> Result<String, String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let body = zos_request(Method::GET, bucket, region, crate::string_params(&[("acl", String::new())]), BTreeMap::new(), String::new(), &access_key_id, &access_key_secret).await?;
    let grants = crate::xml_blocks(&body, "Grant");
    let public_grant = |grant: &str| {
        let uri = crate::xml_text(grant, "URI");
        uri.ends_with("/AllUsers") || uri.ends_with("/AuthenticatedUsers")
    };
    let public_read = grants.iter().any(|grant| public_grant(grant) && matches!(crate::xml_text(grant, "Permission").as_str(), "READ" | "FULL_CONTROL"));
    let public_write = grants.iter().any(|grant| public_grant(grant) && matches!(crate::xml_text(grant, "Permission").as_str(), "WRITE" | "FULL_CONTROL"));
    Ok(if public_write { "public-read-write".into() } else if public_read { "public-read".into() } else { "private".into() })
}

pub(crate) async fn get_cors(id: i64, bucket: &str, region: &str) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let body = match zos_request(Method::GET, bucket, region, crate::string_params(&[("cors", String::new())]), BTreeMap::new(), String::new(), &access_key_id, &access_key_secret).await {
        Ok(body) => body,
        Err(error) if error.contains("NoSuchCORSConfiguration") => return Ok(json!([])),
        Err(error) => return Err(error),
    };
    Ok(json!(crate::xml_blocks(&body, "CORSRule").into_iter().map(|rule| json!({
        "origin": xml_values(&rule, "AllowedOrigin"),
        "method": xml_values(&rule, "AllowedMethod"),
        "header": xml_values(&rule, "AllowedHeader"),
    })).collect::<Vec<_>>()))
}

fn xml_values(body: &str, tag: &str) -> Vec<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut rest = body;
    let mut values = Vec::new();
    while let Some(start) = rest.find(&open) {
        let content = &rest[start + open.len()..];
        let Some(end) = content.find(&close) else { break };
        values.push(content[..end].to_string());
        rest = &content[end + close.len()..];
    }
    values
}

pub(crate) async fn set_public_read(id: i64, bucket: &str, region: &str) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    zos_request(Method::PUT, bucket, region, crate::string_params(&[("acl", String::new())]), crate::string_params(&[("x-amz-acl", "public-read".into())]), String::new(), &access_key_id, &access_key_secret).await?;
    Ok(())
}

pub(crate) async fn set_cors(id: i64, bucket: &str, region: &str, origins: &str) -> Result<(), String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    if origins.trim().is_empty() || origins.len() > 253 || origins.chars().any(|c| c.is_control() || matches!(c, '<' | '>')) {
        return Err("跨域来源无效".into());
    }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let safe_origin = origins.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let body = format!(r#"<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration><CORSRule><AllowedOrigin>{safe_origin}</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>POST</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>DELETE</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>"#);
    zos_request(Method::PUT, bucket, region, crate::string_params(&[("cors", String::new())]), crate::string_params(&[("content-type", "application/xml".into())]), body, &access_key_id, &access_key_secret).await?;
    Ok(())
}

use crate::ResourceResponse;

fn is_ctyun_region_unavailable(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("clouddesktop region is not supported")
        || lower.contains("region info empty")
        || lower.contains("region not ordered")
        || lower.contains("未在此资源池开通")
        || (error.contains("资源池[") && error.contains("不存在"))
        || (lower.contains("<!doctype html") && (error.contains("404") || error.contains("页面未找到")))
}

async fn enrich_ecs_bandwidth(items: &mut [Value], access_key_id: &str, access_key_secret: &str) {
    let mut regions_with_instances: Vec<String> = items.iter()
        .filter_map(|item| item.get("_region_id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from))
        .collect();
    regions_with_instances.sort();
    regions_with_instances.dedup();
    for region in regions_with_instances {
        let eips = pages(
            |page| request(
                "ctvpc-global.ctapi.ctyun.cn",
                Method::POST,
                "/v4/eip/new-list",
                Some(json!({"clientToken": Uuid::new_v4().to_string(), "regionID": region, "pageNo": page, "pageSize": 50})),
                BTreeMap::new(),
                access_key_id,
                access_key_secret,
            ),
            &["eips"],
            50,
        ).await;
        match eips {
            Ok(list) => {
                let mut by_instance: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
                let mut by_ip: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
                for eip in list {
                    let Some(bw) = ["bandwidth", "bandWidth", "bandwidthSize", "Bandwidth"]
                        .into_iter()
                        .filter_map(|key| eip.get(key))
                        .find_map(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).or_else(|| v.as_str()?.trim().parse::<f64>().ok().map(|f| f as i64)))
                    else { continue };
                    let assoc_type = eip.get("associationType").and_then(Value::as_str).unwrap_or("");
                    if let Some(assoc_id) = eip.get("associationID").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        if assoc_type.is_empty() || assoc_type.eq_ignore_ascii_case("INSTANCE") {
                            by_instance.entry(assoc_id.to_string()).and_modify(|v| *v = (*v).max(bw)).or_insert(bw);
                        }
                    }
                    if let Some(ip) = eip.get("eipAddress").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        by_ip.entry(ip.to_string()).and_modify(|v| *v = (*v).max(bw)).or_insert(bw);
                    }
                }
                for item in items.iter_mut() {
                    if item.get("_region_id").and_then(Value::as_str) != Some(region.as_str()) { continue; }
                    let inst_id = item.get("InstanceId").and_then(Value::as_str).unwrap_or("");
                    let pub_ip = item.get("PublicIpAddress").and_then(Value::as_str).unwrap_or("");
                    if let Some(bw) = by_instance.get(inst_id).or_else(|| by_ip.get(pub_ip)) {
                        item["InternetMaxBandwidthOut"] = json!(*bw);
                    }
                }
            }
            Err(_) => {
                for item in items.iter_mut() {
                    if item.get("_region_id").and_then(Value::as_str) != Some(region.as_str()) { continue; }
                    if item.get("PublicIpAddress").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
                        item["_bandwidth_error"] = json!("公网带宽未获取，请检查 EIP 读取权限或稍后重试");
                    }
                }
            }
        }
    }
}

fn extract_ctyun_region_names(data: &Value) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let list = match data {
        Value::Array(items) => items.iter().collect::<Vec<_>>(),
        _ => crate::array_at(data, &["regionList"]),
    };
    for item in list {
        let Some(rid) = item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(rname) = item.get("regionName").or_else(|| item.get("RegionName")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        map.entry(rid.to_string()).or_insert_with(|| rname.to_string());
    }
    map
}

fn with_region_name(mut value: Value, region: &str, region_names: &BTreeMap<String, String>) -> Value {
    if let (Some(name), Some(obj)) = (region_names.get(region), value.as_object_mut()) {
        if !name.is_empty() {
            obj.insert("_region_name".into(), json!(name));
        }
    }
    value
}

pub(crate) async fn resource_items(id: i64, resource_type: &str, access_key_id: &str, access_key_secret: &str) -> ResourceResponse {
    let now = chrono::Utc::now().timestamp_millis(); let mut items = Vec::new(); let mut errors = Vec::new();
    if resource_type == "security_group" {
        match list_security_groups(id, "", "", None).await {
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
            Err(error) => errors.push(error),
        }
        return ResourceResponse { resource_type: resource_type.into(), items, errors, fetched_at: now };
    }
    let fallback = crate::account_region_id(id).unwrap_or_else(|_| "cn-huabei-9".into());
    let mut region_names = BTreeMap::new();
    let regions = match request("ctecs-global.ctapi.ctyun.cn", Method::GET, "/v4/region/list-regions", None, BTreeMap::new(), access_key_id, access_key_secret).await {
        Ok(data) => {
            region_names = extract_ctyun_region_names(&data);
            let mut values = crate::array_at(&data, &["regionList"])
                .into_iter()
                .filter(|item| item.get("openapiAvailable").and_then(Value::as_bool) != Some(false))
                .filter_map(|item| item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str).filter(|value| !value.is_empty()).map(String::from))
                .collect::<Vec<_>>();
            if values.is_empty() && !fallback.is_empty() {
                values.push(fallback.clone());
            }
            values.sort();
            values.dedup();
            values
        },
        Err(_) => vec![fallback],
    };
    match resource_type {
        "ecs" => {
            for region in &regions { let region_id = region.clone(); match pages(|page| request("ctecs-global.ctapi.ctyun.cn", Method::POST, "/v4/ecs/list-instances", Some(json!({"regionID": region_id, "pageNo": page, "pageSize": 50})), BTreeMap::new(), access_key_id, access_key_secret), &["results"], 50).await { Ok(values) => items.extend(values.iter().map(|item| with_region_name(instance(item, region), region, &region_names))), Err(error) if is_ctyun_region_unavailable(&error) => {}, Err(error) => errors.push(format!("{region}: {error}")) } }
            enrich_ecs_bandwidth(&mut items, access_key_id, access_key_secret).await;
        },
        "domain" => for region in &regions { let region_id = region.clone(); match pages(|page| request("ctvpc-global.ctapi.ctyun.cn", Method::GET, "/v4/private-zone/list", None, crate::string_params(&[("regionID", region_id.clone()), ("pageNo", page.to_string()), ("pageSize", "50".into())]), access_key_id, access_key_secret), &["zones"], 50).await { Ok(values) => items.extend(values.iter().map(|item| with_region_name(domain(item, region), region, &region_names))), Err(error) if is_ctyun_region_unavailable(&error) => {}, Err(error) => errors.push(format!("{region}: {error}")) } },
        "rds" => for region in &regions { let region_id = region.clone(); match pages(|page| request_with_headers("rds2-global.ctapi.ctyun.cn", Method::POST, "/RDS2/v1/open-api/instance/instance-list", Some(json!({"pageNow": page, "pageSize": 100})), BTreeMap::new(), crate::string_params(&[("regionId", region_id.clone())]), access_key_id, access_key_secret), &["list"], 100).await { Ok(values) => items.extend(values.iter().map(|item| with_region_name(rds(item, region), region, &region_names))), Err(error) if is_ctyun_region_unavailable(&error) => {}, Err(error) => errors.push(format!("{region}: {error}")) } },
        "redis" => for region in &regions { let region_id = region.clone(); match pages(|page| request_with_headers("dcs2-global.ctapi.ctyun.cn", Method::GET, "/v2/instanceManageMgrServant/describeInstances", None, crate::string_params(&[("pageIndex", page.to_string()), ("pageSize", "100".into())]), crate::string_params(&[("regionId", region_id.clone())]), access_key_id, access_key_secret), &["rows"], 100).await { Ok(values) => items.extend(values.iter().map(|item| with_region_name(redis(item, region), region, &region_names))), Err(error) if is_ctyun_region_unavailable(&error) => {}, Err(error) => errors.push(format!("{region}: {error}")) } },
        "oss" => match request("zos-global.ctapi.ctyun.cn", Method::GET, "/v4/oss/list-regions", None, BTreeMap::new(), access_key_id, access_key_secret).await { Ok(data) => { let oss_region_names = extract_ctyun_region_names(&data); let mut oss_regions = crate::array_at(&data, &[]).into_iter().filter_map(|item| item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str).map(String::from)).collect::<Vec<_>>(); oss_regions.push("public".into()); oss_regions.sort(); oss_regions.dedup(); for region in oss_regions { match pages(|page| request("zos-global.ctapi.ctyun.cn", Method::GET, "/v4/oss/list-buckets", None, crate::string_params(&[("regionID", region.clone()), ("pageNo", page.to_string()), ("pageSize", "50".into())]), access_key_id, access_key_secret), &["bucketList"], 50).await { Ok(values) => items.extend(values.iter().map(|item| { let b = bucket(item, &region); let r = b.get("_region_id").and_then(Value::as_str).unwrap_or(&region).to_string(); with_region_name(b, &r, &oss_region_names) })), Err(error) if is_ctyun_region_unavailable(&error) => {}, Err(error) => errors.push(format!("{region}: {error}")) } } }, Err(error) => errors.push(error) },
        "network" => {
            let mut join_set = tokio::task::JoinSet::new();
            let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
            for region in &regions {
                let permit = match sem.clone().acquire_owned().await {
                    Ok(permit) => permit,
                    Err(_) => {
                        errors.push(format!("{region}: 并发调度失败"));
                        continue;
                    }
                };
                let region_id = region.clone();
                let ak_c = access_key_id.to_string();
                let sk_c = access_key_secret.to_string();
                join_set.spawn(async move {
                    let _permit = permit;
                    let vpcs = pages(
                        |page| request(
                            "ctvpc-global.ctapi.ctyun.cn",
                            Method::GET,
                            "/v4/vpc/new-list",
                            None,
                            crate::string_params(&[
                                ("regionID", region_id.clone()),
                                ("pageNumber", page.to_string()),
                                ("pageSize", "50".into()),
                            ]),
                            &ak_c,
                            &sk_c,
                        ),
                        &["vpcs"],
                        50,
                    ).await;
                    let vpcs = match vpcs {
                        Ok(list) => list,
                        Err(error) => return (region_id, Err(error)),
                    };
                    if vpcs.is_empty() {
                        return (region_id, Ok((vpcs, BTreeMap::new())));
                    }
                    let mut subnets_by_vpc: BTreeMap<String, Vec<Value>> = BTreeMap::new();
                    if let Ok(subnets) = pages(
                        |page| request(
                            "ctvpc-global.ctapi.ctyun.cn",
                            Method::GET,
                            "/v4/vpc/new-list-subnet",
                            None,
                            crate::string_params(&[
                                ("regionID", region_id.clone()),
                                ("pageNumber", page.to_string()),
                                ("pageSize", "50".into()),
                            ]),
                            &ak_c,
                            &sk_c,
                        ),
                        &["subnets"],
                        50,
                    ).await {
                        for subnet in subnets {
                            let normalized = vpc_subnet(&subnet);
                            let vpc_id = normalized.get("VpcId").and_then(Value::as_str).unwrap_or("").trim().to_string();
                            if !vpc_id.is_empty() {
                                subnets_by_vpc.entry(vpc_id).or_default().push(normalized);
                            }
                        }
                    }
                    (region_id, Ok((vpcs, subnets_by_vpc)))
                });
            }
            while let Some(joined) = join_set.join_next().await {
                let Ok((region_id, outcome)) = joined else { continue };
                match outcome {
                    Ok((vpcs, subnets_by_vpc)) => {
                        for vpc in vpcs {
                            let normalized = vpc_network(&vpc, &region_id, &subnets_by_vpc);
                            if normalized.get("VpcId").and_then(Value::as_str).is_some_and(|v| !v.is_empty()) {
                                items.push(with_region_name(normalized, &region_id, &region_names));
                            }
                        }
                    }
                    Err(error) if is_ctyun_region_unavailable(&error) => {}
                    Err(error) => errors.push(format!("{region_id}: {error}")),
                }
            }
        }
        other => errors.push(format!("天翼云暂未提供 {other} 对应的统一只读清单 API")),
    }
    ResourceResponse { resource_type: resource_type.into(), items, errors, fetched_at: now }
}

pub(crate) async fn verify_account(id: i64) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?;
    let fallback = crate::account_region_id(id).unwrap_or_else(|_| "cn-huabei-9".into());
    let data = request("ctecs-global.ctapi.ctyun.cn", Method::GET, "/v4/region/list-regions", None, BTreeMap::new(), &access_key_id, &access_key_secret).await?;
    let mut regions = crate::array_at(&data, &["regionList"]).into_iter().filter_map(|item| item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str).filter(|value| !value.is_empty()).map(String::from)).collect::<Vec<_>>();
    if !regions.contains(&fallback) { regions.push(fallback.clone()); }
    regions.sort(); regions.dedup();
    if regions.is_empty() { return Err("未读取到可用地域，请检查 AccessKey、SecretKey 与 EOP 权限".into()); }
    Ok(json!({"provider": "ctyun", "verified": true, "region_count": regions.len(), "regions": regions, "default_region": fallback}))
}

pub(crate) async fn list_dns_records(id: i64, domain_name: &str, record_type: Option<String>, keyword: Option<String>) -> Result<Value, String> {
    if crate::account_cloud_type(id)? != "ctyun" { return Err("当前账号不是天翼云账号".into()); }
    let (access_key_id, access_key_secret) = crate::account_credentials(id)?; let zones = resource_items(id, "domain", &access_key_id, &access_key_secret).await; let zone = zones.items.iter().find(|item| item.get("DomainName").and_then(Value::as_str).is_some_and(|name| name.eq_ignore_ascii_case(domain_name))); let Some(zone_id) = zone.and_then(|item| item.get("ZoneId")).and_then(Value::as_str).filter(|value| !value.is_empty()) else { return Ok(json!({"items": [], "total": 0})); }; let region = zone.and_then(|item| item.get("_region_id")).and_then(Value::as_str).unwrap_or("cn-huabei-9"); let mut query = crate::string_params(&[("regionID", region.to_string()), ("zoneID", zone_id.to_string()), ("pageNo", "1".into()), ("pageSize", "100".into())]); if let Some(value) = keyword.filter(|value| !value.is_empty()) { query.insert("zoneRecordName".into(), value); } let result = request("ctvpc-global.ctapi.ctyun.cn", Method::GET, "/v4/private-zone-record/list", None, query, &access_key_id, &access_key_secret).await?; let expected_type = record_type.unwrap_or_default(); let display = |value: &Value| match value { Value::String(value) => value.clone(), Value::Null => "-".into(), _ => value.to_string() }; let items = crate::array_at(&result, &["zoneRecords"]).into_iter().filter(|item| expected_type.is_empty() || item.get("type").and_then(Value::as_str).is_some_and(|value| value.eq_ignore_ascii_case(&expected_type))).map(|item| json!({"RecordId": item.get("zoneRecordID").cloned().unwrap_or(json!("")), "Type": item.get("type").cloned().unwrap_or(json!("")), "RR": item.get("name").cloned().unwrap_or(json!("@")), "Value": item.get("value").map(|value| if let Value::Array(values) = value { values.iter().map(display).collect::<Vec<_>>().join(", ") } else { display(value) }).unwrap_or_default(), "TTL": item.get("TTL").cloned().unwrap_or(json!(0)), "Priority": "", "Line": "默认", "Status": "ENABLE"})).collect::<Vec<_>>(); let total = result.get("totalCount").cloned().unwrap_or(json!(items.len())); Ok(json!({"items": items, "total": total}))
}

fn ensure_ctyun_account(id: i64) -> Result<(String, String), String> {
    if crate::account_cloud_type(id)? != "ctyun" {
        return Err("当前账号不是天翼云账号".into());
    }
    crate::account_credentials(id)
}

fn validate_ctyun_target(region_id: &str, resource_id: &str) -> Result<(), String> {
    if region_id.trim().is_empty() || resource_id.trim().is_empty() {
        return Err("缺少服务器地域或实例 ID".into());
    }
    if region_id.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | '?' | '#'))
        || resource_id.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | '?' | '#'))
    {
        return Err("天翼云地域或实例 ID 参数无效".into());
    }
    Ok(())
}

pub(crate) async fn instance_action(id: i64, region_id: &str, instance_id: &str, action: &str, force_stop: bool) -> Result<Value, String> {
    validate_ctyun_target(region_id, instance_id)?;
    let (ak, sk) = ensure_ctyun_account(id)?;
    if action == "status" {
        let data = request(
            "ctecs-global.ctapi.ctyun.cn",
            Method::POST,
            "/v4/ecs/instance-status-list",
            Some(json!({"regionID": region_id, "instanceIDList": instance_id, "pageNo": 1, "pageSize": 10})),
            BTreeMap::new(),
            &ak,
            &sk,
        ).await?;
        let status = crate::array_at(&data, &["statusList"])
            .into_iter()
            .find(|item| item.get("instanceID").and_then(Value::as_str) == Some(instance_id))
            .and_then(|item| item.get("instanceStatus").and_then(Value::as_str))
            .unwrap_or("Unknown")
            .to_string();
        return Ok(json!({"status": status}));
    }
    let (path, payload) = match action {
        "start" => ("/v4/ecs/start-instance", json!({"regionID": region_id, "instanceID": instance_id})),
        "stop" => ("/v4/ecs/stop-instance", json!({"regionID": region_id, "instanceID": instance_id, "force": force_stop})),
        "reboot" => ("/v4/ecs/reboot-instance", json!({"regionID": region_id, "instanceID": instance_id, "force": force_stop})),
        _ => return Err("不支持的天翼云主机操作".into()),
    };
    request("ctecs-global.ctapi.ctyun.cn", Method::POST, path, Some(payload), BTreeMap::new(), &ak, &sk).await
}

pub(crate) async fn rename_instance(id: i64, region_id: &str, instance_id: &str, instance_name: &str) -> Result<String, String> {
    validate_ctyun_target(region_id, instance_id)?;
    let name = instance_name.trim();
    if name.chars().count() < 2 || name.chars().count() > 63 || name.chars().any(char::is_control) {
        return Err("天翼云主机显示名称长度需为 2 到 63 个字符".into());
    }
    let (ak, sk) = ensure_ctyun_account(id)?;
    let data = request(
        "ctecs-global.ctapi.ctyun.cn",
        Method::POST,
        "/v4/ecs/update-instance",
        Some(json!({"regionID": region_id, "instanceID": instance_id, "displayName": name})),
        BTreeMap::new(),
        &ak,
        &sk,
    ).await?;
    Ok(data.get("instanceID").and_then(Value::as_str).unwrap_or(instance_id).to_string())
}

pub(crate) async fn instance_disks(id: i64, region_id: &str, instance_id: &str) -> Result<Vec<Value>, String> {
    validate_ctyun_target(region_id, instance_id)?;
    let (ak, sk) = ensure_ctyun_account(id)?;
    let volumes = pages(
        |page| request(
            "ctecs-global.ctapi.ctyun.cn",
            Method::POST,
            "/v4/ecs/volume/list",
            Some(json!({"regionID": region_id, "instanceID": instance_id, "pageNo": page, "pageSize": 50})),
            BTreeMap::new(),
            &ak,
            &sk,
        ),
        &["results"],
        50,
    ).await?;
    Ok(volumes.into_iter().map(|disk| {
        let disk_id = disk.get("diskID").cloned().unwrap_or(json!(""));
        let disk_name = disk.get("diskName").filter(|v| v.as_str().is_some_and(|s| !s.is_empty())).cloned().unwrap_or_else(|| {
            if disk.get("isSystemVolume").and_then(Value::as_bool) == Some(true) { json!("系统盘") } else { disk_id.clone() }
        });
        let category = disk.get("diskDataType").or_else(|| disk.get("diskType")).cloned().unwrap_or(json!(""));
        let status = disk.get("diskType").cloned().unwrap_or_else(|| json!(if disk.get("isSystemVolume").and_then(Value::as_bool) == Some(true) { "系统盘" } else { "数据盘" }));
        json!({
            "DiskId": disk_id,
            "DiskName": disk_name,
            "Category": category,
            "Size": disk.get("diskSize").cloned().unwrap_or(json!(0)),
            "Status": status,
        })
    }).collect())
}

fn ctyun_rule_protocol(protocol: &str) -> Result<&'static str, String> {
    match protocol.trim().to_ascii_lowercase().as_str() {
        "tcp" => Ok("TCP"),
        "udp" => Ok("UDP"),
        "icmp" => Ok("ICMP"),
        "all" | "any" => Ok("ANY"),
        _ => Err("天翼云安全组仅支持 TCP、UDP、ICMP 或 ALL(ANY) 协议".into()),
    }
}

fn ctyun_rule_range(protocol: &str, ports: &str) -> Result<Option<String>, String> {
    if matches!(protocol, "ICMP" | "ANY") {
        return match ports.trim().to_ascii_lowercase().as_str() {
            "" | "-1/-1" | "all" | "any" | "1/65535" | "1-65535" => Ok(None),
            _ => Err("ICMP 与 ALL 协议不按端口控制，请使用 -1/-1".into()),
        };
    }
    let normalized = ports.trim().replace('-', "/");
    if matches!(normalized.as_str(), "-1/-1" | "all" | "any" | "") {
        return Ok(Some("1-65535".into()));
    }
    let (start_s, end_s) = normalized.split_once('/').ok_or("端口范围格式无效，请使用 80/80 或 8000/9000")?;
    let start = start_s.parse::<u16>().map_err(|_| "端口范围格式无效，请使用 80/80 或 8000/9000".to_string())?;
    let end = end_s.parse::<u16>().map_err(|_| "端口范围格式无效，请使用 80/80 或 8000/9000".to_string())?;
    if start == 0 || end < start {
        return Err("端口范围必须在 1 到 65535 之间".into());
    }
    Ok(Some(if start == end { format!("{start}-{start}") } else { format!("{start}-{end}") }))
}

fn ctyun_rule_source(source: &str) -> Result<(i32, String, &'static str), String> {
    let source = source.trim();
    if source.starts_with("sg-") {
        if source.len() > 64 || source.chars().any(char::is_control) {
            return Err("远端安全组 ID 无效".into());
        }
        return Ok((1, source.to_string(), "IPv4"));
    }
    if source.starts_with("pl-") {
        if source.len() > 64 || source.chars().any(char::is_control) {
            return Err("前缀列表 ID 无效".into());
        }
        return Ok((2, source.to_string(), "IPv4"));
    }
    let (ip, mask) = source.split_once('/').ok_or("来源地址必须是有效 CIDR（如 0.0.0.0/0）")?;
    let ip_addr = ip.parse::<std::net::IpAddr>().map_err(|_| "来源地址必须是有效 CIDR")?;
    let mask_num = mask.parse::<u8>().map_err(|_| "来源地址必须是有效 CIDR")?;
    let is_v6 = ip_addr.is_ipv6();
    if mask_num > if is_v6 { 128 } else { 32 } {
        return Err("来源地址掩码无效".into());
    }
    Ok((0, source.to_string(), if is_v6 { "IPv6" } else { "IPv4" }))
}

fn ctyun_validate_description(description: Option<String>) -> Result<String, String> {
    let desc = description.unwrap_or_default().trim().to_string();
    if desc.chars().count() > 128 || desc.chars().any(char::is_control) {
        return Err("安全组规则描述长度不能超过 128 个字符".into());
    }
    if desc.to_ascii_lowercase().starts_with("http:") || desc.to_ascii_lowercase().starts_with("https:") {
        return Err("天翼云安全组规则描述不能以 http: 或 https: 开头".into());
    }
    Ok(desc)
}

fn normalize_ctyun_rule(rule: &Value) -> Value {
    let protocol_raw = rule.get("protocol").and_then(Value::as_str).unwrap_or("ANY");
    let ip_protocol = if protocol_raw.eq_ignore_ascii_case("ANY") { "all".to_string() } else { protocol_raw.to_ascii_lowercase() };
    let range_raw = rule.get("range").and_then(Value::as_str).unwrap_or("").trim();
    let port_range = if matches!(ip_protocol.as_str(), "icmp" | "all") || range_raw.is_empty() || range_raw.eq_ignore_ascii_case("any") {
        "-1/-1".to_string()
    } else if let Some((s, e)) = range_raw.split_once('-') {
        format!("{s}/{e}")
    } else {
        format!("{range_raw}/{range_raw}")
    };
    let remote_sg = rule.get("remoteSecurityGroupID").and_then(Value::as_str).unwrap_or("").trim();
    let prefix_list = rule.get("prefixListID").and_then(Value::as_str).unwrap_or("").trim();
    let cidr = if !remote_sg.is_empty() || !prefix_list.is_empty() {
        ""
    } else {
        rule.get("destCidrIp").and_then(Value::as_str).unwrap_or("").trim()
    };
    json!({
        "SecurityGroupRuleId": rule.get("id").cloned().unwrap_or(json!("")),
        "Direction": rule.get("direction").cloned().unwrap_or(json!("ingress")),
        "IpProtocol": ip_protocol,
        "PortRange": port_range,
        "SourceCidrIp": cidr,
        "SourceGroupId": remote_sg,
        "SourcePrefixListId": prefix_list,
        "Policy": rule.get("action").and_then(Value::as_str).unwrap_or("accept").to_ascii_lowercase(),
        "Priority": rule.get("priority").cloned().unwrap_or(json!(1)),
        "Description": rule.get("description").cloned().unwrap_or(json!("")),
        "Ethertype": rule.get("ethertype").cloned().unwrap_or(json!("IPv4")),
        "UpdateTime": rule.get("createTime").cloned().unwrap_or(json!("")),
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CtyunIngressSpec {
    action: &'static str,
    priority: i32,
    protocol: &'static str,
    range: Option<String>,
    remote_type: i32,
    source_val: String,
    ethertype: &'static str,
    description: String,
}

impl CtyunIngressSpec {
    fn same_traffic_fields(&self, other: &Self) -> bool {
        self.action == other.action
            && self.priority == other.priority
            && self.protocol == other.protocol
            && self.range == other.range
            && self.remote_type == other.remote_type
            && self.source_val == other.source_val
    }

    fn to_rule_json(&self) -> Value {
        let mut rule = json!({
            "direction": "ingress",
            "remoteType": self.remote_type,
            "action": self.action,
            "priority": self.priority,
            "protocol": self.protocol,
            "ethertype": self.ethertype,
            "description": self.description,
        });
        if let Some(ref r) = self.range {
            rule["range"] = json!(r);
        }
        match self.remote_type {
            1 => { rule["remoteSecurityGroupID"] = json!(self.source_val); }
            2 => { rule["prefixListID"] = json!(self.source_val); }
            _ => { rule["destCidrIp"] = json!(self.source_val); }
        }
        rule
    }
}

fn ctyun_ingress_spec_from_input(
    ip_protocol: &str,
    port_range: &str,
    source_cidr_ip: &str,
    description: Option<String>,
    policy: Option<&str>,
    priority: Option<i32>,
) -> Result<CtyunIngressSpec, String> {
    let protocol = ctyun_rule_protocol(ip_protocol)?;
    let range = ctyun_rule_range(protocol, port_range)?;
    let (remote_type, source_val, ethertype) = ctyun_rule_source(source_cidr_ip)?;
    let desc = ctyun_validate_description(description)?;
    let action = match policy.unwrap_or("accept").trim().to_ascii_lowercase().as_str() {
        "drop" => "drop",
        _ => "accept",
    };
    Ok(CtyunIngressSpec {
        action,
        priority: priority.unwrap_or(100).clamp(1, 100),
        protocol,
        range,
        remote_type,
        source_val,
        ethertype,
        description: desc,
    })
}

fn ctyun_ingress_spec_from_raw(rule: &Value) -> Result<CtyunIngressSpec, String> {
    let protocol = ctyun_rule_protocol(rule.get("protocol").and_then(Value::as_str).unwrap_or("ANY"))?;
    let range_raw = rule.get("range").and_then(Value::as_str).unwrap_or("").trim();
    let port_range = if matches!(protocol, "ICMP" | "ANY") || range_raw.is_empty() || range_raw.eq_ignore_ascii_case("any") {
        "-1/-1".to_string()
    } else if let Some((s, e)) = range_raw.split_once('-') {
        format!("{s}/{e}")
    } else {
        format!("{range_raw}/{range_raw}")
    };
    let range = ctyun_rule_range(protocol, &port_range)?;
    let remote_sg = rule.get("remoteSecurityGroupID").and_then(Value::as_str).unwrap_or("").trim();
    let prefix_list = rule.get("prefixListID").and_then(Value::as_str).unwrap_or("").trim();
    let cidr = rule.get("destCidrIp").and_then(Value::as_str).unwrap_or("").trim();
    let (remote_type, source_val, default_eth) = if !remote_sg.is_empty() {
        (1, remote_sg.to_string(), "IPv4")
    } else if !prefix_list.is_empty() {
        (2, prefix_list.to_string(), "IPv4")
    } else {
        (0, cidr.to_string(), if cidr.contains(':') { "IPv6" } else { "IPv4" })
    };
    let ethertype = if rule.get("ethertype").and_then(Value::as_str).is_some_and(|v| v.eq_ignore_ascii_case("IPv6")) {
        "IPv6"
    } else {
        default_eth
    };
    let action = if rule.get("action").and_then(Value::as_str).unwrap_or("accept").trim().eq_ignore_ascii_case("drop") {
        "drop"
    } else {
        "accept"
    };
    let priority = rule.get("priority").and_then(Value::as_i64).unwrap_or(1).clamp(1, 100) as i32;
    let description = rule.get("description").and_then(Value::as_str).unwrap_or("").to_string();
    Ok(CtyunIngressSpec { action, priority, protocol, range, remote_type, source_val, ethertype, description })
}

fn is_ctyun_duplicate_rule_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    message.contains("已存在")
        || message.contains("重复")
        || message.contains("相同")
        || lower.contains("exist")
        || lower.contains("duplicate")
        || lower.contains("conflict")
}

async fn query_region_security_groups(ak: &str, sk: &str, region_id: &str, instance_id: Option<&str>) -> Result<Vec<Value>, String> {
    let new_res = pages(
        |page| {
            let mut params = crate::string_params(&[
                ("regionID", region_id.to_string()),
                ("pageNumber", page.to_string()),
                ("pageSize", "50".into()),
            ]);
            if let Some(inst) = instance_id.filter(|s| !s.is_empty()) {
                params.insert("instanceID".into(), inst.to_string());
            }
            request("ctvpc-global.ctapi.ctyun.cn", Method::GET, "/v4/vpc/new-query-security-groups", None, params, ak, sk)
        },
        &["securityGroups"],
        50,
    ).await;
    if let Ok(items) = new_res {
        return Ok(items);
    }
    let mut legacy_params = crate::string_params(&[
        ("regionID", region_id.to_string()),
        ("pageNo", "1".into()),
        ("pageSize", "50".into()),
    ]);
    if let Some(inst) = instance_id.filter(|s| !s.is_empty()) {
        legacy_params.insert("instanceID".into(), inst.to_string());
    }
    let data = request("ctvpc-global.ctapi.ctyun.cn", Method::GET, "/v4/vpc/query-security-groups", None, legacy_params, ak, sk).await?;
    Ok(match &data {
        Value::Array(items) => items.clone(),
        _ => {
            let mut items: Vec<Value> = crate::array_at(&data, &["results"]).into_iter().cloned().collect();
            if items.is_empty() {
                items = crate::array_at(&data, &["securityGroups"]).into_iter().cloned().collect();
            }
            items
        }
    })
}

pub(crate) async fn list_security_groups(id: i64, region_id: &str, instance_id: &str, security_group_id: Option<String>) -> Result<Value, String> {
    let (ak, sk) = ensure_ctyun_account(id)?;
    let trimmed_instance = instance_id.trim();
    let trimmed_region = region_id.trim();
    let requested_sg = security_group_id.as_deref().map(str::trim).filter(|s| !s.is_empty());

    // 账号级安全组管理模式：instance_id 为空
    if trimmed_instance.is_empty() {
        // 指定了安全组 ID：直接查询该安全组的规则（用于规则管理弹窗）
        if let Some(sg_id) = requested_sg {
            validate_ctyun_target(trimmed_region, sg_id)?;
            let attr = request(
                "ctvpc-global.ctapi.ctyun.cn",
                Method::GET,
                "/v4/vpc/describe-security-group-attribute",
                None,
                crate::string_params(&[("regionID", trimmed_region.to_string()), ("securityGroupID", sg_id.to_string()), ("direction", "ingress".into())]),
                &ak,
                &sk,
            ).await?;
            let sg_name = attr.get("securityGroupName").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(sg_id);
            let sg_desc = attr.get("description").and_then(Value::as_str).unwrap_or("");
            let vpc_id = attr.get("vpcID").or_else(|| attr.get("vpcId")).and_then(Value::as_str).unwrap_or("");
            let vpc_name = attr.get("vpcName").and_then(Value::as_str).unwrap_or("");
            let rules = crate::array_at(&attr, &["securityGroupRuleList"])
                .into_iter()
                .filter(|r| r.get("direction").and_then(Value::as_str).map(|d| d.eq_ignore_ascii_case("ingress")).unwrap_or(true))
                .map(normalize_ctyun_rule)
                .collect::<Vec<_>>();
            let groups = vec![json!({
                "SecurityGroupId": sg_id,
                "SecurityGroupName": sg_name,
                "Description": sg_desc,
                "VpcId": vpc_id,
                "VpcName": vpc_name,
                "RegionId": trimmed_region,
                "NicType": "intranet",
            })];
            return Ok(json!({"groups": groups, "selectedSecurityGroupId": sg_id, "rules": rules}));
        }

        // 未指定安全组 ID：列出账号下所有安全组（支持按 region_id 过滤或自动探测）
        let mut target_regions: Vec<String> = Vec::new();
        let mut region_names: BTreeMap<String, String> = BTreeMap::new();
        if let Ok(data) = request("ctecs-global.ctapi.ctyun.cn", Method::GET, "/v4/region/list-regions", None, BTreeMap::new(), &ak, &sk).await {
            region_names = extract_ctyun_region_names(&data);
            if trimmed_region.is_empty() {
                if let Ok(default_region) = crate::account_region_id(id) {
                    if !default_region.trim().is_empty() {
                        target_regions.push(default_region.trim().to_string());
                    }
                }
                for r in crate::array_at(&data, &["regionList"]).into_iter()
                    .filter(|item| item.get("openapiAvailable").and_then(Value::as_bool) != Some(false))
                    .filter_map(|item| item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str))
                {
                    if !target_regions.iter().any(|x| x == r) {
                        target_regions.push(r.to_string());
                    }
                }
            }
        } else if trimmed_region.is_empty() {
            if let Ok(default_region) = crate::account_region_id(id) {
                if !default_region.trim().is_empty() {
                    target_regions.push(default_region.trim().to_string());
                }
            }
        }
        if !trimmed_region.is_empty() {
            target_regions.push(trimmed_region.to_string());
        }

        let mut all_groups: Vec<Value> = Vec::new();
        let mut join_set = tokio::task::JoinSet::new();
        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
        for reg in target_regions.clone() {
            let permit = sem.clone().acquire_owned().await.map_err(|_| "并发调度失败".to_string())?;
            let ak_c = ak.clone();
            let sk_c = sk.clone();
            join_set.spawn(async move {
                let _permit = permit;
                let data = query_region_security_groups(&ak_c, &sk_c, &reg, None).await;
                (reg, data)
            });
        }
        while let Some(joined) = join_set.join_next().await {
            let Ok((reg, Ok(list))) = joined else { continue };
            let reg_name = region_names.get(&reg).cloned().unwrap_or_default();
            for g in list {
                let gid = g.get("id").or_else(|| g.get("securityGroupID")).and_then(Value::as_str).unwrap_or("");
                if gid.is_empty() { continue; }
                let name = g.get("securityGroupName").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(gid);
                let desc = g.get("description").and_then(Value::as_str).unwrap_or("");
                let vpc_id = g.get("vpcID").or_else(|| g.get("vpcId")).and_then(Value::as_str).unwrap_or("");
                let vpc_name = g.get("vpcName").and_then(Value::as_str).unwrap_or("");
                let create_time = g.get("creationTime").or_else(|| g.get("createTime")).or_else(|| g.get("createdTime")).and_then(Value::as_str).unwrap_or("");
                let project_id = g.get("projectID").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or("default");
                let vm_count = g.get("vmNum")
                    .or_else(|| g.get("instanceNum"))
                    .or_else(|| g.get("instanceCount"))
                    .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()));
                let mut entry = json!({
                    "SecurityGroupId": gid,
                    "SecurityGroupName": name,
                    "Description": desc,
                    "VpcId": vpc_id,
                    "VpcName": vpc_name,
                    "RegionId": reg,
                    "CreateTime": create_time,
                    "ProjectId": project_id,
                    "InstanceCount": vm_count,
                    "NicType": "intranet",
                });
                if !reg_name.is_empty() {
                    if let Some(obj) = entry.as_object_mut() {
                        obj.insert("RegionName".into(), json!(reg_name));
                        obj.insert("_region_name".into(), json!(reg_name));
                    }
                }
                all_groups.push(entry);
            }
        }
        return Ok(json!({"groups": all_groups, "selectedSecurityGroupId": "", "rules": [], "regions": target_regions}));
    }

    validate_ctyun_target(trimmed_region, trimmed_instance)?;
    let detail = request(
        "ctecs-global.ctapi.ctyun.cn",
        Method::GET,
        "/v4/ecs/instance-details",
        None,
        crate::string_params(&[("regionID", region_id.to_string()), ("instanceID", instance_id.to_string())]),
        &ak,
        &sk,
    ).await?;
    let mut group_ids: Vec<String> = crate::array_at(&detail, &["secGroupList"])
        .into_iter()
        .filter_map(|g| g.get("securityGroupID").and_then(Value::as_str).map(String::from))
        .filter(|s| !s.is_empty())
        .collect();
    if group_ids.is_empty() {
        for nic in crate::array_at(&detail, &["networkCardList"]) {
            for sg in crate::array_at(nic, &["securityGroup"]).into_iter().filter_map(Value::as_str) {
                if !sg.is_empty() && !group_ids.contains(&sg.to_string()) {
                    group_ids.push(sg.to_string());
                }
            }
        }
    }
    if group_ids.is_empty() {
        return Ok(json!({"groups": [], "selectedSecurityGroupId": "", "rules": []}));
    }
    let queried_list = query_region_security_groups(&ak, &sk, region_id, Some(instance_id)).await.unwrap_or_default();
    let mut groups = Vec::new();
    for gid in &group_ids {
        let matched = queried_list.iter().find(|g| g.get("id").or_else(|| g.get("securityGroupID")).and_then(Value::as_str) == Some(gid.as_str()));
        let fallback_name = crate::array_at(&detail, &["secGroupList"])
            .into_iter()
            .find(|g| g.get("securityGroupID").and_then(Value::as_str) == Some(gid.as_str()))
            .and_then(|g| g.get("securityGroupName").and_then(Value::as_str))
            .unwrap_or(gid.as_str());
        groups.push(json!({
            "SecurityGroupId": gid,
            "SecurityGroupName": matched.and_then(|g| g.get("securityGroupName")).and_then(Value::as_str).unwrap_or(fallback_name),
            "Description": matched.and_then(|g| g.get("description")).and_then(Value::as_str).unwrap_or(""),
            "VpcId": matched.and_then(|g| g.get("vpcID").or_else(|| g.get("vpcId"))).and_then(Value::as_str).unwrap_or(""),
            "VpcName": matched.and_then(|g| g.get("vpcName")).and_then(Value::as_str).unwrap_or(""),
            "NicType": "intranet",
        }));
    }
    let selected = security_group_id
        .filter(|v| group_ids.iter().any(|g| g == v))
        .unwrap_or_else(|| group_ids[0].clone());
    let attr = request(
        "ctvpc-global.ctapi.ctyun.cn",
        Method::GET,
        "/v4/vpc/describe-security-group-attribute",
        None,
        crate::string_params(&[("regionID", region_id.to_string()), ("securityGroupID", selected.clone()), ("direction", "ingress".into())]),
        &ak,
        &sk,
    ).await?;
    let rules = crate::array_at(&attr, &["securityGroupRuleList"])
        .into_iter()
        .filter(|r| r.get("direction").and_then(Value::as_str).map(|d| d.eq_ignore_ascii_case("ingress")).unwrap_or(true))
        .map(normalize_ctyun_rule)
        .collect::<Vec<_>>();
    Ok(json!({"groups": groups, "selectedSecurityGroupId": selected, "rules": rules}))
}

async fn create_ctyun_ingress_rule(
    ak: &str,
    sk: &str,
    region_id: &str,
    security_group_id: &str,
    spec: &CtyunIngressSpec,
) -> Result<String, String> {
    let payload = json!({
        "regionID": region_id,
        "securityGroupID": security_group_id,
        "securityGroupRules": [spec.to_rule_json()],
        "clientToken": Uuid::new_v4().to_string(),
    });
    let res = request("ctvpc-global.ctapi.ctyun.cn", Method::POST, "/v4/vpc/create-security-group-ingress", Some(payload), BTreeMap::new(), ak, sk).await?;
    Ok(res.get("sgRuleIds").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str).unwrap_or("").to_string())
}

async fn revoke_ctyun_ingress_rule(
    ak: &str,
    sk: &str,
    region_id: &str,
    security_group_id: &str,
    rule_id: &str,
) -> Result<(), String> {
    let payload = json!({
        "regionID": region_id,
        "securityGroupID": security_group_id,
        "securityGroupRuleID": rule_id,
        "clientToken": Uuid::new_v4().to_string(),
    });
    request("ctvpc-global.ctapi.ctyun.cn", Method::POST, "/v4/vpc/revoke-security-group-ingress", Some(payload), BTreeMap::new(), ak, sk).await?;
    Ok(())
}

pub(crate) async fn authorize_security_group_rule(
    id: i64,
    region_id: &str,
    security_group_id: &str,
    ip_protocol: String,
    port_range: String,
    source_cidr_ip: String,
    description: Option<String>,
    policy: Option<String>,
    priority: Option<i32>,
) -> Result<String, String> {
    validate_ctyun_target(region_id, security_group_id)?;
    let (ak, sk) = ensure_ctyun_account(id)?;
    let spec = ctyun_ingress_spec_from_input(&ip_protocol, &port_range, &source_cidr_ip, description, policy.as_deref(), priority)?;
    create_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, &spec).await
}

pub(crate) async fn modify_security_group_rule(
    id: i64,
    region_id: &str,
    security_group_id: &str,
    rule_id: &str,
    ip_protocol: String,
    port_range: String,
    source_cidr_ip: String,
    description: Option<String>,
    policy: String,
    priority: i32,
) -> Result<String, String> {
    validate_ctyun_target(region_id, security_group_id)?;
    let rule_id = rule_id.trim();
    if rule_id.is_empty() {
        return Err("缺少天翼云安全组规则 ID".into());
    }
    let (ak, sk) = ensure_ctyun_account(id)?;
    let updated = ctyun_ingress_spec_from_input(&ip_protocol, &port_range, &source_cidr_ip, description, Some(&policy), Some(priority))?;

    let attr = request(
        "ctvpc-global.ctapi.ctyun.cn",
        Method::GET,
        "/v4/vpc/describe-security-group-attribute",
        None,
        crate::string_params(&[("regionID", region_id.to_string()), ("securityGroupID", security_group_id.to_string()), ("direction", "ingress".into())]),
        &ak,
        &sk,
    ).await?;
    let current_raw = crate::array_at(&attr, &["securityGroupRuleList"])
        .into_iter()
        .find(|r| r.get("id").and_then(Value::as_str).is_some_and(|v| v == rule_id))
        .ok_or("安全组规则不存在或已删除，请刷新后重试")?;
    let original = ctyun_ingress_spec_from_raw(current_raw)?;

    if original == updated {
        return Ok(rule_id.to_string());
    }

    // 天翼云 /v4/vpc/modify-security-group-ingress 仅更新描述字段，会静默忽略 action/priority/protocol/range/source。
    if original.same_traffic_fields(&updated) {
        let payload = json!({
            "regionID": region_id,
            "securityGroupID": security_group_id,
            "securityGroupRuleID": rule_id,
            "description": updated.description,
            "clientToken": Uuid::new_v4().to_string(),
        });
        request("ctvpc-global.ctapi.ctyun.cn", Method::POST, "/v4/vpc/modify-security-group-ingress", Some(payload), BTreeMap::new(), &ak, &sk).await?;
        return Ok(rule_id.to_string());
    }

    // 策略/优先级/协议/端口/来源变更：采用“先建后删”替换（冲突时退回“先删后建并在失败时恢复原规则”）。
    match create_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, &updated).await {
        Ok(created_id) => {
            if let Err(revoke_err) = revoke_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, rule_id).await {
                let mut rollback_id = created_id;
                if rollback_id.is_empty() {
                    if let Ok(latest) = request(
                        "ctvpc-global.ctapi.ctyun.cn",
                        Method::GET,
                        "/v4/vpc/describe-security-group-attribute",
                        None,
                        crate::string_params(&[("regionID", region_id.to_string()), ("securityGroupID", security_group_id.to_string()), ("direction", "ingress".into())]),
                        &ak,
                        &sk,
                    ).await {
                        rollback_id = crate::array_at(&latest, &["securityGroupRuleList"])
                            .into_iter()
                            .filter_map(|r| {
                                let rid = r.get("id").and_then(Value::as_str)?;
                                if rid != rule_id && ctyun_ingress_spec_from_raw(r).ok().as_ref().is_some_and(|s| s == &updated) {
                                    Some(rid.to_string())
                                } else {
                                    None
                                }
                            })
                            .next()
                            .unwrap_or_default();
                    }
                }
                if !rollback_id.is_empty() {
                    let _ = revoke_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, &rollback_id).await;
                }
                return Err(format!("删除原规则失败，请刷新列表核实规则状态（{revoke_err}）"));
            }
            Ok(if created_id.is_empty() { rule_id.to_string() } else { created_id })
        }
        Err(create_err) if is_ctyun_duplicate_rule_error(&create_err) => {
            revoke_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, rule_id).await?;
            match create_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, &updated).await {
                Ok(created_id) => Ok(if created_id.is_empty() { rule_id.to_string() } else { created_id }),
                Err(replace_err) => {
                    if create_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, &original).await.is_ok() {
                        Err(format!("修改未完成，已恢复原规则（{replace_err}）"))
                    } else {
                        Err(format!("修改未完成且原规则恢复失败，请立即在天翼云控制台核实并恢复规则（{replace_err}）"))
                    }
                }
            }
        }
        Err(create_err) => Err(create_err),
    }
}

pub(crate) async fn revoke_security_group_rule(id: i64, region_id: &str, security_group_id: &str, rule_id: &str) -> Result<String, String> {
    validate_ctyun_target(region_id, security_group_id)?;
    let rule_id = rule_id.trim();
    if rule_id.is_empty() {
        return Err("缺少天翼云安全组规则 ID".into());
    }
    let (ak, sk) = ensure_ctyun_account(id)?;
    revoke_ctyun_ingress_rule(&ak, &sk, region_id, security_group_id, rule_id).await?;
    Ok(rule_id.to_string())
}

#[cfg(test)]
mod security_group_tests {
    use super::*;

    #[test]
    fn detects_policy_change_vs_description_only_change() {
        let raw = json!({
            "id": "rule-1",
            "action": "accept",
            "priority": 2,
            "protocol": "TCP",
            "range": "80",
            "destCidrIp": "0.0.0.0/0",
            "ethertype": "IPv4",
            "description": ""
        });
        let original = ctyun_ingress_spec_from_raw(&raw).unwrap();
        let desc_only = ctyun_ingress_spec_from_input("tcp", "80/80", "0.0.0.0/0", Some("HTTP".into()), Some("accept"), Some(2)).unwrap();
        assert!(original.same_traffic_fields(&desc_only));
        assert_ne!(original, desc_only);

        let policy_changed = ctyun_ingress_spec_from_input("tcp", "80/80", "0.0.0.0/0", None, Some("drop"), Some(2)).unwrap();
        assert!(!original.same_traffic_fields(&policy_changed));
        assert_eq!(policy_changed.to_rule_json()["action"], "drop");
        assert_eq!(policy_changed.to_rule_json()["range"], "80-80");
    }

    #[test]
    fn normalizes_sg_reference_without_treating_uuid_as_cidr() {
        let normalized = normalize_ctyun_rule(&json!({
            "id": "rule-sg",
            "action": "accept",
            "protocol": "ANY",
            "range": "Any",
            "destCidrIp": "5b69674c-9139-4879-a94a-64042e2265f5",
            "remoteSecurityGroupID": "5b69674c-9139-4879-a94a-64042e2265f5"
        }));
        assert_eq!(normalized["SourceCidrIp"], "");
        assert_eq!(normalized["SourceGroupId"], "5b69674c-9139-4879-a94a-64042e2265f5");
        assert_eq!(normalized["PortRange"], "-1/-1");
    }

    #[test]
    fn normalizes_vpc_network_with_subnets_and_instance_vpc_fields() {
        let subnet = vpc_subnet(&json!({
            "subnetID": "subnet-1",
            "name": "app-subnet",
            "vpcID": "vpc-1",
            "CIDR": "192.168.1.0/24",
            "gatewayIP": "192.168.1.1",
            "availableIPCount": 250
        }));
        let mut by_vpc = BTreeMap::new();
        by_vpc.insert("vpc-1".to_string(), vec![subnet]);
        let vpc = vpc_network(&json!({
            "vpcID": "vpc-1",
            "name": "prod-vpc",
            "CIDR": "192.168.0.0/16",
            "description": "生产专有网络"
        }), "200000001852", &by_vpc);
        assert_eq!(vpc["AssetId"], "vpc-1");
        assert_eq!(vpc["VpcId"], "vpc-1");
        assert_eq!(vpc["CidrBlock"], "192.168.0.0/16");
        assert_eq!(vpc["SubnetCount"], 1);
        assert_eq!(vpc["Subnets"][0]["SubnetId"], "subnet-1");

        let ecs = instance(&json!({
            "instanceID": "ecs-1",
            "displayName": "web-01",
            "vpcID": "vpc-1",
            "addresses": [{ "vpcName": "prod-vpc", "addressList": [] }],
            "subnetIDList": ["subnet-1"]
        }), "200000001852");
        assert_eq!(ecs["VpcId"], "vpc-1");
        assert_eq!(ecs["VpcName"], "prod-vpc");
        assert_eq!(ecs["SubnetId"], "subnet-1");
    }
}
