use chrono::{DateTime, Local, Utc};
use rusqlite::{params, Connection};
use std::fmt::Write;
use tauri::{AppHandle, WebviewWindow};

use super::{chat_caller, open_db};
use crate::core::{ai, error::PlatformResult, repositories::certificate_sync};

const LIMIT: usize = 8;
const SCOPES: &[(&str, &str)] = &[
    ("备忘录", "notes"),
    ("身份验证器", "authenticator"),
    ("验证器", "authenticator"),
    ("笔记", "notes"),
    ("证书", "certificates"),
    ("域名备案", "icp_module"),
    ("域名解析", "dns_module"),
    ("域名", "domain"),
    ("云服务器", "ecs"),
    ("服务器", "ecs"),
    ("轻量服务器", "swas"),
    ("轻量应用服务器", "swas"),
    ("对象存储", "oss"),
    ("存储桶", "oss"),
    ("云数据库", "rds"),
    ("数据库", "rds"),
    ("Redis", "redis"),
    ("边缘站点", "esa"),
    ("ESA", "esa"),
    ("云资源", "assets"),
    ("云资产", "assets"),
    ("资产", "assets"),
    ("Workers", "workers"),
    ("Pages", "pages"),
    ("隧道", "tunnel"),
    ("DNS 记录", "dns_module"),
    ("DNS解析", "dns_module"),
    ("DNS", "dns_module"),
    ("备案", "icp_module"),
    ("多云账号", "accounts"),
    ("多云账户", "accounts"),
    ("云账号", "accounts"),
    ("云账户", "accounts"),
    ("受管主机", "hosts"),
    ("终端主机", "hosts"),
    ("SSH 主机", "hosts"),
    ("运维面板", "panels"),
    ("宝塔面板", "panels"),
    ("面板", "panels"),
];
const HELP: &str = "用法：直接发账号或「验证码 账号」获取身份验证器实时验证码（多厂商一并返回）、直接发域名（如 example.com）走阿里云域名检测；也支持查备忘录、查多云账号、查余额、查证书、查云服务器、查云资源。";

fn balance_query(message: &str) -> Option<&str> {
    let (before, after) = message.split_once("余额")?;
    let prefix = ["查一下", "查查", "查询", "查看", "查", "看看"]
        .into_iter().find_map(|prefix| before.trim().strip_prefix(prefix));
    let name = prefix.unwrap_or(before).trim().trim_end_matches(['的', ' ']);
    let tail = after.trim().trim_end_matches(['啊', '呀', '吗', '呢', '吧', ' ']);
    if prefix.is_some() && name.is_empty() {
        return Some(after.trim_start_matches([':', '：', ' ']).trim_end());
    }
    let question = matches!(tail, "还有多少" | "还剩多少" | "剩多少" | "有多少" | "是多少" | "多少" | "还剩多少钱" | "还有多少钱" | "有多少钱");
    if question || (prefix.is_some() && tail.is_empty()) {
        return Some(name);
    }
    None
}

fn domain_asset_query(message: &str) -> Option<&str> {
    let message = ["查一下", "查询", "查看", "查", "看看"]
        .into_iter()
        .find_map(|prefix| message.strip_prefix(prefix))
        .unwrap_or(message)
        .trim_start();
    let (message, leading_asset_scope) = ["资产查询", "云资产", "资产", "云资源"]
        .into_iter()
        .find_map(|prefix| message.strip_prefix(prefix))
        .map_or((message, false), |rest| (rest.trim_start_matches([' ', ':', '：']), true));
    let (domain, suffix) = message.split_at(
        message.find(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '.' | '-'))
            .unwrap_or(message.len()),
    );
    let suffix = suffix.trim().trim_start_matches('的').trim_start();
    if !(leading_asset_scope && suffix.is_empty()) && !matches!(suffix, "资产查询" | "资产" | "云资产" | "云资源" | "有哪些资产" | "有哪些资源") {
        return None;
    }
    let domain = domain.strip_suffix('.').unwrap_or(domain);
    let (_, zone) = domain.rsplit_once('.')?;
    if domain.len() > 253 || !zone.bytes().any(|b| b.is_ascii_alphabetic()) ||
        !domain.split('.').all(|label| !label.is_empty() && label.len() <= 63 &&
            !label.starts_with('-') && !label.ends_with('-')) {
        return None;
    }
    Some(domain)
}

fn is_valid_standalone_domain(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains('@')
        || trimmed.chars().any(char::is_whitespace)
    {
        return false;
    }
    let without_scheme = trimmed
        .split_once("://")
        .map(|(scheme, rest)| {
            if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
                Some(rest)
            } else {
                None
            }
        })
        .unwrap_or(Some(trimmed));
    let Some(without_scheme) = without_scheme else {
        return false;
    };
    let host_port = without_scheme.split('/').next().unwrap_or("");
    let host = if let Some((h, p)) = host_port.rsplit_once(':') {
        if !h.is_empty() && p.chars().all(|c| c.is_ascii_digit()) {
            h
        } else {
            return false;
        }
    } else {
        host_port
    };
    let host = host.strip_suffix('.').unwrap_or(host);
    let Some((_, tld)) = host.rsplit_once('.') else {
        return false;
    };
    if host.len() > 253
        || tld.len() < 2
        || !tld.bytes().all(|b| b.is_ascii_alphabetic())
    {
        return false;
    }
    host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

