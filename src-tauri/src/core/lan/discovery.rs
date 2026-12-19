use super::{clean, Device, Interface};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::Read,
    net::Ipv4Addr,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

fn private(ip: Ipv4Addr) -> bool {
    ip.is_private()
}

pub fn subnet(ip: Ipv4Addr, prefix: u8) -> Result<(u32, u32), String> {
    if prefix > 32 {
        return Err("网卡子网前缀无效".into());
    }
    let mask = u32::MAX.checked_shl(32 - prefix as u32).unwrap_or(0);
    let network = u32::from(ip) & mask;
    Ok((network, network | !mask))
}

/// Only explicit IPs, CIDR or a pair of full IPs; never hostnames or shell syntax.
pub fn targets(range: &str, interface: &Interface) -> Result<Vec<Ipv4Addr>, String> {
    let source: Ipv4Addr = interface.ip.parse().map_err(|_| "网卡地址无效")?;
    let (network, broadcast) = subnet(source, interface.prefix)?;
    let parse = |s: &str| {
        s.trim()
            .parse::<Ipv4Addr>()
            .map(u32::from)
            .map_err(|_| "请输入 IPv4、CIDR 或完整起止 IP".to_string())
    };
    if range.len() > 100 {
        return Err("扫描范围过长".into());
    }
    let (start, end) = if let Some((ip, prefix)) = range.split_once('/') {
        let prefix: u8 = prefix.parse().map_err(|_| "CIDR 前缀无效")?;
        let (a, b) = subnet(Ipv4Addr::from(parse(ip)?), prefix)?;
        if prefix < 31 {
            (a.saturating_add(1), b.saturating_sub(1))
        } else {
            (a, b)
        }
    } else if let Some((start, end)) = range.split_once('-') {
        (parse(start)?, parse(end)?)
    } else {
        let ip = parse(range)?;
        (ip, ip)
    };
    if start > end || end as u64 - start as u64 + 1 > 1024 {
        return Err("每次扫描须为 1–1024 个地址，请缩小范围".into());
    }
    if start < network
        || end > broadcast
        || !private(Ipv4Addr::from(start))
        || !private(Ipv4Addr::from(end))
    {
        return Err("扫描范围必须位于所选网卡的私有 IPv4 子网内".into());
    }
    if interface.prefix < 31 && (start == network || end == broadcast) {
        return Err("请排除网络地址和广播地址".into());
    }
    Ok((start..=end).map(Ipv4Addr::from).collect())
}

/// Bounded child execution, including output. Scripts are constants, arguments typed.
pub fn output(mut command: Command, timeout: Duration) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "无法运行本机网络检测工具")?;
    let stdout = child.stdout.take().ok_or("无法读取网络检测结果")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(262145).read_to_end(&mut bytes).map(|_| bytes)
    });
    let deadline = Instant::now() + timeout;
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let bytes = reader
        .join()
        .map_err(|_| "网络检测读取失败")?
        .map_err(|_| "网络检测读取失败")?;
    if !success || bytes.len() > 262144 {
        return Err("网络检测失败、超时或结果过大".into());
    }
    Ok(bytes)
}

#[cfg(windows)]
fn powershell(script: &str) -> Result<Vec<u8>, String> {
    let root = std::env::var_os("SystemRoot").ok_or("无法定位系统网络工具")?;
    let mut command = Command::new(
        std::path::PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    command.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script,
    ]);
    output(command, Duration::from_secs(12))
}

