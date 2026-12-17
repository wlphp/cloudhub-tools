use serde::Serialize;
use serde_json::{json, Value};
use crate::core::error::PlatformResult;
use std::{
    net::{IpAddr, UdpSocket},
    time::{Duration, Instant},
};
use crate::core::storage::open_db;
use rusqlite::OptionalExtension;

static QUERY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub(crate) fn list_ip_locations() -> PlatformResult<Vec<Value>> {
    let conn = open_db()?;
    let mut stmt = conn.prepare("SELECT result_json FROM ip_location_cache").map_err(|_| "读取归属地缓存失败")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|_| "读取归属地缓存失败")?;
    rows.map(|row| {
        let raw = row.map_err(|_| "读取归属地缓存失败")?;
        serde_json::from_str(&raw).map_err(|_| "归属地缓存格式无效".into())
    }).collect()
}

#[tauri::command]
pub(crate) async fn delete_ip_location(ip: String) -> PlatformResult<()> {
    let address = ip.trim().parse::<IpAddr>().map_err(|_| "请输入有效的 IP 地址")?;
    let _guard = QUERY_LOCK.lock().await;
    open_db()?.execute("DELETE FROM ip_location_cache WHERE ip=?1", [address.to_string()])
        .map_err(|_| "删除归属地缓存失败")?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn query_ip_location(ip: String) -> PlatformResult<Value> {
    let address = ip.trim().parse::<IpAddr>().map_err(|_| "请输入有效的 IP 地址")?;
    let _guard = QUERY_LOCK.lock().await;
    let cached: Option<String> = open_db()?.query_row("SELECT result_json FROM ip_location_cache WHERE ip=?1", [address.to_string()], |row| row.get(0))
        .optional().map_err(|_| "读取归属地缓存失败")?;
    if let Some(raw) = cached {
        return serde_json::from_str(&raw).map_err(|_| "归属地缓存格式无效".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build().map_err(|_| "无法初始化归属地查询")?;
    let mut response = client.post("https://t.bt.cn/api/v3/ip-lookup")
        .json(&json!({ "target": address.to_string() }))
        .send().await.map_err(|_| "归属地查询连接失败或超时，请重试")?;
    if !response.status().is_success() { return Err("宝塔查询服务暂不可用，请稍后重试".into()); }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取归属地信息失败")? {
        if body.len() + chunk.len() > 65_536 { return Err("归属地响应过大".into()); }
        body.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&body).map_err(|_| "宝塔返回的数据格式无效")?;
    if value["feature"] != "ip" || value["found"].as_bool().is_none()
        || value["target"].as_str().and_then(|target| target.parse::<IpAddr>().ok()) != Some(address)
        || (value["found"] == true && !value["location"].is_object()) {
        return Err("宝塔返回的归属地数据无效".into());
    }
    let mut value = value;
    value["target"] = json!(address.to_string());
    open_db()?.execute("INSERT INTO ip_location_cache(ip,result_json) VALUES(?1,?2)", rusqlite::params![address.to_string(), value.to_string()])
        .map_err(|_| "保存归属地缓存失败")?;
    Ok(value)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EgressProbeItem {
    pub node_id: &'static str,
    pub name: &'static str,
    pub region: &'static str,
    pub ok: bool,
    pub ip: Option<String>,
    pub location: Option<String>,
    pub isp: Option<String>,
    pub extra: Option<String>,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EgressProbeReport {
    pub checked_at: i64,
    pub local_ip: Option<String>,
    pub results: Vec<EgressProbeItem>,
}

fn clean_text(raw: &str, max_len: usize) -> Option<String> {
    let normalized = raw
        .split_whitespace()
        .filter(|part| !part.chars().any(char::is_control))
        .collect::<Vec<_>>()
        .join(" ");
    if normalized.is_empty() || normalized.len() > max_len {
        None
    } else {
        Some(normalized)
    }
}

fn local_interface_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("1.1.1.1:80").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then(|| ip.to_string())
}

async fn fetch_text(client: &reqwest::Client, url: &str, user_agent: Option<&str>) -> Result<String, String> {
    let mut req = client.get(url);
    if let Some(ua) = user_agent {
        req = req.header("User-Agent", ua);
    }
    let mut response = req.send().await.map_err(|_| "连接失败或超时".to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取响应失败".to_string())? {
        if body.len() + chunk.len() > 16_384 {
            return Err("响应体过大".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| "响应编码无效".to_string())
}

fn ok_item(
    node_id: &'static str,
    name: &'static str,
    region: &'static str,
    ip: IpAddr,
    location: Option<String>,
    isp: Option<String>,
    extra: Option<String>,
    latency_ms: u64,
) -> EgressProbeItem {
    EgressProbeItem {
        node_id,
        name,
        region,
        ok: true,
        ip: Some(ip.to_string()),
        location,
        isp,
        extra,
        latency_ms,
        error: None,
    }
}

fn err_item(
    node_id: &'static str,
    name: &'static str,
    region: &'static str,
    error: String,
    latency_ms: u64,
) -> EgressProbeItem {
    EgressProbeItem {
        node_id,
        name,
        region,
        ok: false,
        ip: None,
        location: None,
        isp: None,
        extra: None,
        latency_ms,
        error: Some(error),
    }
}

async fn run_probe<F>(
    client: &reqwest::Client,
    node_id: &'static str,
    name: &'static str,
    region: &'static str,
    url: &str,
    user_agent: Option<&str>,
    parser: F,
) -> EgressProbeItem
where
    F: FnOnce(&str) -> Result<(IpAddr, Option<String>, Option<String>, Option<String>), String>,
{
    let start = Instant::now();
    let text = match fetch_text(client, url, user_agent).await {
        Ok(t) => t,
        Err(err) => return err_item(node_id, name, region, err, start.elapsed().as_millis() as u64),
    };
    let latency_ms = start.elapsed().as_millis() as u64;
    match parser(&text) {
        Ok((ip, loc, isp, extra)) => ok_item(node_id, name, region, ip, loc, isp, extra, latency_ms),
        Err(err) => err_item(node_id, name, region, err, latency_ms),
    }
}

async fn run_probe_post<F>(
    client: &reqwest::Client,
    node_id: &'static str,
    name: &'static str,
    region: &'static str,
    url: &str,
    body: Value,
    parser: F,
) -> EgressProbeItem
where
    F: FnOnce(&str) -> Result<(IpAddr, Option<String>, Option<String>, Option<String>), String>,
{
    let start = Instant::now();
    let mut response = match client.post(url).json(&body).send().await {
        Ok(res) => res,
        Err(_) => {
            return err_item(
                node_id,
                name,
                region,
                "连接失败或超时".to_string(),
                start.elapsed().as_millis() as u64,
            );
        }
    };
    let latency_ms = start.elapsed().as_millis() as u64;
    if !response.status().is_success() {
        return err_item(
            node_id,
            name,
            region,
            format!("HTTP {}", response.status().as_u16()),
            latency_ms,
        );
    }
    let mut raw = Vec::new();
    while let Some(chunk) = match response.chunk().await {
        Ok(c) => c,
        Err(_) => return err_item(node_id, name, region, "读取响应失败".to_string(), latency_ms),
    } {
        if raw.len() + chunk.len() > 16_384 {
            return err_item(node_id, name, region, "响应体过大".to_string(), latency_ms);
        }
        raw.extend_from_slice(&chunk);
    }
    let text = match String::from_utf8(raw) {
        Ok(t) => t,
        Err(_) => return err_item(node_id, name, region, "响应编码无效".to_string(), latency_ms),
    };
    match parser(&text) {
        Ok((ip, loc, isp, extra)) => ok_item(node_id, name, region, ip, loc, isp, extra, latency_ms),
        Err(err) => err_item(node_id, name, region, err, latency_ms),
    }
}

#[tauri::command]
pub(crate) async fn probe_egress_ips() -> PlatformResult<EgressProbeReport> {
    Ok(probe_egress_ips_for_scope("both").await?)
}

async fn probe_domestic_egress_ips(client: &reqwest::Client) -> Vec<EgressProbeItem> {
    let (baota, ipip_net, cip_cc, bilibili, tencent, netease) = tokio::join!(
        // 1. 宝塔 IP 库 (国内)
        run_probe_post(client, "baota", "宝塔 IP 库", "domestic", "https://t.bt.cn/api/v3/ip-lookup", json!({ "target": "1" }), |text| {
            let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
            let ip: IpAddr = v.get("target").and_then(|x| x.as_str()).ok_or("缺少 IP")?.trim().parse().map_err(|_| "IP 格式无效")?;
            let loc = v.get("location");
            let loc_str = loc.and_then(|l| {
                let parts = ["country", "province", "city"]
                    .iter()
                    .filter_map(|k| l.get(*k).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 60)))
                    .collect::<Vec<_>>();
                (!parts.is_empty()).then(|| parts.join(" · "))
            });
            let isp = loc.and_then(|l| l.get("isp")).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
            let asn = v.get("supplement_detail").and_then(|s| s.get("asn")).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 32));
            Ok((ip, loc_str, isp, asn))
        }),
        // 2. IPIP.NET (国内)
        run_probe(client, "ipip-net", "IPIP.NET", "domestic", "https://myip.ipip.net/", Some("curl/8.5.0"), |text| {
            let (prefix, loc) = text.trim().split_once("来自于：").ok_or("返回格式无效")?;
            let raw_ip = prefix.strip_prefix("当前 IP：").ok_or("返回格式无效")?.trim();
            let ip: IpAddr = raw_ip.parse().map_err(|_| "IP 格式无效")?;
            Ok((ip, clean_text(loc, 160), None, None))
        }),
        // 3. CIP.cc (国内)
        run_probe(client, "cip-cc", "CIP.cc", "domestic", "https://cip.cc/", Some("curl/8.5.0"), |text| {
            let mut ip_opt = None;
            let mut addr_opt = None;
            let mut isp_opt = None;
            for line in text.lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let key = k.trim();
                    let val = v.trim();
                    if key == "IP" && ip_opt.is_none() {
                        ip_opt = val.parse::<IpAddr>().ok();
                    } else if key == "地址" && addr_opt.is_none() {
                        addr_opt = clean_text(val, 160);
                    } else if key == "运营商" && isp_opt.is_none() {
                        isp_opt = clean_text(val, 100);
                    }
                }
            }
            let ip = ip_opt.ok_or("未解析到 IP")?;
            Ok((ip, addr_opt, isp_opt, None))
        }),
        // 4. Bilibili (国内)
        run_probe(client, "bilibili", "B站 IP 接口", "domestic", "https://api.live.bilibili.com/xlive/web-room/v1/index/getIpInfo", None, |text| {
            let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
            let data = v.get("data").ok_or("缺少 data 字段")?;
            let ip: IpAddr = data.get("addr").and_then(|x| x.as_str()).ok_or("缺少 IP")?.trim().parse().map_err(|_| "IP 格式无效")?;
            let loc_parts = ["country", "province", "city"]
                .iter()
                .filter_map(|k| data.get(*k).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 60)))
                .collect::<Vec<_>>();
            let loc = (!loc_parts.is_empty()).then(|| loc_parts.join(" · "));
            let isp = data.get("isp").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
            Ok((ip, loc, isp, None))
        }),
        // 5. 腾讯新闻 (国内)
        run_probe(client, "tencent", "腾讯 IP 接口", "domestic", "https://r.inews.qq.com/api/ip2city", None, |text| {
            let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
            let ip: IpAddr = v.get("ip").and_then(|x| x.as_str()).ok_or("缺少 IP")?.trim().parse().map_err(|_| "IP 格式无效")?;
            let loc_parts = ["country", "province", "city"]
                .iter()
                .filter_map(|k| v.get(*k).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 60)))
                .collect::<Vec<_>>();
            let loc = (!loc_parts.is_empty()).then(|| loc_parts.join(" · "));
            let isp = v.get("isp").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
            Ok((ip, loc, isp, None))
        }),
        // 6. 网易 126 (国内)
        run_probe(client, "netease", "网易 IP 接口", "domestic", "https://ipservice.ws.126.net/locate/api/getLocByIp", None, |text| {
            let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
            let data = v.get("result").ok_or("缺少 result 字段")?;
            let ip: IpAddr = data.get("ip").and_then(|x| x.as_str()).ok_or("缺少 IP")?.trim().parse().map_err(|_| "IP 格式无效")?;
            let loc_parts = ["country", "province", "city"]
                .iter()
                .filter_map(|k| data.get(*k).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 60)))
                .collect::<Vec<_>>();
            let loc = (!loc_parts.is_empty()).then(|| loc_parts.join(" · "));
            let isp = data.get("company").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
            Ok((ip, loc, isp, None))
        }),
    );
    vec![baota, ipip_net, cip_cc, bilibili, tencent, netease]
}