fn domain_check_query<'a>(raw: &'a str, normalized: &'a str) -> Option<&'a str> {
    let raw_trimmed = raw.trim();
    if is_valid_standalone_domain(raw_trimmed) {
        return Some(raw_trimmed);
    }
    let stripped = [
        "阿里云域名检测",
        "域名检测",
        "检测域名",
        "检测一下域名",
        "查一下域名检测",
        "测一下域名",
        "测一下",
        "检测一下",
        "检测",
    ]
    .into_iter()
    .find_map(|prefix| normalized.strip_prefix(prefix))
    .map(|rest| rest.trim_start_matches([' ', ':', '：']).trim());
    if let Some(target) = stripped {
        if is_valid_standalone_domain(target) {
            return Some(target);
        }
    }
    for suffix in ["阿里云域名检测", "域名检测", "检测一下", "检测"] {
        if let Some(before) = normalized.strip_suffix(suffix) {
            let target = before.trim().trim_end_matches(['的', ' ']);
            if is_valid_standalone_domain(target) {
                return Some(target);
            }
        }
    }
    None
}

fn otp_code_query(message: &str) -> Option<&str> {
    let stripped_verb = [
        "查一下",
        "查查",
        "查询",
        "查看",
        "获取",
        "发一下",
        "发给我",
        "发我",
        "给我",
        "找一下",
        "看看",
        "查",
        "找",
    ]
    .into_iter()
    .find_map(|prefix| message.strip_prefix(prefix))
    .unwrap_or(message)
    .trim_start();
    let stripped_owner = stripped_verb
        .strip_prefix("我的")
        .unwrap_or(stripped_verb)
        .trim_start();

    let keywords = [
        "身份验证器验证码",
        "验证器验证码",
        "身份验证器",
        "验证器",
        "动态验证码",
        "动态码",
        "验证码",
        "totp",
        "2fa",
        "otp",
    ];
    let lower = stripped_owner.to_ascii_lowercase();
    for kw in keywords {
        if lower.starts_with(kw) {
            let term = stripped_owner[kw.len()..]
                .trim_start_matches([' ', ':', '：', '的'])
                .trim();
            return Some(term);
        }
        if lower.ends_with(kw) {
            let before = stripped_owner[..stripped_owner.len() - kw.len()]
                .trim()
                .trim_end_matches(['的', ' ', ':', '：']);
            if !before.is_empty()
                && !before.contains("怎么")
                && !before.contains("如何")
                && !before.contains("为什么")
            {
                return Some(before);
            }
        }
    }
    None
}

fn bare_account_candidate(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    let char_count = trimmed.chars().count();
    if !(2..=120).contains(&char_count) {
        return None;
    }
    if trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    if trimmed.ends_with(['。', '？', '?', '！', '!', '，', ',']) {
        return None;
    }
    if trimmed.contains("怎么")
        || trimmed.contains("如何")
        || trimmed.contains("为什么")
        || trimmed.contains("什么")
    {
        return None;
    }
    Some(trimmed)
}

fn query(raw_message: &str) -> Option<(&'static str, &str)> {
    let message = raw_message
        .trim()
        .trim_end_matches(['。', '？', '?', '！', '!']);
    let message = message
        .strip_prefix("小小驼")
        .unwrap_or(message)
        .trim_start_matches(['，', ',', ' ']);
    let message = message.strip_prefix("请").unwrap_or(message).trim_start();
    let message = message
        .strip_prefix("你帮我")
        .or_else(|| message.strip_prefix("帮我"))
        .unwrap_or(message)
        .trim_start();
    if let Some(domain) = domain_asset_query(message) {
        return Some(("domain_assets", domain));
    }
    if let Some(domain) = domain_check_query(raw_message, message) {
        return Some(("domain_check", domain));
    }
    if let Some(name) = balance_query(message) {
        return Some(("balance", name));
    }
    if let Some(term) = otp_code_query(message) {
        return Some(("authenticator", term));
    }
    let lower = message.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "几点了" | "现在几点" | "现在几点了" | "本机时间"
    ) {
        return Some(("time", ""));
    }
    if lower.contains("证书")
        && lower.contains("到期")
        && (lower.contains("天内") || lower.starts_with("快到期") || lower.starts_with("哪些证书"))
    {
        return Some(("expiry", message));
    }
    if let Some(rest) = message
        .strip_prefix("从")
        .and_then(|rest| rest.trim_start().strip_prefix("备忘录"))
    {
        let rest = rest.trim_start();
        let rest = ["里面", "里", "中"]
            .into_iter()
            .find_map(|prefix| rest.strip_prefix(prefix))
            .unwrap_or(rest)
            .trim_start();
        let rest = ["查一下", "找一下", "查询", "搜索", "查找", "找", "查", "搜"]
            .into_iter()
            .find_map(|prefix| rest.strip_prefix(prefix))
            .unwrap_or(rest);
        return Some(("notes", rest.trim()));
    }
    if let Some(rest) = [
        "查看",
        "读取",
        "查一下",
        "查找",
        "查询",
        "搜索",
        "看看",
        "列出",
        "找一下",
        "查",
        "搜",
    ]
    .into_iter()
    .find_map(|prefix| message.strip_prefix(prefix))
    {
        let rest = rest.trim_start();
        let rest = rest.strip_prefix("我的").unwrap_or(rest).trim_start();
        let rest = rest
            .strip_prefix("云枢")
            .unwrap_or(rest)
            .trim_start_matches([' ', '里', '的']);
        let lower = rest.to_ascii_lowercase();
        for &(label, scope) in SCOPES {
            if lower.starts_with(&label.to_ascii_lowercase()) {
                let term = rest[label.len()..]
                    .trim_start_matches([' ', ':', '：'])
                    .trim();
                return Some((scope, term));
            }
        }
        if matches!(rest, "" | "本地资料" | "资料") {
            return Some(("help", ""));
        }
    }
    if let Some(account) = bare_account_candidate(raw_message) {
        return Some(("authenticator_auto", account));
    }
    None
}