pub fn interfaces() -> Result<Vec<Interface>, String> {
    #[cfg(windows)]
    let mut rows: Vec<Interface> = {
        // Adapter/profile/gateway/subnet provide a best-effort local network identity.
        const SCRIPT: &str = r#"$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$rows=@(Get-NetIPConfiguration | ForEach-Object { $c=$_;foreach($a in $c.IPv4Address){if($c.NetAdapter.Status -eq 'Up'){[pscustomobject]@{id=[string]$c.InterfaceIndex;name=[string]$c.InterfaceAlias;ip=[string]$a.IPAddress;prefix=[int]$a.PrefixLength;gateway=(''+($c.IPv4DefaultGateway.NextHop | Select-Object -First 1));network=([string]$c.NetAdapter.InterfaceGuid+'|'+[string]$c.NetProfile.Name);networkKey='';suggestedRange='';mac=[string]$c.NetAdapter.MacAddress}}}});ConvertTo-Json -InputObject $rows -Compress -Depth 3"#;
        serde_json::from_slice(&powershell(SCRIPT)?).map_err(|_| "读取网卡信息失败")?
    };
    #[cfg(target_os = "macos")]
    let mut rows = mac_interfaces()?;
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut rows: Vec<Interface> = Vec::new();
    rows.retain(|row| row.ip.parse::<Ipv4Addr>().is_ok_and(private) && row.prefix <= 32);
    for row in &mut rows {
        row.name = clean(&row.name, 120);
        row.mac = normalize_mac(&row.mac).unwrap_or_default();
        let ip: Ipv4Addr = row.ip.parse().map_err(|_| "网卡地址无效")?;
        let (network, _) = subnet(ip, row.prefix)?;
        row.network_key = format!(
            "{:x}",
            Sha256::digest(
                format!("{}|{}|{}|{}", row.network, row.gateway, network, row.prefix).as_bytes()
            )
        );
        row.network = clean(&row.network.split('|').next_back().unwrap_or_default(), 120);
        row.suggested_range = format!("{}/{}", Ipv4Addr::from(network), row.prefix);
    }
    Ok(rows)
}

#[cfg(target_os = "macos")]
fn mac_interfaces() -> Result<Vec<Interface>, String> {
    let mut command = Command::new("/sbin/ifconfig");
    command.arg("-a");
    let bytes = output(command, Duration::from_secs(5))?;
    let mut rows = Vec::new();
    let mut name = String::new();
    let mut active = false;
    for line in String::from_utf8_lossy(&bytes).lines() {
        if !line.starts_with(char::is_whitespace) {
            name = line.split(':').next().unwrap_or_default().to_string();
            active = line.contains("UP,") || line.contains(",UP,");
        }
        let parts: Vec<_> = line.split_whitespace().collect();
        if active && parts.first() == Some(&"inet") && parts.len() >= 4 && parts[2] == "netmask" {
            let Ok(mask) = u32::from_str_radix(parts[3].trim_start_matches("0x"), 16) else {
                continue;
            };
            let prefix = mask.leading_ones() as u8;
            if mask != u32::MAX.checked_shl(32 - prefix as u32).unwrap_or(0) {
                continue;
            }
            let mut route = Command::new("/sbin/route");
            route.args(["-n", "get", "-ifscope", &name, "default"]);
            let gateway = output(route, Duration::from_secs(2))
                .ok()
                .and_then(|b| {
                    String::from_utf8_lossy(&b).lines().find_map(|line| {
                        line.trim()
                            .strip_prefix("gateway:")
                            .map(|v| v.trim().to_string())
                    })
                })
                .unwrap_or_default();
            // Never use the transient ARP cache in identity: scanning populates it.
            rows.push(Interface {
                id: name.clone(),
                name: name.clone(),
                ip: parts[1].into(),
                prefix,
                gateway: gateway.clone(),
                network: name.clone(),
                network_key: String::new(),
                suggested_range: String::new(),
                mac: String::new(),
            });
        }
    }
    Ok(rows)
}

pub fn normalize_mac(value: &str) -> Option<String> {
    let parts: Vec<_> = value.split([':', '-']).collect();
    if parts.len() != 6 {
        return None;
    }
    let bytes: Vec<u8> = parts
        .iter()
        .map(|p| u8::from_str_radix(p, 16))
        .collect::<Result<_, _>>()
        .ok()?;
    if bytes[0] & 1 != 0 || bytes.iter().all(|v| *v == 0) {
        return None;
    }
    Some(
        bytes
            .iter()
            .map(|v| format!("{v:02x}"))
            .collect::<Vec<_>>()
            .join(":"),
    )
}

