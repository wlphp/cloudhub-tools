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
    let query = query.into_iter().map(|(key, value)| format!("{}={}", crate::rpc_encode(&key), crate::rpc_encode(&value))).collect::<Vec<_>>().join("&");
    let body = match payload { Some(value) => serde_json::to_string(&value).map_err(|error| format!("天翼云请求序列化失败: {error}"))?, None => String::new() };
    let datetime = Utc::now().format("%Y%m%dT%H%M%SZ").to_string(); let request_id = Uuid::new_v4().to_string(); let payload_hash = format!("{:x}", Sha256::digest(body.as_bytes()));
    let string_to_sign = format!("ctyun-eop-request-id:{request_id}\neop-date:{datetime}\n\n{query}\n{payload_hash}");
    let date_key = sign(access_key_secret.as_bytes(), &datetime)?; let ak_key = sign(&date_key, access_key_id)?; let signing_key = sign(&ak_key, &datetime[..8])?; let signature = B64.encode(sign(&signing_key, &string_to_sign)?);
    let authorization = format!("{access_key_id} Headers=ctyun-eop-request-id;eop-date Signature={signature}");
    let url = format!("https://{endpoint}{path}{}", if query.is_empty() { String::new() } else { format!("?{query}") });
    let mut request = reqwest::Client::new().request(method, url).header("ctyun-eop-request-id", request_id).header("Eop-date", datetime).header("Eop-Authorization", authorization).timeout(std::time::Duration::from_secs(25));
    for (key, value) in extra_headers { request = request.header(key, value); }
    if !body.is_empty() { request = request.header("Content-Type", "application/json").body(body); }
    let response = request.send().await.map_err(|error| format!("天翼云请求失败: {error}"))?; let status = response.status(); let text = response.text().await.map_err(|error| format!("天翼云返回读取失败: {error}"))?; let data: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({"message": text}));
    let code = data.get("code").or_else(|| data.get("statusCode")).and_then(|value| match value { Value::String(value) => Some(value.clone()), Value::Number(value) => Some(value.to_string()), _ => None }).unwrap_or_default();
    if !status.is_success() || (!code.is_empty() && !["0", "200", "800", "Success", "SUCCESS"].contains(&code.as_str())) { let message = data.get("message").or_else(|| data.get("msg")).or_else(|| data.pointer("/error/message")).and_then(Value::as_str).unwrap_or_else(|| if code.is_empty() { "天翼云 API 返回错误" } else { &code }); return Err(message.into()); }
    Ok(data.get("returnObj").or_else(|| data.get("result")).cloned().unwrap_or(data))
}

