use crate::core::error::PlatformResult;
use serde::Serialize;
use std::{
    io::Read,
    net::{IpAddr, SocketAddr},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const MAX_COMMAND_LEN: usize = 512;
const MAX_OUTPUT_BYTES: usize = 128 * 1024;
const PROCESS_TIMEOUT_SECS: u64 = 15;
const TCP_TIMEOUT_MS: u64 = 3_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityLocalTestResult {
    pub command: String,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    pub timed_out: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum NetworkTestAction {
    Help,
    TcpProbe {
        display: String,
        host: String,
        port: u16,
        count: u8,
    },
    Process {
        display: String,
        program: String,
        args: Vec<String>,
    },
}

fn tokenize_command(raw: &str) -> Result<Vec<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入要执行的测试命令".into());
    }
    if trimmed.len() > MAX_COMMAND_LEN {
        return Err(format!("命令长度不能超过 {MAX_COMMAND_LEN} 个字符"));
    }
    if trimmed.chars().any(|ch| matches!(ch, '\r' | '\n' | '\0')) {
        return Err("一次只能执行单行命令".into());
    }

    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut in_token = false;

    for ch in trimmed.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        match ch {
            '"' | '\'' => {
                quote = Some(ch);
                in_token = true;
            }
            c if c.is_whitespace() => {
                if in_token {
                    tokens.push(std::mem::take(&mut current));
                    in_token = false;
                }
            }
            ';' | '&' | '|' | '`' | '>' | '<' | '$' => {
                return Err("出于安全限制，本地测试黑框不支持管道、重定向或链式命令符号".into());
            }
            _ => {
                current.push(ch);
                in_token = true;
            }
        }
    }

    if quote.is_some() {
        return Err("命令中的引号未闭合".into());
    }
    if in_token {
        tokens.push(current);
    }
    if tokens.is_empty() {
        return Err("请输入要执行的测试命令".into());
    }
    Ok(tokens)
}

fn validate_host(raw: &str) -> Result<String, String> {
    let host = raw.trim();
    if host.is_empty() || host.len() > 253 {
        return Err("目标主机地址或域名长度无效".into());
    }
    if host.starts_with('-') {
        return Err("目标主机地址不能以 '-' 开头".into());
    }
    let unwrapped = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    if unwrapped.parse::<IpAddr>().is_ok() {
        return Ok(unwrapped.to_string());
    }
    if unwrapped
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        && unwrapped.contains('.')
    {
        return Ok(unwrapped.to_string());
    }
    if unwrapped.eq_ignore_ascii_case("localhost") {
        return Ok(unwrapped.to_string());
    }
    Err(format!("目标主机或域名格式无效：{host}"))
}

fn parse_port(raw: &str) -> Result<u16, String> {
    let port: u16 = raw
        .trim()
        .parse()
        .map_err(|_| format!("端口号无效，请填写 1 至 65535：{raw}"))?;
    if port == 0 {
        return Err("端口号必须在 1 至 65535 之间".into());
    }
    Ok(port)
}

fn split_host_and_port(raw: &str) -> Option<(&str, &str)> {
    let value = raw.trim();
    if let Some(rest) = value.strip_prefix('[') {
        let (addr, tail) = rest.split_once("]:")?;
        return Some((addr, tail));
    }
    if value.matches(':').count() == 1 {
        return value.split_once(':');
    }
    None
}

fn parse_count(raw: &str, max_count: u8) -> Result<u8, String> {
    let n: u8 = raw
        .trim()
        .parse()
        .map_err(|_| format!("次数参数无效：{raw}"))?;
    if n == 0 || n > max_count {
        return Err(format!("探测次数须在 1 至 {max_count} 之间"));
    }
    Ok(n)
}