#[cfg(any(target_os = "macos", test))]
pub fn parse_arp(text: &str) -> HashMap<String, (String, String)> {
    let mut rows = HashMap::new();
    for line in text.lines().take(4096) {
        let parts: Vec<_> = line.split_whitespace().collect();
        if parts.len() < 4 {
            continue;
        }
        let ip = parts[1].trim_matches(['(', ')']);
        if ip.parse::<Ipv4Addr>().is_err() {
            continue;
        }
        if let Some(mac) = normalize_mac(parts[3]) {
            rows.insert(
                ip.to_string(),
                (
                    mac,
                    if parts[0] == "?" {
                        String::new()
                    } else {
                        clean(parts[0], 160)
                    },
                ),
            );
        }
    }
    rows
}

#[derive(Clone, Debug)]
pub struct NeighborEntry {
    pub mac: String,
    pub hostname: String,
    pub reachable: bool,
}

pub fn neighbors(interface: &Interface) -> Result<HashMap<String, NeighborEntry>, String> {
    #[cfg(windows)]
    {
        // ID parsed before interpolation; only an integer reaches the constant script.
        let id: u32 = interface.id.parse().map_err(|_| "网卡编号无效")?;
        let script = format!("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$r=@(Get-NetNeighbor -AddressFamily IPv4 -InterfaceIndex {id} -ErrorAction Stop | Where-Object {{$_.State -in @('Reachable','Stale','Delay','Probe','Permanent')}} | Select-Object IPAddress,LinkLayerAddress,State);ConvertTo-Json -InputObject $r -Compress");
        let rows: Vec<serde_json::Value> =
            serde_json::from_slice(&powershell(&script)?).map_err(|_| "读取邻居表失败")?;
        return Ok(rows
            .iter()
            .filter_map(|row| {
                let state = row.get("State").and_then(|v| {
                    v.as_str()
                        .map(|s| s == "Reachable")
                        .or_else(|| v.as_u64().map(|n| n == 5))
                }).unwrap_or(false);
                Some((
                    row.get("IPAddress")?.as_str()?.to_string(),
                    NeighborEntry {
                        mac: normalize_mac(row.get("LinkLayerAddress")?.as_str()?)?,
                        hostname: String::new(),
                        reachable: state,
                    },
                ))
            })
            .collect());
    }
    #[cfg(target_os = "macos")]
    {
        let mut command = Command::new("/usr/sbin/arp");
        command.args(["-an", "-i", &interface.id]);
        return Ok(parse_arp(&String::from_utf8_lossy(&output(
            command,
            Duration::from_secs(3),
        )?))
        .into_iter()
        .map(|(ip, (mac, hostname))| (ip, NeighborEntry { mac, hostname, reachable: false }))
        .collect());
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = interface;
        Ok(HashMap::new())
    }
}

/// Send a lightweight UDP datagram to nudge the kernel ARP resolver for hosts
/// that silently drop ICMP and closed TCP ports.
pub async fn udp_nudge(ip: Ipv4Addr, source: Ipv4Addr) {
    if let Ok(socket) = tokio::net::UdpSocket::bind((source, 0)).await {
        let _ = socket.send_to(b"\x00", (ip, 5353)).await;
        let _ = socket.send_to(b"\x00", (ip, 137)).await;
    }
}