fn sanitize_otp_cell(value: &str) -> String {
    value
        .replace('|', "／")
        .replace(['\r', '\n'], " ")
        .trim()
        .to_string()
}

fn format_otp_reply(
    keyword: &str,
    matches: &[crate::commands::authenticator::PetOtpMatch],
) -> String {
    let mut out = String::new();
    if keyword.is_empty() {
        let _ = writeln!(
            out,
            "已找到 **{}** 个身份验证器验证码（点击验证码或复制按钮即可一键复制）：\n",
            matches.len()
        );
    } else {
        let _ = writeln!(
            out,
            "已找到 **{}** 个与 `{}` 匹配的身份验证器验证码（点击验证码或复制按钮即可一键复制）：\n",
            matches.len(),
            keyword.replace('`', "")
        );
    }
    out.push_str("```otp\n");
    for item in matches {
        let issuer = sanitize_otp_cell(if item.issuer.trim().is_empty() {
            "未分类厂商"
        } else {
            item.issuer.trim()
        });
        let account = sanitize_otp_cell(&item.account);
        let ttl = if item.kind == "hotp" {
            "HOTP".to_string()
        } else {
            format!("{}s", item.remaining)
        };
        let _ = writeln!(out, "{issuer} | {account} | {} | {ttl}", item.code);
    }
    out.push_str("```");
    out
}

fn safe_text(text: &str, max: usize) -> String {
    if text.len() > 32_000 {
        return "[内容较长，请在原模块查看]".into();
    }
    match ai::preview(text) {
        Ok(preview) => {
            let mut output = preview.text.chars().take(max).collect::<String>();
            if preview.text.chars().count() > max {
                output.push('…');
            }
            output
        }
        Err(_) => "[已省略含凭据的内容]".into(),
    }
}

fn snippet(body: &str, term: &str) -> String {
    let matching_line = if term.is_empty() {
        None
    } else {
        body.lines()
            .find(|line| line.to_ascii_lowercase().contains(term))
    };
    let excerpt = matching_line.unwrap_or(body.trim());
    if let Some(offset) = excerpt
        .to_ascii_lowercase()
        .find(term)
        .filter(|_| !term.is_empty())
    {
        let start = excerpt[..offset]
            .char_indices()
            .rev()
            .nth(48)
            .map_or(0, |(index, _)| index);
        let text = safe_text(&excerpt[start..], 240);
        return if start > 0 {
            format!("…{text}")
        } else {
            text
        };
    }
    safe_text(excerpt, 240)
}

fn notes(db: &Connection, term: &str) -> rusqlite::Result<Vec<String>> {
    let mut statement = db.prepare(
        "WITH entries AS (
             SELECT title, group_name, pinned, updated_at, id,
                CASE WHEN account='' AND password='' THEN body ELSE NULL END AS searchable_body,
                instr(lower(title), ?1)>0 OR instr(lower(group_name), ?1)>0
                    OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(tags_json) THEN tags_json ELSE '[]' END)
                        WHERE type='text' AND instr(lower(value), ?1)>0) AS metadata_match
             FROM memo_notes WHERE deleted_at IS NULL
         ) SELECT title, group_name, searchable_body, metadata_match
         FROM entries WHERE metadata_match OR instr(lower(searchable_body), ?1)>0
         ORDER BY pinned DESC, updated_at DESC, id DESC",
    )?;
    let mut rows = statement.query([term])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let title: String = row.get(0)?;
        let group: String = row.get(1)?;
        let body: Option<String> = row.get(2)?;
        let metadata_match: bool = row.get(3)?;
        // Filter complete lines before testing body matches or displaying excerpts.
        let preview = body.as_deref().and_then(|body| ai::preview(body).ok());
        if !metadata_match
            && !preview.as_ref().is_some_and(|value| {
                value.text.lines().any(|line| {
                    line != "[已移除可能含凭据的行]" && line.to_ascii_lowercase().contains(term)
                })
            })
        {
            continue;
        }
        let title = safe_text(&title, 100);
        let group = safe_text(&group, 30);
        let excerpt = match (body, preview) {
            (_, Some(preview)) => snippet(&preview.text, term),
            (Some(_), None) => "正文请在备忘录查看。".into(),
            (None, None) => "此条目含账号或密码字段，正文可在备忘录查看。".into(),
        };
        items.push(format!("{title}（{group}）\n{excerpt}"));
        if items.len() > LIMIT {
            break;
        }
    }
    Ok(items)
}

fn certificates(db: &Connection, scope: &str, term: &str) -> Result<Vec<String>, String> {
    let now = Utc::now().timestamp();
    let days = term
        .split_once("天内")
        .and_then(|(before, _)| {
            before
                .trim_end()
                .rsplit(|c: char| !c.is_ascii_digit())
                .next()
        })
        .and_then(|days| days.parse::<i64>().ok())
        .unwrap_or(30);
    if scope == "expiry" && !(1..=3650).contains(&days) {
        return Err("请输入 1 到 3650 天以内的证书查询范围。".into());
    }
    let mut items = certificate_sync::list(db).map_err(|_| "无法读取证书摘要")?;
    if scope == "expiry" {
        items.sort_by_key(|item| item.metadata.not_after.unwrap_or(i64::MAX));
    }
    Ok(items
        .into_iter()
        .map(|item| item.metadata)
        .filter(|item| {
            if scope == "expiry" {
                return item
                    .not_after
                    .is_some_and(|expiry| (now..=now + days * 86400).contains(&expiry));
            }
            if scope == "domain_assets" {
                return std::iter::once(&item.primary_domain).chain(&item.domains)
                    .any(|domain| related_domain(domain, term));
            }
            item.domains
                .iter()
                .any(|domain| domain.to_ascii_lowercase().contains(term))
                || item.primary_domain.to_ascii_lowercase().contains(term)
        })
        .take(LIMIT + 1)
        .map(|item| {
            let date = item
                .not_after
                .and_then(|expiry| DateTime::from_timestamp(expiry, 0))
                .map(|date| {
                    date.with_timezone(&Local)
                        .format("%Y-%m-%d %H:%M")
                        .to_string()
                })
                .unwrap_or_else(|| "未知".into());
            format!("{} · 到期 {date}", safe_text(&item.primary_domain, 253))
        })
        .collect())
}