async fn probe_overseas_egress_ips(client: &reqwest::Client) -> Vec<EgressProbeItem> {
    let (ip_me, ippure, ping0, ipinfo, cloudflare, ipify, icanhazip) = tokio::join!(
        // 1. IP.me (国外)
        run_probe(client, "ip-me", "IP.me", "overseas", "https://ip.me/", Some("curl/8.5.0"), |text| {
            let ip: IpAddr = text.trim().parse().map_err(|_| "IP 格式无效")?;
            Ok((ip, None, None, None))
        }),
        // 2. IPPure (国外)
        run_probe(client, "ippure", "IPPure", "overseas", "https://my.ippure.com/v1/info", None, |text| {
            let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
            let ip: IpAddr = v.get("ip").and_then(|x| x.as_str()).ok_or("缺少 IP")?.trim().parse().map_err(|_| "IP 格式无效")?;
            let loc_parts = ["country", "region", "city"]
                .iter()
                .filter_map(|k| v.get(*k).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 60)))
                .collect::<Vec<_>>();
            let loc = (!loc_parts.is_empty()).then(|| loc_parts.join(" · "));
            let asn = v.get("asn").and_then(|x| x.as_u64()).map(|a| format!("AS{}", a));
            let org = v.get("asOrganization").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 100));
            let isp = match (asn, org) {
                (Some(a), Some(o)) => Some(format!("{} {}", a, o)),
                (Some(a), None) => Some(a),
                (None, Some(o)) => Some(o),
                (None, None) => None,
            };
            let mut tags = Vec::new();
            if let Some(score) = v.get("fraudScore").and_then(|x| x.as_u64()) {
                tags.push(format!("风控分 {}", score));
            }
            if let Some(res) = v.get("isResidential").and_then(|x| x.as_bool()) {
                tags.push(if res { "家宽/住宅".to_string() } else { "机房/数据中心".to_string() });
            }
            if let Some(bc) = v.get("isBroadcast").and_then(|x| x.as_bool()) {
                if bc {
                    tags.push("广播 IP".to_string());
                }
            }
            let extra = (!tags.is_empty()).then(|| tags.join(" · "));
            Ok((ip, loc, isp, extra))
        }),
        // 3. Ping0.cc (国外)
        run_probe(client, "ping0", "Ping0.cc", "overseas", "https://ping0.cc/geo", Some("curl/8.5.0"), |text| {
            let lines = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>();
            let ip: IpAddr = lines.first().ok_or("缺少 IP")?.parse().map_err(|_| "IP 格式无效")?;
            let loc = lines.get(1).and_then(|s| clean_text(s, 160));
            let asn = lines.get(2).and_then(|s| clean_text(s, 40));
            let org = lines.get(3).and_then(|s| clean_text(s, 100));
            let isp = match (asn, org) {
                (Some(a), Some(o)) => Some(format!("{} {}", a, o)),
                (Some(a), None) => Some(a),
                (None, Some(o)) => Some(o),
                (None, None) => None,
            };
            Ok((ip, loc, isp, None))
        }),
        // 4. IPinfo.io (国外)
        run_probe(client, "ipinfo", "IPinfo.io", "overseas", "https://ipinfo.io/json", None, |text| {
            let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
            let ip: IpAddr = v.get("ip").and_then(|x| x.as_str()).ok_or("缺少 IP")?.trim().parse().map_err(|_| "IP 格式无效")?;
            let loc_parts = ["country", "region", "city"]
                .iter()
                .filter_map(|k| v.get(*k).and_then(|x| x.as_str()).and_then(|s| clean_text(s, 60)))
                .collect::<Vec<_>>();
            let loc = (!loc_parts.is_empty()).then(|| loc_parts.join(" · "));
            let isp = v.get("org").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 120));
            Ok((ip, loc, isp, None))
        }),
        // 5. Cloudflare Trace (国外)
        run_probe(client, "cloudflare", "Cloudflare", "overseas", "https://cloudflare.com/cdn-cgi/trace", None, |text| {
            let mut ip_opt = None;
            let mut loc_opt = None;
            let mut colo_opt = None;
            for line in text.lines() {
                if let Some((k, v)) = line.split_once('=') {
                    if k == "ip" {
                        ip_opt = v.trim().parse::<IpAddr>().ok();
                    } else if k == "loc" {
                        loc_opt = clean_text(v, 32);
                    } else if k == "colo" {
                        colo_opt = clean_text(v, 32);
                    }
                }
            }
            let ip = ip_opt.ok_or("未解析到 IP")?;
            let extra = colo_opt.map(|c| format!("接入节点 {}", c));
            Ok((ip, loc_opt, Some("Cloudflare Edge".to_string()), extra))
        }),
        // 6. ipify (国外)
        run_probe(client, "ipify", "ipify", "overseas", "https://api.ipify.org?format=json", None, |text| {
            let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
            let ip: IpAddr = v.get("ip").and_then(|x| x.as_str()).ok_or("缺少 IP")?.trim().parse().map_err(|_| "IP 格式无效")?;
            Ok((ip, None, None, None))
        }),
        // 7. icanhazip (国外)
        run_probe(client, "icanhazip", "icanhazip", "overseas", "https://icanhazip.com/", Some("curl/8.5.0"), |text| {
            let ip: IpAddr = text.trim().parse().map_err(|_| "IP 格式无效")?;
            Ok((ip, None, None, None))
        }),
    );
    vec![ip_me, ippure, ping0, ipinfo, cloudflare, ipify, icanhazip]
}