/// Windows ARP contains no names. Resolve responding IPs only, with a shared
/// two-second budget and at most 16 outstanding OS resolver requests.
#[cfg(windows)]
pub fn hostnames(ips: &[Ipv4Addr]) -> HashMap<String, String> {
    if ips.is_empty() {
        return HashMap::new();
    }
    let addresses = ips
        .iter()
        .take(1024)
        .map(|ip| format!("'{ip}'"))
        .collect::<Vec<_>>()
        .join(",");
    let script = format!(
        r#"[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$pending=@{{}};$names=@{{}};$queue=[Collections.Generic.Queue[string]]::new();@({addresses}) | ForEach-Object {{$queue.Enqueue($_)}};$clock=[Diagnostics.Stopwatch]::StartNew();while(($queue.Count -gt 0 -or $pending.Count -gt 0) -and $clock.ElapsedMilliseconds -lt 2000){{while($pending.Count -lt 16 -and $queue.Count -gt 0){{$ip=$queue.Dequeue();try{{$pending[$ip]=[Net.Dns]::GetHostEntryAsync($ip)}}catch{{}}}};foreach($ip in @($pending.Keys)){{$task=$pending[$ip];if($task.IsCompleted){{if($task.Status -eq 'RanToCompletion' -and $task.Result.HostName -ne $ip){{$names[$ip]=$task.Result.HostName}};$pending.Remove($ip)}}}};Start-Sleep -Milliseconds 20}};ConvertTo-Json -InputObject $names -Compress"#
    );
    powershell(&script)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<HashMap<String, String>>(&bytes).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|(ip, name)| (ip, clean(&name, 160)))
        .collect()
}

pub fn ping(ip: Ipv4Addr, source: Ipv4Addr) -> bool {
    #[cfg(windows)]
    let command = {
        let mut c = Command::new(
            std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_default())
                .join("System32/ping.exe"),
        );
        c.args([
            "-4",
            "-n",
            "1",
            "-w",
            "450",
            "-S",
            &source.to_string(),
            &ip.to_string(),
        ]);
        c
    };
    #[cfg(target_os = "macos")]
    let command = {
        let mut c = Command::new("/sbin/ping");
        c.args([
            "-n",
            "-c",
            "1",
            "-W",
            "450",
            "-S",
            &source.to_string(),
            &ip.to_string(),
        ]);
        c
    };
    #[cfg(not(any(windows, target_os = "macos")))]
    let command = {
        let mut c = Command::new("ping");
        c.args([
            "-c",
            "1",
            "-W",
            "1",
            "-I",
            &source.to_string(),
            &ip.to_string(),
        ]);
        c
    };
    output(command, Duration::from_secs(2)).is_ok_and(|bytes| {
        String::from_utf8_lossy(&bytes)
            .to_lowercase()
            .contains("ttl=")
    })
}

pub async fn tcp(ip: Ipv4Addr, source: Ipv4Addr, port: u16) -> (bool, bool, u64) {
    let start = Instant::now();
    let result = async {
        let socket = tokio::net::TcpSocket::new_v4()?;
        socket.bind((source, 0).into())?;
        socket.connect((ip, port).into()).await
    };
    match tokio::time::timeout(Duration::from_millis(450), result).await {
        Ok(Ok(_)) => (true, true, start.elapsed().as_millis() as u64),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
            (true, false, start.elapsed().as_millis() as u64)
        }
        _ => (false, false, 0),
    }
}