fn parse_tcp_probe_args(cmd: &str, args: &[String]) -> Result<NetworkTestAction, String> {
    let mut host: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut count: u8 = if cmd == "tcping" { 3 } else { 1 };
    let mut i = 0;

    while i < args.len() {
        let arg = args[i].as_str();
        let lower = arg.to_ascii_lowercase();
        match lower.as_str() {
            "-t" => return Err("不支持持续循环探测，请使用 -n 指定次数（1~5）".into()),
            "-n" | "-c" => {
                i += 1;
                let value = args.get(i).ok_or("缺少探测次数参数")?;
                count = parse_count(value, 5)?;
            }
            "-port" | "-p" => {
                i += 1;
                let value = args.get(i).ok_or("缺少端口号参数")?;
                port = Some(parse_port(value)?);
            }
            "-computername" => {
                i += 1;
                let value = args.get(i).ok_or("缺少目标主机参数")?;
                host = Some(validate_host(value)?);
            }
            "-w" | "-g" | "-informationlevel" => {
                i += 1;
                if i >= args.len() {
                    return Err(format!("参数 {arg} 缺少取值"));
                }
            }
            "-vz" | "-zv" | "-v" | "-z" | "-nologo" => {}
            _ if arg.starts_with('-') => {
                return Err(format!("不支持的端口探测参数：{arg}"));
            }
            _ => {
                if host.is_none() {
                    if let Some((h, p)) = split_host_and_port(arg) {
                        host = Some(validate_host(h)?);
                        port = Some(parse_port(p)?);
                    } else {
                        host = Some(validate_host(arg)?);
                    }
                } else if port.is_none() {
                    port = Some(parse_port(arg)?);
                } else {
                    return Err(format!("多余的命令行参数：{arg}"));
                }
            }
        }
        i += 1;
    }

    let host = host.ok_or("请提供目标主机 IP 或域名")?;
    let port = port.ok_or("请提供目标端口（例如：tcping 1.2.3.4 80 或 Test-NetConnection 1.2.3.4 -Port 80）")?;
    Ok(NetworkTestAction::TcpProbe {
        display: format!("tcping -n {count} {host} {port}"),
        host,
        port,
        count,
    })
}

fn parse_ping_args(args: &[String]) -> Result<NetworkTestAction, String> {
    let mut host: Option<String> = None;
    let mut count: u8 = 4;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "-t" => return Err("不支持持续 ping（-t），请使用有限次数（默认 4 次）".into()),
            "-n" | "-c" => {
                i += 1;
                let value = args.get(i).ok_or("缺少 ping 次数参数")?;
                count = parse_count(value, 10)?;
            }
            _ if arg.starts_with('-') => {
                return Err(format!("ping 仅支持 -n / -c 次数参数，不支持：{arg}"));
            }
            _ => {
                if host.is_some() {
                    return Err(format!("多余的 ping 参数：{arg}"));
                }
                host = Some(validate_host(arg)?);
            }
        }
        i += 1;
    }
    let host = host.ok_or("请提供 ping 目标主机 IP 或域名")?;
    #[cfg(target_os = "windows")]
    let proc_args = vec!["-n".into(), count.to_string(), host.clone()];
    #[cfg(not(target_os = "windows"))]
    let proc_args = vec!["-c".into(), count.to_string(), host.clone()];

    Ok(NetworkTestAction::Process {
        display: format!("ping {} {}", proc_args.join(" "), "").trim().to_string(),
        program: "ping".into(),
        args: proc_args,
    })
}

fn parse_tracert_args(args: &[String]) -> Result<NetworkTestAction, String> {
    let mut host: Option<String> = None;
    let mut hops: u8 = 15;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "-d" | "-n" => {}
            "-h" | "-m" => {
                i += 1;
                let value = args.get(i).ok_or("缺少最大跳数参数")?;
                hops = parse_count(value, 20)?;
            }
            _ if arg.starts_with('-') => {
                return Err(format!("不支持的路由追踪参数：{arg}"));
            }
            _ => {
                if host.is_some() {
                    return Err(format!("多余的路由追踪参数：{arg}"));
                }
                host = Some(validate_host(arg)?);
            }
        }
        i += 1;
    }
    let host = host.ok_or("请提供目标主机 IP 或域名")?;
    #[cfg(target_os = "windows")]
    let (program, proc_args) = (
        "tracert".to_string(),
        vec!["-d".into(), "-h".into(), hops.to_string(), host],
    );
    #[cfg(not(target_os = "windows"))]
    let (program, proc_args) = (
        "traceroute".to_string(),
        vec!["-n".into(), "-m".into(), hops.to_string(), host],
    );

    Ok(NetworkTestAction::Process {
        display: format!("{program} {}", proc_args.join(" ")),
        program,
        args: proc_args,
    })
}

fn parse_dns_args(cmd: &str, args: &[String]) -> Result<NetworkTestAction, String> {
    let mut host: Option<String> = None;
    for arg in args {
        if arg.starts_with('-') || arg.starts_with('+') {
            continue;
        }
        if host.is_some() {
            return Err("当前仅支持单个域名的 DNS 解析测试".into());
        }
        host = Some(validate_host(arg)?);
    }
    let host = host.ok_or("请提供需要解析的域名或主机")?;
    #[cfg(target_os = "windows")]
    let (program, proc_args) = ("nslookup".to_string(), vec![host]);
    #[cfg(not(target_os = "windows"))]
    let (program, proc_args) = if cmd == "dig" {
        ("dig".to_string(), vec!["+noall".into(), "+answer".into(), host])
    } else {
        ("nslookup".to_string(), vec![host])
    };
    let _ = cmd;

    Ok(NetworkTestAction::Process {
        display: format!("{program} {}", proc_args.join(" ")),
        program,
        args: proc_args,
    })
}