fn balance_key(value: &str) -> String {
    value.chars().filter(|c| !c.is_whitespace() && !matches!(c, '-' | '－' | '–' | '—'))
        .flat_map(char::to_lowercase).collect()
}

fn account_balance(db: &Connection, term: &str) -> rusqlite::Result<String> {
    let phrase = balance_key(term);
    if phrase.is_empty() {
        return Ok("请提供云枢账号名称，例如「查余额 生产阿里云」。".into());
    }
    let mut stmt = db.prepare(
        "SELECT a.account_name, a.cloud_type, a.enabled, b.payload_json, b.fetched_at
         FROM cloud_accounts a LEFT JOIN cloud_account_balances b ON b.account_id=a.id AND b.cloud_type=a.cloud_type
         WHERE a.deleted_at IS NULL ORDER BY a.sort_order, a.id",
    )?;
    let mut rows = stmt.query([])?;
    let mut exact = Vec::new();
    let mut partial = Vec::new();
    let alias = phrase.strip_prefix("我的").filter(|alias| !alias.is_empty());
    while let Some(row) = rows.next()? {
        let name: String = row.get(0)?;
        let key = balance_key(&name);
        let list = if key == phrase { &mut exact }
            else if key.contains(&phrase) || alias.is_some_and(|alias| key.contains(alias)) { &mut partial }
            else { continue };
        if list.len() <= LIMIT {
            list.push((name, row.get::<_, String>(1)?, row.get::<_, bool>(2)?, row.get::<_, Option<String>>(3)?, row.get::<_, Option<i64>>(4)?));
        }
    }
    let mut matches = if exact.is_empty() { partial } else { exact };
    if matches.is_empty() {
        return Ok("没有找到匹配的云账号，请使用账号管理中的名称再试。".into());
    }
    if matches.len() > 1 {
        let names = matches.iter().take(LIMIT).map(|item| safe_text(&item.0, 100)).collect::<Vec<_>>().join("、");
        return Ok(format!("找到多个云账号：{names}。请提供更完整的名称再查余额。"));
    }
    let (name, cloud, enabled, payload, time) = matches.pop().expect("one matching account");
    let name = safe_text(&name, 100);
    if !enabled { return Ok(format!("「{name}」已停用。")); }
    if !crate::cloud::finance::supports_balance(&cloud) {
        return Ok(format!("云枢当前未接入「{name}」的余额查询。"));
    }
    let payload = payload.and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok());
    let Some(payload) = payload else {
        return Ok(format!("「{name}」暂无本地余额缓存，可在账号管理中刷新余额。"));
    };
    let last_check = time.and_then(DateTime::from_timestamp_millis).map(|time| {
        format!("缓存更新时间：{}。", time.with_timezone(&Local).format("%Y-%m-%d %H:%M"))
    }).unwrap_or_default();
    let amount = ["available_amount", "available_cash_amount"].into_iter()
        .find_map(|field| payload.get(field).and_then(serde_json::Value::as_f64));
    if payload["balance_status"].as_str() == Some("ok") {
        if let Some(amount) = amount {
            let currency = payload["currency"].as_str()
                .filter(|code| code.len() == 3 && code.bytes().all(|ch| ch.is_ascii_uppercase()))
                .map(str::to_owned)
                .or_else(|| crate::cloud::finance::default_currency(&cloud).as_str().map(str::to_owned))
                .unwrap_or_default();
            return Ok(format!("「{name}」的本地缓存可用余额为 {amount:.2} {currency}。\n{last_check}"));
        }
    }
    Ok(format!("「{name}」最近一次查询未取得可用余额，可在账号管理中重试。\n{last_check}"))
}

fn related_domain(candidate: &str, term: &str) -> bool {
    let candidate = candidate.trim_end_matches('.').to_ascii_lowercase();
    candidate == term || candidate.strip_suffix(term).is_some_and(|prefix| prefix.ends_with('.'))
        || candidate.strip_prefix("*.").is_some_and(|zone| {
            term.strip_suffix(zone).and_then(|prefix| prefix.strip_suffix('.'))
                .is_some_and(|label| !label.is_empty() && !label.contains('.'))
        })
}