pub fn classify(device: &mut Device, gateway: &str, local_ip: &str) {
    if device.ip == local_ip {
        device.kind = "本机".into();
        device.evidence.push("所选网卡地址".into());
    } else if device.ip == gateway {
        device.kind = "路由器".into();
        device.evidence.push("所选网卡的默认网关".into());
    } else if device.ports.contains(&9100) || device.ports.contains(&631) {
        device.kind = "打印设备（推测）".into();
    } else if device.ports.contains(&554) {
        device.kind = "摄像/媒体设备（推测）".into();
    } else if device.ports.contains(&3389) {
        device.kind = "电脑/远程桌面设备（推测）".into();
    } else if device.ports.contains(&445) {
        device.kind = "电脑/NAS（推测）".into();
    } else if device.ports.contains(&22) {
        device.kind = "服务器/网络设备（推测）".into();
    } else {
        device.kind = "未知".into();
    }
    if device.ip != local_ip && device.ip != gateway {
        if ["macOS", "Windows"].contains(&device.os.as_str()) {
            device.kind = "电脑（推测）".into();
        } else if ["iOS", "Android", "iPadOS"].contains(&device.os.as_str()) {
            device.kind = "手机/平板（推测）".into();
        } else if device.os == "tvOS" {
            device.kind = "电视/媒体设备（推测）".into();
        }
    }
    device.vendor.clear();
    device.mac_kind = if device.mac.is_empty() {
        "unknown"
    } else if device
        .mac
        .get(..2)
        .and_then(|p| u8::from_str_radix(p, 16).ok())
        .is_some_and(|b| b & 2 != 0)
    {
        "local"
    } else {
        "global"
    }
    .into();
    if device.mac_kind == "local" {
        device
            .evidence
            .push("本地管理 MAC（可能为随机地址或虚拟网卡），不据此判断厂商".into());
        return;
    }
    // A deliberately small, offline IEEE OUI subset; no claim of exhaustive coverage.
    if let Some(prefix) = device.mac.get(..8) {
        device.vendor = match prefix {
            "b8:27:eb" => "Raspberry Pi Foundation",
            "dc:a6:32" | "e4:5f:01" | "2c:cf:67" | "d8:3a:dd" => "Raspberry Pi Trading",
            "00:0c:29" | "00:50:56" | "00:05:69" | "00:1c:14" => "VMware",
            "08:00:27" => "PCS Systemtechnik / VirtualBox",
            "00:15:5d" => "Microsoft Hyper-V",
            "52:54:00" => "QEMU / KVM",
            "00:1c:b3" | "00:1b:63" | "00:1e:52" | "f0:d1:a9" | "00:03:93" | "00:0a:95" | "00:16:cb"
            | "00:17:f2" | "00:19:e3" | "00:1d:4f" | "00:1e:c2" | "00:1f:5b" | "00:1f:f3" | "00:21:e9"
            | "00:22:41" | "00:23:12" | "00:23:32" | "00:23:6c" | "00:23:df" | "00:24:36" | "00:25:00"
            | "00:25:4b" | "00:25:bc" | "00:26:08" | "00:26:4a" | "00:26:b0" | "00:26:bb" | "3c:15:c2"
            | "40:6c:8f" | "60:03:08" | "70:56:81" | "78:31:c1" | "80:ea:96" | "88:66:5a" | "98:01:a7"
            | "a4:5e:60" | "a8:66:7f" | "ac:bc:32" | "b8:09:8a" | "c8:2a:14" | "d0:03:4b" | "dc:a9:04"
            | "e0:b9:ba" | "f4:5c:89" => "Apple",
            "00:11:32" | "90:09:d0" => "Synology",
            "24:5e:be" | "00:08:9b" => "QNAP",
            "00:1a:11" | "f4:f5:d8" | "54:60:09" | "a4:77:33" => "Google",
            "00:1a:79" => "TELE System Communications",
            "00:17:c8" => "Kyocera",
            "00:10:18" => "Broadcom",
            "00:1e:10" | "00:25:68" | "00:46:4b" | "00:e0:fc" | "04:f9:38" | "10:1b:54" | "20:08:ed"
            | "24:69:a5" | "28:31:52" | "48:46:fb" | "54:89:98" | "70:72:3c" | "80:fb:06" | "c8:d1:5e"
            | "e0:24:7f" => "Huawei",
            "00:9e:c8" | "04:cf:8c" | "14:f6:5a" | "28:6c:07" | "34:ce:00" | "50:64:2b" | "64:09:80"
            | "78:11:dc" | "7c:49:eb" | "8c:be:be" | "98:fa:e3" | "c4:0b:cb" | "f0:b4:29" => "Xiaomi",
            "00:23:cd" | "14:cf:92" | "18:d6:c7" | "30:b5:c2" | "50:bd:5f" | "60:e3:27" | "74:da:88"
            | "80:89:17" | "98:da:c4" | "a8:15:4d" | "b0:4e:26" | "c0:25:e9" | "d8:0d:17" | "e8:94:f6"
            | "f4:f2:6d" => "TP-Link",
            "00:15:f2" | "04:92:26" | "10:bf:48" | "1c:87:2c" | "2c:56:dc" | "30:85:a9" | "38:d5:47"
            | "40:16:7e" | "50:46:5d" | "60:45:cb" | "70:8b:cd" | "88:d7:f6" | "ac:9e:17" | "b0:6e:bf"
            | "d4:5d:64" | "f0:2f:74" => "ASUS",
            "00:14:22" | "14:fe:b5" | "18:03:73" | "24:b6:fd" | "34:17:eb" | "44:a8:42" | "54:9f:35"
            | "64:00:6a" | "74:86:7a" | "84:8f:69" | "98:90:96" | "b0:83:fe" | "d4:be:d9" | "f8:b1:56" => "Dell",
            "00:1a:4b" | "00:21:5a" | "10:1f:74" | "2c:44:fd" | "3c:d9:2b" | "5c:b9:01" | "6c:c2:17"
            | "80:c1:6e" | "94:57:a5" | "a0:d3:c1" | "c8:cb:b8" | "d4:c9:ef" | "ec:b1:d7" => "HP",
            "00:21:cc" | "28:d2:44" | "48:2a:e3" | "54:ee:75" | "68:f7:28" | "84:a9:38" | "98:fa:9b"
            | "c8:5b:76" | "e8:6a:64" => "Lenovo",
            "00:1b:21" | "00:1e:67" | "00:25:90" | "3c:fd:fe" | "68:05:ca" | "80:86:f2" | "a0:36:9f"
            | "b4:96:91" | "d8:5e:d3" | "e4:a7:a0" => "Intel",
            "00:e0:4c" | "52:54:4c" | "74:da:38" | "80:fa:5b" => "Realtek",
            "18:fe:34" | "24:0a:c4" | "24:6f:28" | "30:ae:a4" | "3c:71:bf" | "4c:11:ae" | "5c:cf:7f"
            | "60:01:94" | "84:0d:8e" | "84:f3:eb" | "a4:cf:12" | "b4:e6:2d" | "cc:50:e3" | "dc:4f:22"
            | "ec:fa:bc" => "Espressif (ESP)",
            "04:18:d6" | "18:e8:29" | "24:a4:3c" | "44:d9:e7" | "68:72:51" | "74:83:c2" | "80:2a:a8"
            | "b4:fb:e4" | "dc:9f:db" | "f0:9f:c2" | "fc:ec:da" => "Ubiquiti",
            "00:00:0c" | "00:1b:d5" | "00:26:cb" | "18:8b:9d" | "58:bc:27" | "70:ca:9b" | "c0:62:6b" => "Cisco",
            "00:0f:e2" | "38:22:d6" | "70:f9:6d" | "c4:ca:d9" => "H3C",
            "00:d0:f8" | "14:14:4b" | "58:69:6c" | "80:05:88" => "Ruijie",
            "00:0c:42" | "4c:5e:0c" | "64:d1:54" | "74:4d:28" | "b8:69:f4" | "cc:2d:e0" | "d4:ca:6d" => "MikroTik",
            "00:14:6c" | "00:1e:2a" | "20:4e:7f" | "28:c6:8e" | "44:94:fc" | "84:1b:5e" | "a0:40:a0"
            | "c0:3f:0e" | "e0:46:9a" => "Netgear",
            "28:57:be" | "4c:bd:8f" | "54:c4:15" | "c0:56:e3" => "Hikvision",
            "14:a7:8b" | "3c:ef:8c" | "90:02:a9" | "a0:bd:1d" => "Dahua",
            "00:1d:c9" | "00:24:54" | "38:16:d1" | "50:fc:9f" | "94:63:d1" | "bc:44:86" => "Samsung",
            "00:1d:ba" | "00:24:be" | "04:5d:4b" | "70:9e:29" | "fc:0f:e6" => "Sony",
            _ => "",
        }
        .into();
    }
    if !device.vendor.is_empty() {
        device
            .evidence
            .push("厂商依据：离线 MAC 前缀表；网卡厂商不代表设备品牌或系统".into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn interface() -> Interface {
        Interface {
            id: "1".into(),
            name: "fixture".into(),
            ip: "192.168.1.2".into(),
            prefix: 24,
            gateway: "192.168.1.1".into(),
            network: "fixture".into(),
            network_key: "a".repeat(64),
            suggested_range: String::new(),
            mac: String::new(),
        }
    }
    #[test]
    fn bounds_reject_external_large_broadcast_and_shell_input() {
        let i = interface();
        assert_eq!(targets("192.168.1.0/24", &i).unwrap().len(), 254);
        for r in [
            "8.8.8.8",
            "192.168.2.1",
            "192.168.1.0",
            "192.168.1.255",
            "192.168.1.1;whoami",
            "192.168.1.0/16",
            "192.168.1.0/33",
            "192.168.1.5-192.168.1.1",
        ] {
            assert!(targets(r, &i).is_err(), "{r}");
        }
    }
    #[test]
    fn arp_normalization_and_type_evidence() {
        let rows = parse_arp("printer.local (192.168.1.7) at b8:27:eb:1:2:3 on en0 ifscope [ethernet]\n? (192.168.1.8) at (incomplete) on en0");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows["192.168.1.7"].0, "b8:27:eb:01:02:03");
        assert!(normalize_mac("ff:ff:ff:ff:ff:ff").is_none());
        let mut d = Device {
            ip: "192.168.1.7".into(),
            ports: vec![631],
            mac: rows["192.168.1.7"].0.clone(),
            ..Device::default()
        };
        classify(&mut d, "192.168.1.1", "192.168.1.2");
        assert!(d.kind.contains("推测"));
        assert!(d.vendor.contains("Raspberry"));
    }
    #[test]
    fn ports_and_vendor_do_not_prove_os_and_local_macs_do_not_prove_vendor() {
        let mut d = Device {
            ip: "192.168.1.9".into(),
            ports: vec![22, 445, 3389],
            mac: "00:1c:b3:01:02:03".into(),
            ..Device::default()
        };
        classify(&mut d, "192.168.1.1", "192.168.1.2");
        assert!(d.os.is_empty());
        assert_eq!(d.vendor, "Apple");
        d.mac = "02:1c:b3:01:02:03".into();
        classify(&mut d, "192.168.1.1", "192.168.1.2");
        assert_eq!(d.mac_kind, "local");
        assert!(d.vendor.is_empty());
    }
    #[tokio::test]
    async fn tcp_detects_open_and_never_advertises_closed_without_proxy() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert_eq!(
            (tcp(Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST, port).await).0,
            true
        );
        drop(listener);
        let result = tcp(Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST, port).await;
        assert!(!result.1);
    }
    #[test]
    #[ignore = "uses native read-only network tools and pings this computer only"]
    fn native_interface_and_self_ping_smoke() {
        let rows = interfaces().expect("native interface discovery");
        let interface = rows.first().expect("a private IPv4 interface is required");
        assert_eq!(interface.network_key.len(), 64);
        assert_eq!(targets(&interface.ip, interface).unwrap().len(), 1);
        let ip = interface.ip.parse().unwrap();
        assert!(
            ping(ip, ip),
            "self ICMP must respond through the selected source address"
        );
        neighbors(interface).expect("native neighbor table");
    }
}