pub(crate) fn instance(item: &Value, region: &str) -> Value {
    let mut value = item.clone();
    if let Value::Object(ref mut target) = value {
        let instance_id = item.get("InstanceID").or_else(|| item.get("instanceID")).or_else(|| item.get("ResourceID")).or_else(|| item.get("resourceID")).cloned().unwrap_or(json!(""));
        let name = item.get("InstanceName").or_else(|| item.get("instanceName")).or_else(|| item.get("DisplayName")).or_else(|| item.get("displayName")).cloned().unwrap_or(instance_id.clone());
        let status = item.get("InstanceStatus").or_else(|| item.get("instanceStatus")).or_else(|| item.get("State")).or_else(|| item.get("state")).cloned().unwrap_or(json!(""));
        target.insert("InstanceId".into(), instance_id); target.insert("InstanceName".into(), name); target.insert("InstanceStatus".into(), status.clone()); target.insert("Status".into(), status);
        target.insert("PublicIpAddress".into(), item.get("FloatingIP").or_else(|| item.get("floatingIP")).or_else(|| item.get("PublicIP")).or_else(|| item.get("publicIP")).cloned().unwrap_or(json!("")));
        target.insert("PrivateIpAddress".into(), item.get("PrivateIP").or_else(|| item.get("privateIP")).or_else(|| item.get("FixedIP")).or_else(|| item.get("fixedIP")).cloned().unwrap_or(json!("")));
        target.insert("VpcId".into(), item.get("VpcID").or_else(|| item.get("vpcID")).or_else(|| item.get("VpcId")).cloned().unwrap_or(json!("")));
        target.insert("InstanceType".into(), item.get("InstanceType").or_else(|| item.get("instanceType")).or_else(|| item.get("FlavorName")).or_else(|| item.get("flavorName")).cloned().unwrap_or(json!("")));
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
        method.as_str(), path, query_text, canonical_headers.trim_end_matches('\n'), signed_headers, payload_hash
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
    let mut request = reqwest::Client::new().request(method, url)
        .header("Host", host)
        .header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", datetime)
        .header("Authorization", authorization)
        .timeout(std::time::Duration::from_secs(25));
    for (key, value) in headers {
        if key != "host" && key != "x-amz-content-sha256" && key != "x-amz-date" {
            request = request.header(key, value);
        }
    }
    if !body.is_empty() { request = request.body(body); }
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
        "{method}\n{path}\n\n{}\n{signed_headers}\n{payload_hash}",
        canonical_headers.trim_end_matches('\n')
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
    let mut request = reqwest::Client::new().put(format!("https://{host}{path}"))
        .header("Host", host).header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", datetime).header("Content-Type", "application/octet-stream")
        .header("Content-Length", metadata.len()).header("Authorization", authorization);
    for (name, value) in extra { request = request.header(name, value); }
    let response = request.body(reqwest::Body::wrap_stream(ReaderStream::new(file)))
        .timeout(std::time::Duration::from_secs(60 * 60)).send().await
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
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "创建天翼云 ZOS 客户端失败".to_string())?;
    let response = client.get(format!("https://{host}{path}")).header("Host", host)
        .header("x-amz-content-sha256", payload_hash).header("x-amz-date", datetime)
        .header("Authorization", authorization).timeout(std::time::Duration::from_secs(60 * 60))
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
        let grantee = crate::xml_blocks(&grant, "Grantee").into_iter().next().unwrap_or_default();
        matches!(crate::xml_text(&grantee, "URI").as_str(), "http://acs.amazonaws.com/groups/global/AllUsers" | "http://acs.amazonaws.com/groups/global/AuthenticatedUsers")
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

pub(crate) async fn resource_items(id: i64, resource_type: &str, access_key_id: &str, access_key_secret: &str) -> ResourceResponse {
    let now = chrono::Utc::now().timestamp_millis(); let mut items = Vec::new(); let mut errors = Vec::new();
    let fallback = crate::account_region_id(id).unwrap_or_else(|_| "cn-huabei-9".into());
    let regions = match request("ctecs-global.ctapi.ctyun.cn", Method::GET, "/v4/region/list-regions", None, BTreeMap::new(), access_key_id, access_key_secret).await { Ok(data) => { let mut values = crate::array_at(&data, &["regionList"]).into_iter().filter_map(|item| item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str).filter(|value| !value.is_empty()).map(String::from)).collect::<Vec<_>>(); values.push(fallback.clone()); values.sort(); values.dedup(); values }, Err(_) => vec![fallback] };
    match resource_type {
        "ecs" => for region in &regions { let region_id = region.clone(); match pages(|page| request("ctecs-global.ctapi.ctyun.cn", Method::POST, "/v4/ecs/list-instances", Some(json!({"regionID": region_id, "pageNo": page, "pageSize": 100})), BTreeMap::new(), access_key_id, access_key_secret), &["results"], 100).await { Ok(values) => items.extend(values.iter().map(|item| instance(item, region))), Err(error) => errors.push(format!("{region}: {error}")) } },
        "domain" => for region in &regions { let region_id = region.clone(); match pages(|page| request("ctvpc-global.ctapi.ctyun.cn", Method::GET, "/v4/private-zone/list", None, crate::string_params(&[("regionID", region_id.clone()), ("pageNo", page.to_string()), ("pageSize", "50".into())]), access_key_id, access_key_secret), &["zones"], 50).await { Ok(values) => items.extend(values.iter().map(|item| domain(item, region))), Err(error) => errors.push(format!("{region}: {error}")) } },
        "rds" => for region in &regions { let region_id = region.clone(); match pages(|page| request_with_headers("rds2-global.ctapi.ctyun.cn", Method::POST, "/RDS2/v1/open-api/instance/instance-list", Some(json!({"pageNow": page, "pageSize": 100})), BTreeMap::new(), crate::string_params(&[("regionId", region_id.clone())]), access_key_id, access_key_secret), &["list"], 100).await { Ok(values) => items.extend(values.iter().map(|item| rds(item, region))), Err(error) => errors.push(format!("{region}: {error}")) } },
        "redis" => for region in &regions { let region_id = region.clone(); match pages(|page| request_with_headers("dcs2-global.ctapi.ctyun.cn", Method::GET, "/v2/instanceManageMgrServant/describeInstances", None, crate::string_params(&[("pageIndex", page.to_string()), ("pageSize", "100".into())]), crate::string_params(&[("regionId", region_id.clone())]), access_key_id, access_key_secret), &["rows"], 100).await { Ok(values) => items.extend(values.iter().map(|item| redis(item, region))), Err(error) => errors.push(format!("{region}: {error}")) } },
        "oss" => match request("zos-global.ctapi.ctyun.cn", Method::GET, "/v4/oss/list-regions", None, BTreeMap::new(), access_key_id, access_key_secret).await { Ok(data) => { let mut oss_regions = crate::array_at(&data, &[]).into_iter().filter_map(|item| item.get("regionID").or_else(|| item.get("RegionID")).and_then(Value::as_str).map(String::from)).collect::<Vec<_>>(); oss_regions.push("public".into()); oss_regions.sort(); oss_regions.dedup(); for region in oss_regions { match pages(|page| request("zos-global.ctapi.ctyun.cn", Method::GET, "/v4/oss/list-buckets", None, crate::string_params(&[("regionID", region.clone()), ("pageNo", page.to_string()), ("pageSize", "50".into())]), access_key_id, access_key_secret), &["bucketList"], 50).await { Ok(values) => items.extend(values.iter().map(|item| bucket(item, &region))), Err(error) => errors.push(format!("{region}: {error}")) } } }, Err(error) => errors.push(error) },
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