/// 根据监测范围（`domestic`、`overseas`、`both`）执行并发出口 IP 探测。
pub(crate) async fn probe_egress_ips_for_scope(scope: &str) -> Result<EgressProbeReport, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法初始化出口探测客户端".to_string())?;

    let results = match scope {
        "domestic" => probe_domestic_egress_ips(&client).await,
        "overseas" => probe_overseas_egress_ips(&client).await,
        _ => {
            let (mut domestic, overseas) = tokio::join!(
                probe_domestic_egress_ips(&client),
                probe_overseas_egress_ips(&client),
            );
            domestic.extend(overseas);
            domestic
        }
    };

    Ok(EgressProbeReport {
        checked_at: chrono::Utc::now().timestamp_millis(),
        local_ip: local_interface_ip(),
        results,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpChannelItem {
    pub channel_id: &'static str,
    pub name: &'static str,
    pub region: &'static str,
    pub ok: bool,
    pub location: Option<String>,
    pub isp: Option<String>,
    pub asn: Option<String>,
    pub extra: Option<String>,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpChannelReport {
    pub ip: String,
    pub checked_at: i64,
    pub results: Vec<IpChannelItem>,
}

async fn run_channel<F>(
    client: &reqwest::Client,
    channel_id: &'static str,
    name: &'static str,
    region: &'static str,
    url: String,
    ua: Option<&str>,
    post_json: Option<Value>,
    parser: F,
) -> IpChannelItem
where
    F: FnOnce(&str) -> Result<(Option<String>, Option<String>, Option<String>, Option<String>), String>,
{
    let start = Instant::now();
    let mut req = if let Some(body) = post_json {
        client.post(&url).json(&body)
    } else {
        client.get(&url)
    };
    if let Some(agent) = ua {
        req = req.header(reqwest::header::USER_AGENT, agent);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(err) => {
            return IpChannelItem {
                channel_id,
                name,
                region,
                ok: false,
                location: None,
                isp: None,
                asn: None,
                extra: None,
                latency_ms: start.elapsed().as_millis() as u64,
                error: Some(if err.is_timeout() { "请求超时".into() } else { "连接失败".into() }),
            };
        }
    };
    let status = resp.status();
    if !status.is_success() {
        return IpChannelItem {
            channel_id,
            name,
            region,
            ok: false,
            location: None,
            isp: None,
            asn: None,
            extra: None,
            latency_ms: start.elapsed().as_millis() as u64,
            error: Some(format!("HTTP {}", status.as_u16())),
        };
    }
    let bytes = match resp.bytes().await {
        Ok(b) if b.len() <= 65_536 => b,
        Ok(_) => {
            return IpChannelItem {
                channel_id,
                name,
                region,
                ok: false,
                location: None,
                isp: None,
                asn: None,
                extra: None,
                latency_ms: start.elapsed().as_millis() as u64,
                error: Some("响应过大".into()),
            };
        }
        Err(_) => {
            return IpChannelItem {
                channel_id,
                name,
                region,
                ok: false,
                location: None,
                isp: None,
                asn: None,
                extra: None,
                latency_ms: start.elapsed().as_millis() as u64,
                error: Some("读取响应失败".into()),
            };
        }
    };
    let text = String::from_utf8_lossy(&bytes);
    match parser(&text) {
        Ok((location, isp, asn, extra)) => IpChannelItem {
            channel_id,
            name,
            region,
            ok: true,
            location,
            isp,
            asn,
            extra,
            latency_ms: start.elapsed().as_millis() as u64,
            error: None,
        },
        Err(reason) => IpChannelItem {
            channel_id,
            name,
            region,
            ok: false,
            location: None,
            isp: None,
            asn: None,
            extra: None,
            latency_ms: start.elapsed().as_millis() as u64,
            error: Some(reason),
        },
    }
}

fn join_clean_parts(parts: &[Option<String>]) -> Option<String> {
    let mut out: Vec<String> = Vec::new();
    for item in parts.iter().flatten() {
        if item != "未知" && !out.iter().any(|existing| existing == item) {
            out.push(item.clone());
        }
    }
    (!out.is_empty()).then(|| out.join(" · "))
}

#[tauri::command]
pub(crate) async fn probe_ip_channels(ip: String) -> PlatformResult<IpChannelReport> {
    let address = ip.trim().parse::<IpAddr>().map_err(|_| "请输入有效的 IP 地址")?;
    let target = address.to_string();
    let is_v6 = matches!(address, IpAddr::V6(_));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::limited(2))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
        .build()
        .map_err(|_| "无法初始化多渠道查询客户端")?;

    let (baota, cz88, baidu, cip_cc, mir6, vore, ipinfo, ip_api, ipwho, ip_sb) = tokio::join!(
        // 1. 宝塔 IP 库
        run_channel(
            &client,
            "baota",
            "宝塔 IP 库",
            "domestic",
            "https://t.bt.cn/api/v3/ip-lookup".into(),
            None,
            Some(json!({ "target": target })),
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                if v.get("found").and_then(|x| x.as_bool()) != Some(true) {
                    return Err("未收录".into());
                }
                let loc_obj = v.get("location").ok_or("缺少归属信息")?;
                let loc = loc_obj
                    .get("display")
                    .and_then(|x| x.as_str())
                    .and_then(|s| clean_text(s, 120))
                    .or_else(|| {
                        join_clean_parts(&[
                            loc_obj.get("country").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                            loc_obj.get("province").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                            loc_obj.get("city").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                        ])
                    });
                let isp = loc_obj.get("isp").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
                Ok((loc, isp, None, None))
            },
        ),
        // 2. 纯真 IP 库 (CZ88)
        run_channel(
            &client,
            "cz88",
            "纯真 IP 库",
            "domestic",
            format!("https://www.cz88.net/api/cz88/ip/base?ip={}", target),
            None,
            None,
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                if v.get("success").and_then(|x| x.as_bool()) != Some(true) {
                    return Err("查询失败".into());
                }
                let d = v.get("data").ok_or("缺少数据")?;
                let loc = join_clean_parts(&[
                    d.get("country").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("province").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("city").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("districts").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                ]);
                let isp = d.get("isp").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
                let extra = d.get("netWorkType").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40));
                Ok((loc, isp, None, extra))
            },
        ),
        // 3. 百度开放数据 (仅 IPv4)
        async {
            if is_v6 {
                return IpChannelItem {
                    channel_id: "baidu",
                    name: "百度开放数据",
                    region: "domestic",
                    ok: false,
                    location: None,
                    isp: None,
                    asn: None,
                    extra: None,
                    latency_ms: 0,
                    error: Some("暂不支持 IPv6".into()),
                };
            }
            run_channel(
                &client,
                "baidu",
                "百度开放数据",
                "domestic",
                format!("https://opendata.baidu.com/api.php?query={}&co=&resource_id=6006&oe=utf8", target),
                None,
                None,
                |text| {
                    let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                    let first = v
                        .get("data")
                        .and_then(|x| x.as_array())
                        .and_then(|arr| arr.first())
                        .ok_or("未返回归属信息")?;
                    let loc = first.get("location").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 120));
                    if loc.is_none() {
                        return Err("未返回归属信息".into());
                    }
                    Ok((loc, None, None, None))
                },
            )
            .await
        },
        // 4. CIP.cc (仅 IPv4)
        async {
            if is_v6 {
                return IpChannelItem {
                    channel_id: "cip-cc",
                    name: "CIP.cc",
                    region: "domestic",
                    ok: false,
                    location: None,
                    isp: None,
                    asn: None,
                    extra: None,
                    latency_ms: 0,
                    error: Some("暂不支持 IPv6".into()),
                };
            }
            run_channel(
                &client,
                "cip-cc",
                "CIP.cc",
                "domestic",
                format!("https://cip.cc/{}", target),
                Some("curl/8.5.0"),
                None,
                |text| {
                    let mut loc = None;
                    let mut isp = None;
                    for line in text.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            let key = k.trim();
                            let val = clean_text(v, 120);
                            if key == "地址" {
                                loc = val;
                            } else if key == "运营商" {
                                isp = val;
                            }
                        }
                    }
                    if loc.is_none() && isp.is_none() {
                        return Err("未解析到归属".into());
                    }
                    Ok((loc, isp, None, None))
                },
            )
            .await
        },
        // 5. Mir6 IP 库
        run_channel(
            &client,
            "mir6",
            "Mir6 IP 库",
            "domestic",
            format!("https://api.mir6.com/api/ip?ip={}&type=json", target),
            None,
            None,
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                if v.get("code").and_then(|x| x.as_i64()) != Some(200) {
                    return Err("查询失败".into());
                }
                let d = v.get("data").ok_or("缺少数据")?;
                let loc = join_clean_parts(&[
                    d.get("country").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("province").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("city").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("districts").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                ]);
                let isp = d.get("isp").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
                let extra = d.get("idc").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40));
                Ok((loc, isp, None, extra))
            },
        ),
        // 6. Vore IP 库
        run_channel(
            &client,
            "vore",
            "Vore IP 库",
            "domestic",
            format!("https://api.vore.top/api/IPdata?ip={}", target),
            None,
            None,
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                if v.get("code").and_then(|x| x.as_i64()) != Some(200) {
                    return Err("查询失败".into());
                }
                let d = v.get("ipdata").ok_or("缺少数据")?;
                let loc = join_clean_parts(&[
                    d.get("info1").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("info2").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    d.get("info3").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                ]);
                let isp = d.get("isp").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
                Ok((loc, isp, None, None))
            },
        ),
        // 7. IPinfo.io
        run_channel(
            &client,
            "ipinfo",
            "IPinfo.io",
            "overseas",
            format!("https://ipinfo.io/{}/json", target),
            None,
            None,
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                let loc = join_clean_parts(&[
                    v.get("country").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("region").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("city").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                ]);
                let org = v.get("org").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 100));
                Ok((loc, org, None, None))
            },
        ),
        // 8. ip-api.com (中文)
        run_channel(
            &client,
            "ip-api",
            "ip-api.com",
            "overseas",
            format!("http://ip-api.com/json/{}?lang=zh-CN", target),
            None,
            None,
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                if v.get("status").and_then(|x| x.as_str()) != Some("success") {
                    return Err("查询失败".into());
                }
                let loc = join_clean_parts(&[
                    v.get("country").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("regionName").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("city").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                ]);
                let isp = v.get("isp").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
                let asn = v.get("as").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 80));
                Ok((loc, isp, asn, None))
            },
        ),
        // 9. ipwho.is
        run_channel(
            &client,
            "ipwho",
            "ipwho.is",
            "overseas",
            format!("https://ipwho.is/{}", target),
            None,
            None,
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                if v.get("success").and_then(|x| x.as_bool()) != Some(true) {
                    return Err("查询失败".into());
                }
                let loc = join_clean_parts(&[
                    v.get("country").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("region").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("city").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                ]);
                let conn = v.get("connection");
                let isp = conn
                    .and_then(|c| c.get("isp").or_else(|| c.get("org")))
                    .and_then(|x| x.as_str())
                    .and_then(|s| clean_text(s, 80));
                let asn = conn
                    .and_then(|c| c.get("asn"))
                    .and_then(|x| x.as_u64())
                    .map(|n| format!("AS{}", n));
                Ok((loc, isp, asn, None))
            },
        ),
        // 10. IP.SB
        run_channel(
            &client,
            "ip-sb",
            "IP.SB",
            "overseas",
            format!("https://api.ip.sb/geoip/{}", target),
            None,
            None,
            |text| {
                let v: Value = serde_json::from_str(text).map_err(|_| "JSON 格式无效")?;
                let loc = join_clean_parts(&[
                    v.get("country").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("region").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                    v.get("city").and_then(|x| x.as_str()).and_then(|s| clean_text(s, 40)),
                ]);
                let isp = v
                    .get("isp")
                    .or_else(|| v.get("organization"))
                    .and_then(|x| x.as_str())
                    .and_then(|s| clean_text(s, 80));
                let asn = v.get("asn").and_then(|x| x.as_u64()).map(|n| format!("AS{}", n));
                Ok((loc, isp, asn, None))
            },
        ),
    );

    Ok(IpChannelReport {
        ip: target,
        checked_at: chrono::Utc::now().timestamp_millis(),
        results: vec![baota, cz88, baidu, cip_cc, mir6, vore, ipinfo, ip_api, ipwho, ip_sb],
    })
}