fn local_time(timestamp: i64) -> String {
    DateTime::from_timestamp_millis(timestamp)
        .map(|time| time.with_timezone(&Local).format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_else(|| "未知".into())
}

fn domain_asset_rows(db: &Connection, scope: &str, term: &str) -> rusqlite::Result<Vec<String>> {
    let sql = if scope == "baota" {
        "SELECT l.site_name, p.name, l.last_checked_at
         FROM certificate_source_links l JOIN panel_connections p ON p.id=l.panel_id
         WHERE p.deleted_at IS NULL AND EXISTS (
             SELECT 1 FROM json_each(CASE WHEN json_valid(l.site_domains_json) THEN l.site_domains_json ELSE '[]' END)
             WHERE type='text' AND (rtrim(lower(value), '.')=?1 OR substr(rtrim(lower(value), '.'), -length(?1)-1)='.' || ?1)
             UNION ALL SELECT 1 WHERE rtrim(lower(l.site_name), '.')=?1
         ) AND ?3='baota'
         ORDER BY l.last_checked_at DESC, l.id LIMIT ?2"
    } else {
        "WITH assets AS (
             SELECT c.asset_key, a.account_name, c.fetched_at,
                    CASE WHEN json_valid(c.payload_json) THEN c.payload_json ELSE '{}' END AS data
             FROM cloud_assets c JOIN cloud_accounts a ON a.id=c.account_id
             WHERE a.deleted_at IS NULL AND c.resource_type=?3
         ), names AS (
             SELECT account_name, fetched_at, asset_key,
                    coalesce(nullif(data->>'DomainName',''), nullif(data->>'SiteName',''),
                             nullif(data->>'ZoneName',''), nullif(data->>'domain',''),
                             nullif(data->>'name',''), nullif(data->>'Name',''), asset_key) AS label
             FROM assets
         ), domains AS (
             SELECT *, rtrim(lower(label), '.') AS host FROM names
         )
         SELECT CAST(label AS TEXT), account_name, fetched_at FROM domains
         WHERE host=?1 OR substr(host, -length(?1)-1)='.' || ?1 OR rtrim(lower(asset_key), '.')=?1
         ORDER BY fetched_at DESC, account_name, asset_key LIMIT ?2"
    };
    let mut statement = db.prepare(sql)?;
    let rows = statement.query_map(params![term, LIMIT + 1, scope], |row| {
        let name: String = row.get(0)?;
        let owner: String = row.get(1)?;
        let timestamp: Option<i64> = row.get(2)?;
        let mut item = format!("{} · {}", safe_text(&name, 253), safe_text(&owner, 120));
        if let Some(timestamp) = timestamp {
            let _ = write!(item, " · 同步于 {}", local_time(timestamp));
        }
        Ok(item)
    })?;
    rows.collect()
}

fn append_local_section(reply: &mut String, source: &str, items: &[String], empty: &str) {
    let _ = write!(reply, "\n\n【本地来源 · {source}】");
    if items.is_empty() {
        let _ = write!(reply, "\n{empty}");
    }
    for (index, item) in items.iter().take(LIMIT).enumerate() {
        let _ = write!(reply, "\n{}. {item}", index + 1);
    }
    if items.len() > LIMIT {
        reply.push_str("\n还有更多结果，可在对应模块查看。");
    }
}

fn domain_assets(db: &Connection, term: &str) -> Result<String, String> {
    let mut reply = format!("云枢本地资产查询 · {term}");
    for (scope, source, coverage_sql) in [
        ("domain", "域名管理", "SELECT EXISTS(SELECT 1 FROM cloud_assets c JOIN cloud_accounts a ON a.id=c.account_id WHERE a.deleted_at IS NULL AND c.resource_type=?1)"),
        ("esa", "边缘站点", "SELECT EXISTS(SELECT 1 FROM cloud_assets c JOIN cloud_accounts a ON a.id=c.account_id WHERE a.deleted_at IS NULL AND c.resource_type=?1)"),
        ("baota", "宝塔站点证书巡检", "SELECT EXISTS(SELECT 1 FROM certificate_source_links l JOIN panel_connections p ON p.id=l.panel_id WHERE p.deleted_at IS NULL AND ?1='baota')"),
    ] {
        let items = domain_asset_rows(db, scope, term).map_err(|_| "无法查询本地域名资产")?;
        let empty = if !items.is_empty() {
            ""
        } else if db.query_row(coverage_sql, [scope], |row| row.get::<_, bool>(0))
            .map_err(|_| "无法检查本地资产缓存")? {
            "本地缓存中没有匹配记录。"
        } else {
            "暂无本地缓存，可到对应模块同步后再查。"
        };
        append_local_section(&mut reply, source, &items, empty);
    }
    append_local_section(&mut reply, "证书管理", &certificates(db, "domain_assets", term)?, "本地没有匹配的证书。");
    reply.push_str("\n\nDNS 记录和备案详情可在云枢的域名管理中查询。");
    Ok(reply)
}

fn summaries(db: &Connection, scope: &str, term: &str) -> rusqlite::Result<Vec<String>> {
    let sql = match scope {
        "accounts" => "SELECT account_name, cloud_type || ' · ' || CASE WHEN enabled=1 THEN '启用' ELSE '停用' END
            FROM cloud_accounts WHERE deleted_at IS NULL
            AND (instr(lower(account_name),?1)>0 OR instr(lower(cloud_type),?1)>0 OR instr(lower(coalesce(group_name,'')),?1)>0)
            ORDER BY sort_order, id LIMIT ?2",
        "hosts" => "SELECT name, host || ':' || port || ' · ' || status
            FROM managed_hosts WHERE deleted_at IS NULL
            AND (instr(lower(name),?1)>0 OR instr(lower(host),?1)>0 OR instr(lower(coalesce(group_name,'')),?1)>0)
            ORDER BY name COLLATE NOCASE, id LIMIT ?2",
        "panels" => "SELECT name, status FROM panel_connections WHERE deleted_at IS NULL
            AND (instr(lower(name),?1)>0 OR instr(lower(coalesce(group_name,'')),?1)>0)
            ORDER BY sort_order, id LIMIT ?2",
        _ => "WITH assets AS (
            SELECT c.asset_key, c.resource_type, c.region_id, a.account_name,
                   CASE WHEN json_valid(c.payload_json) THEN c.payload_json ELSE '{}' END AS data
            FROM cloud_assets c JOIN cloud_accounts a ON a.id=c.account_id
            WHERE a.deleted_at IS NULL AND (?3='assets' OR c.resource_type=?3)
        ), names AS (
            SELECT *, coalesce(nullif(json_extract(data,'$.InstanceName'),''),
                nullif(json_extract(data,'$.DomainName'),''), nullif(json_extract(data,'$.BucketName'),''),
                nullif(json_extract(data,'$.DBInstanceDescription'),''), nullif(json_extract(data,'$.Name'),''),
                nullif(json_extract(data,'$.name'),''), asset_key) AS label
            FROM assets
        ) SELECT CAST(label AS TEXT), resource_type || ' · ' || account_name || coalesce(' · ' || region_id,'')
            FROM names WHERE instr(lower(label),?1)>0 OR instr(lower(asset_key),?1)>0
                OR instr(lower(account_name),?1)>0 OR instr(lower(coalesce(region_id,'')),?1)>0
            ORDER BY resource_type, label COLLATE NOCASE, asset_key LIMIT ?2",
    };
    let mut statement = db.prepare(sql)?;
    let result = |row: &rusqlite::Row<'_>| {
        let title: String = row.get(0)?;
        let detail: String = row.get(1)?;
        Ok(format!(
            "{} · {}",
            safe_text(&title, 160),
            safe_text(&detail, 120)
        ))
    };
    if statement.parameter_count() == 3 {
        statement
            .query_map(params![term, LIMIT + 1, scope], result)?
            .collect()
    } else {
        statement
            .query_map(params![term, LIMIT + 1], result)?
            .collect()
    }
}