fn parse_curl_args(args: &[String]) -> Result<NetworkTestAction, String> {
    let mut url: Option<String> = None;
    let mut head_only = false;
    let mut include_headers = false;
    let mut follow = false;
    let mut insecure = false;
    let mut verbose = false;
    let mut ipv4 = false;
    let mut ipv6 = false;

    for arg in args {
        match arg.as_str() {
            "-I" | "--head" => head_only = true,
            "-i" | "--include" => include_headers = true,
            "-L" | "--location" => follow = true,
            "-k" | "--insecure" => insecure = true,
            "-v" | "--verbose" => verbose = true,
            "-4" | "--ipv4" => ipv4 = true,
            "-6" | "--ipv6" => ipv6 = true,
            "-s" | "-S" | "-sS" | "--silent" | "--show-error" => {}
            _ if arg.starts_with('-') => {
                return Err(format!("出于安全限制，curl 暂不支持参数：{arg}（支持 -I、-i、-L、-k、-v、-4、-6）"));
            }
            _ => {
                if url.is_some() {
                    return Err("每次只能测试一个 HTTP/HTTPS URL".into());
                }
                let lower = arg.to_ascii_lowercase();
                if !(lower.starts_with("http://") || lower.starts_with("https://")) {
                    return Err("curl 仅支持 http:// 或 https:// 协议 URL".into());
                }
                if arg.chars().any(char::is_control) {
                    return Err("URL 包含非法控制字符".into());
                }
                url = Some(arg.clone());
            }
        }
    }

    let url = url.ok_or("请提供 http:// 或 https:// 目标 URL")?;
    let mut proc_args = vec!["-sS".to_string(), "--max-time".to_string(), "8".to_string()];
    if head_only || (!include_headers && !verbose) {
        proc_args.push("-I".into());
    }
    if include_headers {
        proc_args.push("-i".into());
    }
    if follow {
        proc_args.push("-L".into());
    }
    if insecure {
        proc_args.push("-k".into());
    }
    if verbose {
        proc_args.push("-v".into());
    }
    if ipv4 {
        proc_args.push("-4".into());
    }
    if ipv6 {
        proc_args.push("-6".into());
    }
    proc_args.push(url);

    Ok(NetworkTestAction::Process {
        display: format!("curl {}", proc_args.join(" ")),
        program: "curl".into(),
        args: proc_args,
    })
}

fn parse_network_command(raw: &str) -> Result<NetworkTestAction, String> {
    let tokens = tokenize_command(raw)?;
    let cmd = tokens[0]
        .to_ascii_lowercase()
        .trim_end_matches(".exe")
        .to_string();
    let rest = &tokens[1..];
    match cmd.as_str() {
        "help" | "?" => Ok(NetworkTestAction::Help),
        "tcping" | "nc" | "telnet" | "test-netconnection" | "tnc" => {
            parse_tcp_probe_args(&cmd, rest)
        }
        "ping" => parse_ping_args(rest),
        "tracert" | "traceroute" => parse_tracert_args(rest),
        "nslookup" | "dig" => parse_dns_args(&cmd, rest),
        "curl" => parse_curl_args(rest),
        other => Err(format!(
            "暂不支持命令「{other}」。支持：tcping、Test-NetConnection、nc、telnet、ping、curl、tracert、nslookup、help"
        )),
    }
}

fn help_text() -> String {
    [
        "支持的本地测试命令：",
        "  tcping <IP/域名> <端口> [-n 次数]        TCP 端口连通性与耗时测试（推荐）",
        "  Test-NetConnection <IP/域名> -Port <端口>  Windows 风格端口测试",
        "  nc -vz <IP/域名> <端口>                  Unix 风格端口测试",
        "  ping <IP/域名> [-n 次数]                 ICMP 连通性与延迟测试",
        "  curl -I <http(s)://URL>                  HTTP/HTTPS 响应头探测",
        "  tracert <IP/域名>                        路由追踪（最多 20 跳）",
        "  nslookup <域名>                          DNS 解析测试",
        "  clear / help                             清屏 / 查看帮助",
    ]
    .join("\n")
}