#[cfg(target_os = "windows")]
fn try_launch_fallback_browser(target: &str) -> Result<(), String> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    for env_key in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(env_key) {
            candidates.push(std::path::PathBuf::from(base).join("Microsoft/Edge/Application/msedge.exe"));
        }
    }
    for edge in candidates {
        if !edge.is_file() {
            continue;
        }
        let Ok(mut child) = std::process::Command::new(&edge).arg(target).spawn() else {
            continue;
        };
        for _ in 0..10 {
            std::thread::sleep(std::time::Duration::from_millis(60));
            match child.try_wait() {
                Ok(Some(status)) => {
                    if status.success() {
                        return Ok(());
                    }
                    break;
                }
                Ok(None) => return Ok(()),
                Err(_) => break,
            }
        }
    }
    Err("无法唤起备用浏览器".into())
}

#[cfg(target_os = "windows")]
fn open_external_url_windows(target: &str) -> PlatformResult<()> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows_sys::Win32::UI::Shell::{SEE_MASK_FLAG_NO_UI, SEE_MASK_NOCLOSEPROCESS};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    #[repr(C)]
    struct ShellExecuteInfoW {
        cb_size: u32,
        f_mask: u32,
        hwnd: HWND,
        lp_verb: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show: i32,
        h_inst_app: *mut core::ffi::c_void,
        lp_id_list: *mut core::ffi::c_void,
        lp_class: *const u16,
        hkey_class: *mut core::ffi::c_void,
        dw_hot_key: u32,
        h_icon_or_monitor: *mut core::ffi::c_void,
        h_process: HANDLE,
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteExW(p_exec_info: *mut ShellExecuteInfoW) -> i32;
    }
    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(pv_reserved: *mut core::ffi::c_void, dw_coinit: u32) -> i32;
        fn CoUninitialize();
    }

    let hr = unsafe { CoInitializeEx(std::ptr::null_mut(), 0x2 | 0x4) };
    let com_initialized = hr == 0 || hr == 1;

    let verb: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
    let file: Vec<u16> = OsStr::new(target).encode_wide().chain(Some(0)).collect();
    let mut info = ShellExecuteInfoW {
        cb_size: std::mem::size_of::<ShellExecuteInfoW>() as u32,
        f_mask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI,
        hwnd: std::ptr::null_mut(),
        lp_verb: verb.as_ptr(),
        lp_file: file.as_ptr(),
        lp_parameters: std::ptr::null(),
        lp_directory: std::ptr::null(),
        n_show: SW_SHOWNORMAL,
        h_inst_app: std::ptr::null_mut(),
        lp_id_list: std::ptr::null_mut(),
        lp_class: std::ptr::null(),
        hkey_class: std::ptr::null_mut(),
        dw_hot_key: 0,
        h_icon_or_monitor: std::ptr::null_mut(),
        h_process: std::ptr::null_mut(),
    };

    let ok = unsafe { ShellExecuteExW(&mut info) } != 0;
    let mut browser_exit_code: Option<u32> = None;
    let launched = if ok {
        if info.h_process.is_null() {
            true
        } else {
            let wait = unsafe { WaitForSingleObject(info.h_process, 1200) };
            let result = if wait == WAIT_OBJECT_0 {
                let mut code: u32 = 0;
                let got = unsafe { GetExitCodeProcess(info.h_process, &mut code) } != 0;
                if got && code != 0 {
                    browser_exit_code = Some(code);
                    false
                } else {
                    true
                }
            } else {
                wait == WAIT_TIMEOUT
            };
            unsafe { CloseHandle(info.h_process) };
            result
        }
    } else {
        false
    };

    if com_initialized {
        unsafe { CoUninitialize() };
    }

    if launched {
        return Ok(());
    }

    if try_launch_fallback_browser(target).is_ok() {
        return Ok(());
    }

    if let Some(code) = browser_exit_code {
        return Err(format!("默认浏览器未能打开链接（退出码 {code}，可能因浏览器与当前程序权限级别不一致导致）；请复制链接在浏览器中打开").into());
    }

    tauri_plugin_opener::open_url(target, None::<&str>)
        .map_err(|error| format!("打开外部链接失败: {error}").into())
}

#[tauri::command]
pub(crate) async fn open_external_url(url: String) -> PlatformResult<()> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| "无效的链接地址")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持打开 http 或 https 链接".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("链接不能包含认证信息".into());
    }
    let target = parsed.as_str().to_string();

    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || open_external_url_windows(&target))
            .await
            .map_err(|error| format!("打开外部链接任务异常: {error}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        tauri_plugin_opener::open_url(&target, None::<&str>)
            .map_err(|error| format!("打开外部链接失败: {error}").into())
    }
}