#[tauri::command]
pub async fn pet_chat_lookup(
    window: WebviewWindow,
    app: AppHandle,
    message: String,
    has_image: Option<bool>,
    direct_only: Option<bool>,
) -> PlatformResult<Option<String>> {
    chat_caller(&window)?;
    if message.len() > 8000 {
        return Err("查询文本过长。".into());
    }
    let Some((scope, term)) = query(&message) else {
        return Ok(None);
    };
    if direct_only.unwrap_or(false)
        && !matches!(
            scope,
            "authenticator" | "authenticator_auto" | "domain_check" | "expiry"
        )
    {
        return Ok(None);
    }
    if has_image.unwrap_or(false) {
        if scope == "authenticator_auto" {
            return Ok(None);
        }
        return Err("本地查询使用文字关键词，请先移除待发送的图片。".into());
    }
    if term.chars().count() > 160 {
        if scope == "authenticator_auto" {
            return Ok(None);
        }
        return Err("查询关键词过长，请缩短至 160 个字符以内。".into());
    }
    if scope == "domain_check" {
        let app_for_lock = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let db = open_db().map_err(|_| "无法打开云枢本地资料".to_string())?;
            crate::commands::app_lock::require_unlocked(&app_for_lock, &db)
        })
        .await
        .map_err(|_| "本地校验任务执行失败")??;
        let report = crate::core::pet_agent::dev_toolbox::format_domain_check_report(term).await?;
        return Ok(Some(report));
    }
    if scope == "time" {
        return Ok(Some(
            Local::now().format("本机时间 %Y-%m-%d %H:%M").to_string(),
        ));
    }
    if scope == "help" {
        return Ok(Some(HELP.into()));
    }
    if scope == "dns_module" {
        return Ok(Some("【云枢模块指引 · 域名管理】\n选择域名后打开「解析管理」，即可查看 DNS 记录。此次未读取记录。".into()));
    }
    if scope == "icp_module" {
        return Ok(Some("【云枢模块指引 · 域名管理】\n选择域名后打开「备案查询」，即可查询备案详情。此次未读取记录。".into()));
    }
    let raw_term = term.trim().to_string();
    let term = raw_term.to_ascii_lowercase();
    let response = tauri::async_runtime::spawn_blocking(move || {
        let db = open_db().map_err(|_| "无法打开云枢本地资料".to_string())?;
        crate::commands::app_lock::require_unlocked(&app, &db)?;
        if scope == "authenticator" || scope == "authenticator_auto" {
            use tauri::Manager;
            let store = app.state::<crate::core::authenticator::vault::VaultStore>();
            let account_only = scope == "authenticator_auto";
            let matched = match crate::commands::authenticator::pet_entry_codes(
                &store,
                &raw_term,
                account_only,
            ) {
                Ok(items) => items,
                Err(_) if account_only => return Ok(None),
                Err(err) => return Err(err),
            };
            crate::commands::app_lock::require_unlocked(&app, &db)?;
            if matched.is_empty() {
                if account_only {
                    return Ok(None);
                }
                let hint = if raw_term.is_empty() {
                    "【身份验证器】\n本地身份验证器暂无条目。".to_string()
                } else {
                    format!("【身份验证器】\n没有找到与 `{}` 匹配的验证码条目。", raw_term.replace('`', ""))
                };
                return Ok(Some(hint));
            }
            return Ok(Some(format_otp_reply(&raw_term, &matched)));
        }
        if scope == "balance" {
            let reply = account_balance(&db, &term).map_err(|_| "无法读取本地余额缓存")?;
            crate::commands::app_lock::require_unlocked(&app, &db)?;
            return Ok(Some(format!("【本地来源 · 多云账号与余额缓存】\n{reply}")));
        }
        if scope == "domain_assets" {
            let reply = domain_assets(&db, &term)?;
            crate::commands::app_lock::require_unlocked(&app, &db)?;
            return Ok(Some(reply));
        }
        let items = match scope {
            "notes" => notes(&db, &term).map_err(|_| "无法查询备忘录")?,
            "certificates" | "expiry" => certificates(&db, scope, &term)?,
            _ => summaries(&db, scope, &term).map_err(|_| "无法查询云枢本地资料")?,
        };
        crate::commands::app_lock::require_unlocked(&app, &db)?;
        let source = match scope {
            "notes" => "备忘录",
            "certificates" | "expiry" => "证书管理",
            "accounts" => "多云账号",
            "hosts" => "受管主机",
            "panels" => "运维面板",
            _ => "云资源缓存",
        };
        let mut reply = String::new();
        append_local_section(&mut reply, source, &items, "本地没有匹配的记录。可以换个关键词，或在云枢对应模块查看。");
        let reply = reply.trim_start().to_owned();
        Ok::<_, String>(Some(reply))
    })
    .await
    .map_err(|_| "本地查询任务执行失败")??;
    Ok(response)
}