async fn run_tcp_probe(
    display: String,
    host: String,
    port: u16,
    count: u8,
) -> SecurityLocalTestResult {
    let started = Instant::now();
    let addrs: Vec<SocketAddr> = match tokio::net::lookup_host((host.as_str(), port)).await {
        Ok(list) => list.collect(),
        Err(error) => {
            return SecurityLocalTestResult {
                command: display,
                exit_code: 1,
                stdout: String::new(),
                stderr: format!("无法解析主机 {host}:{port}（{error}）"),
                duration_ms: started.elapsed().as_millis() as u64,
                timed_out: false,
            };
        }
    };

    if addrs.is_empty() {
        return SecurityLocalTestResult {
            command: display,
            exit_code: 1,
            stdout: String::new(),
            stderr: format!("主机 {host} 未返回可用 IP 地址"),
            duration_ms: started.elapsed().as_millis() as u64,
            timed_out: false,
        };
    }

    let target = addrs[0];
    let mut lines = vec![format!("正在测试 TCP 连通性：{host} ({}) 端口 {port} …", target.ip())];
    let mut success_count = 0u8;
    let mut latencies = Vec::new();
    let mut last_error = String::new();

    for seq in 1..=count {
        let probe_start = Instant::now();
        let outcome = tokio::time::timeout(
            Duration::from_millis(TCP_TIMEOUT_MS),
            tokio::net::TcpStream::connect(target),
        )
        .await;
        let elapsed_ms = probe_start.elapsed().as_millis() as u64;

        match outcome {
            Ok(Ok(_stream)) => {
                success_count += 1;
                latencies.push(elapsed_ms);
                lines.push(format!("[{seq}/{count}] 连接到 {target} 成功 · 耗时 {elapsed_ms} ms"));
            }
            Ok(Err(error)) => {
                last_error = error.to_string();
                lines.push(format!(
                    "[{seq}/{count}] 连接到 {target} 失败（耗时 {elapsed_ms} ms）：{last_error}"
                ));
            }
            Err(_) => {
                last_error = format!("连接超时（>{TCP_TIMEOUT_MS} ms，可能被安全组/防火墙拦截或服务未监听）");
                lines.push(format!("[{seq}/{count}] 连接到 {target} 超时（>{TCP_TIMEOUT_MS} ms）"));
            }
        }
        if seq < count {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    let summary = if success_count > 0 {
        let min_ms = latencies.iter().copied().min().unwrap_or(0);
        let max_ms = latencies.iter().copied().max().unwrap_or(0);
        let avg_ms = latencies.iter().sum::<u64>() / latencies.len().max(1) as u64;
        format!(
            "探测完成：成功 {success_count}/{count}，耗时 最小 {min_ms} ms / 平均 {avg_ms} ms / 最大 {max_ms} ms"
        )
    } else {
        format!("探测失败：0/{count} 成功；最近错误：{last_error}")
    };
    lines.push(summary);

    SecurityLocalTestResult {
        command: display,
        exit_code: if success_count > 0 { 0 } else { 1 },
        stdout: lines.join("\n"),
        stderr: String::new(),
        duration_ms: started.elapsed().as_millis() as u64,
        timed_out: false,
    }
}

#[cfg(target_os = "windows")]
fn decode_process_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.trim_start_matches('\u{feff}').to_string();
    }
    extern "system" {
        fn MultiByteToWideChar(
            code_page: u32,
            flags: u32,
            multi_byte_str: *const u8,
            cb_multi_byte: i32,
            wide_char_str: *mut u16,
            cch_wide_char: i32,
        ) -> i32;
    }
    let mut wide = vec![0u16; bytes.len()];
    let len = unsafe {
        MultiByteToWideChar(
            0,
            0,
            bytes.as_ptr(),
            bytes.len() as i32,
            wide.as_mut_ptr(),
            wide.len() as i32,
        )
    };
    if len > 0 {
        if let Ok(text) = String::from_utf16(&wide[..len as usize]) {
            return text;
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

#[cfg(not(target_os = "windows"))]
fn decode_process_bytes(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .trim_start_matches('\u{feff}')
        .to_string()
}

fn read_limited_stream<R: Read>(mut reader: R) -> Vec<u8> {
    let mut bytes = Vec::new();
    let _ = reader.by_ref().take((MAX_OUTPUT_BYTES + 1) as u64).read_to_end(&mut bytes);
    bytes
}

fn format_decoded_output(bytes: &[u8]) -> String {
    let truncated = bytes.len() > MAX_OUTPUT_BYTES;
    let slice = if truncated {
        &bytes[..MAX_OUTPUT_BYTES]
    } else {
        bytes
    };
    let text = decode_process_bytes(slice).replace("\r\n", "\n");
    if truncated {
        format!("{text}\n...[输出超过 128 KB，已截断]")
    } else {
        text
    }
}

async fn run_process_command(
    display: String,
    program: String,
    args: Vec<String>,
) -> Result<SecurityLocalTestResult, String> {
    tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let mut cmd = Command::new(&program);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }

        let mut child = cmd
            .spawn()
            .map_err(|error| format!("无法启动命令「{program}」：{error}"))?;
        let stdout_pipe = child.stdout.take().ok_or("无法捕获标准输出")?;
        let stderr_pipe = child.stderr.take().ok_or("无法捕获标准错误")?;

        let stdout_handle = std::thread::spawn(move || read_limited_stream(stdout_pipe));
        let stderr_handle = std::thread::spawn(move || read_limited_stream(stderr_pipe));

        let deadline = Instant::now() + Duration::from_secs(PROCESS_TIMEOUT_SECS);
        let mut timed_out = false;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(40));
                }
                _ => {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
            }
        };

        let stdout_bytes = stdout_handle.join().unwrap_or_default();
        let stderr_bytes = stderr_handle.join().unwrap_or_default();
        let stdout = format_decoded_output(&stdout_bytes).trim_end().to_string();
        let mut stderr = format_decoded_output(&stderr_bytes).trim_end().to_string();
        if timed_out {
            if !stderr.is_empty() {
                stderr.push('\n');
            }
            stderr.push_str(&format!("命令执行超过 {PROCESS_TIMEOUT_SECS} 秒，已终止。"));
        }

        Ok(SecurityLocalTestResult {
            command: display,
            exit_code: status.and_then(|s| s.code()).unwrap_or(-1),
            stdout,
            stderr,
            duration_ms: started.elapsed().as_millis() as u64,
            timed_out,
        })
    })
    .await
    .map_err(|_| "本地测试任务调度失败".to_string())?
}