/// 供桌宠内置 Agent 调用的只读云枢资产查询（强制校验应用锁，永不返回凭据/密钥）。
pub(crate) async fn agent_lookup(
    app: AppHandle,
    scope: &str,
    keyword: &str,
) -> Result<String, String> {
    let scope = scope.trim().to_ascii_lowercase();
    let allowed = [
        "assets",
        "accounts",
        "balance",
        "ecs",
        "swas",
        "domain",
        "domain_assets",
        "certificates",
        "expiry",
        "oss",
        "rds",
        "redis",
        "esa",
        "hosts",
        "panels",
        "notes",
    ];
    if !allowed.contains(&scope.as_str()) {
        return Err(format!("不支持的云枢查询类别：{scope}"));
    }
    let term = keyword.trim().to_ascii_lowercase();
    if term.chars().count() > 160 {
        return Err("查询关键词过长，请缩短至 160 字符以内".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_db().map_err(|_| "无法打开云枢本地资料".to_string())?;
        crate::commands::app_lock::require_unlocked(&app, &db)?;
        if scope == "balance" {
            let reply = account_balance(&db, &term).map_err(|_| "无法读取本地余额缓存")?;
            crate::commands::app_lock::require_unlocked(&app, &db)?;
            return Ok(format!("【本地来源 · 多云账号与余额缓存】\n{reply}"));
        }
        if scope == "domain_assets" {
            let reply = domain_assets(&db, &term)?;
            crate::commands::app_lock::require_unlocked(&app, &db)?;
            return Ok(reply);
        }
        let items = match scope.as_str() {
            "notes" => notes(&db, &term).map_err(|_| "无法查询备忘录")?,
            "certificates" | "expiry" => certificates(&db, &scope, &term)?,
            _ => summaries(&db, &scope, &term).map_err(|_| "无法查询云枢本地资料")?,
        };
        crate::commands::app_lock::require_unlocked(&app, &db)?;
        let source = match scope.as_str() {
            "notes" => "备忘录",
            "certificates" | "expiry" => "证书管理",
            "accounts" => "多云账号",
            "hosts" => "受管主机",
            "panels" => "运维面板",
            _ => "云资源缓存",
        };
        let mut reply = String::new();
        append_local_section(&mut reply, source, &items, "本地没有匹配的记录。");
        Ok::<_, String>(reply.trim_start().to_owned())
    })
    .await
    .map_err(|_| "云枢本地查询任务失败".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_explicit_queries_and_preserves_the_keyword() {
        assert_eq!(
            query("小小驼，请帮我从 备忘录里面查一下一期交接。"),
            Some(("notes", "一期交接"))
        );
        assert_eq!(
            query("查云枢里的域名 example.com"),
            Some(("domain", "example.com"))
        );
        assert_eq!(query("wlphp.com 资产查询"), Some(("domain_assets", "wlphp.com")));
        assert_eq!(query("资产查询：example.test"), Some(("domain_assets", "example.test")));
        assert_eq!(query("查域名备案 example.test"), Some(("icp_module", "example.test")));
        assert_eq!(query("查云资源 example.test"), Some(("domain_assets", "example.test")));
        assert_eq!(query("帮我看看 EXAMPLE.test. 有哪些资产"), Some(("domain_assets", "EXAMPLE.test")));
        assert_eq!(query("联网搜索 example.test 资产查询"), None);
        assert_eq!(query("1.1.1.1 资产查询"), None);
        assert_eq!(query("查 Redis 生产"), Some(("redis", "生产")));
        assert_eq!(query("帮我读取我的身份验证器 GitHub"), Some(("authenticator", "GitHub")));
        assert_eq!(query("验证码 admin@example.test"), Some(("authenticator", "admin@example.test")));
        assert_eq!(query("admin@example.test 的验证码"), Some(("authenticator", "admin@example.test")));
        assert_eq!(query("admin@example.test"), Some(("authenticator_auto", "admin@example.test")));
        assert_eq!(query("example.test"), Some(("domain_check", "example.test")));
        assert_eq!(query("阿里云域名检测 example.test"), Some(("domain_check", "example.test")));
        assert_eq!(query("查多云账号 生产"), Some(("accounts", "生产")));
        assert_eq!(query("我的阿里云 - 生产 余额还有多少啊"), Some(("balance", "我的阿里云 - 生产")));
        assert_eq!(query("帮我查一下阿里云的余额"), Some(("balance", "阿里云")));
        assert_eq!(query("查余额：生产腾讯云"), Some(("balance", "生产腾讯云")));
        assert_eq!(query("怎么查余额？"), None);
        assert_eq!(
            query("哪些证书 30 天内到期？"),
            Some(("expiry", "哪些证书 30 天内到期"))
        );
        assert_eq!(query("现在几点了？"), Some(("time", "")));
        assert_eq!(query("怎么在备忘录里加一条记录？"), None);
    }

    #[test]
    fn domain_sources_match_label_boundaries_and_skip_deleted_accounts() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            r#"CREATE TABLE cloud_accounts(id INTEGER, account_name TEXT, deleted_at INTEGER);
             CREATE TABLE cloud_assets(account_id INTEGER, resource_type TEXT, asset_key TEXT,
                 payload_json TEXT, fetched_at INTEGER);
             CREATE TABLE panel_connections(id INTEGER, name TEXT, deleted_at INTEGER);
             CREATE TABLE certificate_source_links(id INTEGER, panel_id INTEGER, site_name TEXT,
                 site_domains_json TEXT, last_checked_at INTEGER);
             INSERT INTO cloud_accounts VALUES(1,'当前账号',NULL),(2,'已删除',1);
             INSERT INTO panel_connections VALUES(1,'测试面板',NULL);
             INSERT INTO cloud_assets VALUES
                (1,'domain','example.test','{}',1800000000000),
                (1,'esa','site-1','{"SiteName":"www.example.test","privateKey":"hidden"}',1800000000000),
                (1,'esa','site-2','{"SiteName":"otherexample.test"}',1800000000000),
                (2,'domain','www.example.test','{}',1800000000000);
             INSERT INTO certificate_source_links VALUES
                (1,1,'站点别名','["www.example.test"]',1800000000000);"#,
        ).unwrap();
        let domains = domain_asset_rows(&db, "domain", "example.test").unwrap();
        let sites = domain_asset_rows(&db, "esa", "example.test").unwrap();
        let panels = domain_asset_rows(&db, "baota", "example.test").unwrap();
        assert_eq!(domains.len(), 1);
        assert_eq!(sites.len(), 1);
        assert_eq!(panels.len(), 1);
        assert!(sites[0].contains("www.example.test") && sites[0].contains("同步于"));
        assert!(!sites[0].contains("hidden"));
        assert!(panels[0].contains("测试面板"));
        assert!(related_domain("*.example.test", "www.example.test"));
        assert!(!related_domain("*.example.test", "sub.www.example.test"));
    }

    #[test]
    fn balances_use_exact_accounts_and_treat_zero_as_a_valid_cached_amount() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE cloud_accounts(id INTEGER PRIMARY KEY, account_name TEXT, cloud_type TEXT, enabled INTEGER, sort_order INTEGER, deleted_at INTEGER);
             INSERT INTO cloud_accounts VALUES
                (1,'我的阿里云-生产','aliyun',1,0,NULL),
                (2,'我的阿里云-生产备用','aliyun',1,1,NULL),
                (3,'我的阿里云-删除','aliyun',1,2,123),
                (4,'腾讯云测试','tencent',1,3,NULL);",
        ).unwrap();
        db.execute_batch(crate::core::database::CLOUD_ACCOUNT_BALANCES_SCHEMA).unwrap();
        crate::core::repositories::balances::upsert(&db, 1, "aliyun",
            &serde_json::json!({"balance_status":"ok","available_amount":0.0,"currency":"CNY","balance_message":"内部信息"}),
            1_800_000_000_000).unwrap();
        let result = account_balance(&db, "我的阿里云 — 生产").unwrap();
        assert!(result.contains("0.00 CNY") && result.contains("缓存更新时间"));
        assert!(!result.contains("生产备用") && !result.contains("内部信息"));
        let ambiguous = account_balance(&db, "阿里云").unwrap();
        assert!(ambiguous.contains("找到多个") && !ambiguous.contains("阿里云-删除"));
        assert!(account_balance(&db, "腾讯云测试").unwrap().contains("暂无本地余额缓存"));
    }

    #[test]
    fn notes_searches_safe_body_and_tags_without_returning_deleted_or_secret_matches() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(crate::core::repositories::notes::SCHEMA)
            .unwrap();
        for (title, body, tags, password, deleted) in [
            (
                "交接记录",
                "项目在周五验收\n密码：测试字段",
                "[\"迭代\"]",
                "",
                None,
            ),
            ("含凭据记录", "周一发布", "[]", "测试值", None),
            ("已删除记录", "周五", "[]", "", Some(42_i64)),
        ] {
            db.execute(
                "INSERT INTO memo_notes(title,body,group_name,tags_json,password,created_at,updated_at,deleted_at)
                 VALUES(?1,?2,'工作',?3,?4,0,0,?5)",
                params![title, body, tags, password, deleted],
            ).unwrap();
        }
        let reply = notes(&db, "周五").unwrap();
        assert_eq!(reply.len(), 1);
        assert!(reply[0].contains("项目在周五验收"));
        assert!(!reply[0].contains("测试字段"));
        assert_eq!(notes(&db, "迭代").unwrap().len(), 1);
        assert!(notes(&db, "测试字段").unwrap().is_empty());
        assert!(notes(&db, "周一").unwrap().is_empty());
        assert!(notes(&db, "含凭据").unwrap()[0].contains("正文可在备忘录查看"));
    }

    #[test]
    fn assets_project_only_safe_fields_for_active_accounts() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE cloud_accounts(id INTEGER, account_name TEXT, deleted_at INTEGER);
             CREATE TABLE cloud_assets(account_id INTEGER, resource_type TEXT, asset_key TEXT, region_id TEXT, payload_json TEXT);
             INSERT INTO cloud_accounts VALUES(1,'生产',NULL),(2,'已删除',1);",
        ).unwrap();
        for id in [1, 2] {
            db.execute(
                "INSERT INTO cloud_assets VALUES(?1,'ecs','instance-1','华东',?2)",
                params![
                    id,
                    r#"{"InstanceName":"项目服务器","credential":"测试字段"}"#
                ],
            )
            .unwrap();
        }
        assert_eq!(
            summaries(&db, "ecs", "项目").unwrap(),
            ["项目服务器 · ecs · 生产 · 华东"]
        );
        assert!(summaries(&db, "domain", "项目").unwrap().is_empty());
        assert!(summaries(&db, "assets", "测试字段").unwrap().is_empty());
    }
}