#[tauri::command]
pub(crate) async fn run_security_local_test(command: String) -> PlatformResult<SecurityLocalTestResult> {
    let action = parse_network_command(&command)?;
    match action {
        NetworkTestAction::Help => Ok(SecurityLocalTestResult {
            command: "help".into(),
            exit_code: 0,
            stdout: help_text(),
            stderr: String::new(),
            duration_ms: 0,
            timed_out: false,
        }),
        NetworkTestAction::TcpProbe {
            display,
            host,
            port,
            count,
        } => Ok(run_tcp_probe(display, host, port, count).await),
        NetworkTestAction::Process {
            display,
            program,
            args,
        } => run_process_command(display, program, args)
            .await
            .map_err(Into::into),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_shell_metacharacters_and_flag_injection() {
        assert!(parse_network_command("ping 1.2.3.4 && whoami").is_err());
        assert!(parse_network_command("ping 1.2.3.4; cat /etc/passwd").is_err());
        assert!(parse_network_command("ping 1.2.3.4 | findstr TTL").is_err());
        assert!(parse_network_command("ping -t 1.2.3.4").is_err());
        assert!(parse_network_command("tcping -evil 80").is_err());
        assert!(parse_network_command("curl file:///etc/passwd").is_err());
        assert!(parse_network_command("curl -o out.txt https://example.com").is_err());
        assert!(parse_network_command("powershell -Command whoami").is_err());
    }

    #[test]
    fn parses_supported_tcp_and_network_commands() {
        assert_eq!(
            parse_network_command("tcping 27.187.77.233 10430").unwrap(),
            NetworkTestAction::TcpProbe {
                display: "tcping -n 3 27.187.77.233 10430".into(),
                host: "27.187.77.233".into(),
                port: 10430,
                count: 3,
            }
        );
        assert_eq!(
            parse_network_command("Test-NetConnection -ComputerName example.com -Port 443").unwrap(),
            NetworkTestAction::TcpProbe {
                display: "tcping -n 1 example.com 443".into(),
                host: "example.com".into(),
                port: 443,
                count: 1,
            }
        );
        assert_eq!(
            parse_network_command("nc -vz 192.0.2.10 22").unwrap(),
            NetworkTestAction::TcpProbe {
                display: "tcping -n 1 192.0.2.10 22".into(),
                host: "192.0.2.10".into(),
                port: 22,
                count: 1,
            }
        );
        assert!(matches!(
            parse_network_command("curl -I https://example.com:8443/health").unwrap(),
            NetworkTestAction::Process { program, .. } if program == "curl"
        ));
    }
}
