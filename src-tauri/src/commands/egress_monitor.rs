use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::{
    commands::ip_location::{probe_egress_ips_for_scope, EgressProbeItem, EgressProbeReport},
    core::{error::PlatformResult, storage::open_db},
};

const CONFIG_PREF_KEY: &str = "ip.egress_monitor.config";
const MAX_LOGS_RETAINED: usize = 2000;
const DEFAULT_SNAPSHOT_LIMIT: usize = 300;
const MIN_INTERVAL_SECS: u64 = 10;
const MAX_INTERVAL_SECS: u64 = 86_400;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EgressMonitorConfig {
    pub enabled: bool,
    pub interval_secs: u64,
    pub scope: String,
    pub record_mode: String,
}

impl Default for EgressMonitorConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_secs: 60,
            scope: "both".to_string(),
            record_mode: "all".to_string(),
        }
    }
}

impl EgressMonitorConfig {
    pub fn normalized(mut self) -> Self {
        self.interval_secs = self.interval_secs.clamp(MIN_INTERVAL_SECS, MAX_INTERVAL_SECS);
        self.scope = match self.scope.trim() {
            "domestic" => "domestic".to_string(),
            "overseas" => "overseas".to_string(),
            _ => "both".to_string(),
        };
        self.record_mode = match self.record_mode.trim() {
            "changes" => "changes".to_string(),
            _ => "all".to_string(),
        };
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EgressMonitorLog {
    pub id: i64,
    pub checked_at: i64,
    pub domestic_ip: Option<String>,
    pub domestic_location: Option<String>,
    pub domestic_isp: Option<String>,
    pub overseas_ip: Option<String>,
    pub overseas_location: Option<String>,
    pub overseas_isp: Option<String>,
    pub local_ip: Option<String>,
    pub ok_count: i64,
    pub total_count: i64,
    pub avg_latency_ms: Option<i64>,
    pub changed: bool,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EgressMonitorSnapshot {
    pub config: EgressMonitorConfig,
    pub running: bool,
    pub probing: bool,
    pub last_checked_at: Option<i64>,
    pub next_check_at: Option<i64>,
    pub last_error: Option<String>,
    pub logs: Vec<EgressMonitorLog>,
    pub total_logs: i64,
}

#[derive(Default)]
struct MonitorRuntime {
    config: Option<EgressMonitorConfig>,
    generation: u64,
    running: bool,
    probing: bool,
    last_checked_at: Option<i64>,
    next_check_at: Option<i64>,
    last_error: Option<String>,
}

#[derive(Default)]
pub struct EgressMonitorStore {
    runtime: Arc<Mutex<MonitorRuntime>>,
    probe_lock: Arc<tokio::sync::Mutex<()>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RegionConsensus {
    ip: Option<String>,
    location: Option<String>,
    isp: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProbeSummary {
    checked_at: i64,
    domestic: RegionConsensus,
    overseas: RegionConsensus,
    local_ip: Option<String>,
    ok_count: i64,
    total_count: i64,
    avg_latency_ms: Option<i64>,
    status: String,
    error: Option<String>,
}

fn clean_opt(value: Option<&String>) -> Option<String> {
    value
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn summarize_region(items: &[&EgressProbeItem]) -> RegionConsensus {
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut first_order: Vec<String> = Vec::new();
    for item in items {
        if item.ok {
            if let Some(ip) = clean_opt(item.ip.as_ref()) {
                if !counts.contains_key(&ip) {
                    first_order.push(ip.clone());
                }
                *counts.entry(ip).or_insert(0) += 1;
            }
        }
    }

    let dominant_ip = first_order
        .into_iter()
        .max_by_key(|ip| counts.get(ip).copied().unwrap_or(0));

    let Some(ip) = dominant_ip else {
        return RegionConsensus {
            ip: None,
            location: None,
            isp: None,
        };
    };

    let matching = items
        .iter()
        .copied()
        .filter(|item| item.ok && item.ip.as_deref().map(str::trim) == Some(ip.as_str()))
        .collect::<Vec<_>>();

    let location = matching.iter().find_map(|item| clean_opt(item.location.as_ref()));
    let isp = matching.iter().find_map(|item| clean_opt(item.isp.as_ref()));

    RegionConsensus {
        ip: Some(ip),
        location,
        isp,
    }
}

fn summarize_probe_report(report: &EgressProbeReport) -> ProbeSummary {
    let domestic_items = report
        .results
        .iter()
        .filter(|item| item.region == "domestic")
        .collect::<Vec<_>>();
    let overseas_items = report
        .results
        .iter()
        .filter(|item| item.region == "overseas")
        .collect::<Vec<_>>();

    let domestic = summarize_region(&domestic_items);
    let overseas = summarize_region(&overseas_items);

    let total_count = report.results.len() as i64;
    let ok_items = report.results.iter().filter(|item| item.ok).collect::<Vec<_>>();
    let ok_count = ok_items.len() as i64;

    let avg_latency_ms = if !ok_items.is_empty() {
        let sum: u64 = ok_items.iter().map(|item| item.latency_ms).sum();
        Some((sum / ok_items.len() as u64) as i64)
    } else if !report.results.is_empty() {
        let sum: u64 = report.results.iter().map(|item| item.latency_ms).sum();
        Some((sum / report.results.len() as u64) as i64)
    } else {
        None
    };

    let status = if ok_count == 0 {
        "error".to_string()
    } else if ok_count == total_count {
        "ok".to_string()
    } else {
        "partial".to_string()
    };

    let error = if status == "error" {
        let samples = report
            .results
            .iter()
            .filter_map(|item| {
                item.error
                    .as_deref()
                    .map(|err| format!("{}: {}", item.name, err))
            })
            .take(2)
            .collect::<Vec<_>>();
        if samples.is_empty() {
            Some("全部出口节点探测失败".to_string())
        } else {
            Some(samples.join("；"))
        }
    } else {
        None
    };

    ProbeSummary {
        checked_at: report.checked_at,
        domestic,
        overseas,
        local_ip: report.local_ip.clone(),
        ok_count,
        total_count,
        avg_latency_ms,
        status,
        error,
    }
}

fn detect_ip_change(
    previous: Option<&EgressMonitorLog>,
    domestic_ip: Option<&str>,
    overseas_ip: Option<&str>,
    scope: &str,
) -> bool {
    let Some(prev) = previous else {
        return false;
    };
    let check_domestic = scope != "overseas";
    let check_overseas = scope != "domestic";

    let domestic_changed = check_domestic
        && domestic_ip.is_some()
        && prev.domestic_ip.as_deref() != domestic_ip;
    let overseas_changed = check_overseas
        && overseas_ip.is_some()
        && prev.overseas_ip.as_deref() != overseas_ip;

    domestic_changed || overseas_changed
}

fn load_config_db(conn: &Connection) -> Result<EgressMonitorConfig, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM client_preferences WHERE key=?1",
            [CONFIG_PREF_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "读取出口监测策略失败")?;
    let Some(raw) = raw else {
        return Ok(EgressMonitorConfig::default());
    };
    let parsed: EgressMonitorConfig =
        serde_json::from_str(&raw).unwrap_or_else(|_| EgressMonitorConfig::default());
    Ok(parsed.normalized())
}

fn save_config_db(conn: &Connection, config: &EgressMonitorConfig) -> Result<(), String> {
    let payload = serde_json::to_string(config).map_err(|_| "序列化出口监测策略失败")?;
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO client_preferences(key, value, updated_at) VALUES(?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
        params![CONFIG_PREF_KEY, payload, now],
    )
    .map_err(|_| "保存出口监测策略失败")?;
    Ok(())
}

fn latest_log_db(conn: &Connection) -> Result<Option<EgressMonitorLog>, String> {
    conn.query_row(
        "SELECT id, checked_at, domestic_ip, domestic_location, domestic_isp,
                overseas_ip, overseas_location, overseas_isp, local_ip,
                ok_count, total_count, avg_latency_ms, changed, status, error
         FROM egress_monitor_logs
         ORDER BY checked_at DESC, id DESC
         LIMIT 1",
        [],
        map_log_row,
    )
    .optional()
    .map_err(|_| "读取最近出口监测记录失败".to_string())
}

fn map_log_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<EgressMonitorLog> {
    Ok(EgressMonitorLog {
        id: row.get(0)?,
        checked_at: row.get(1)?,
        domestic_ip: row.get(2)?,
        domestic_location: row.get(3)?,
        domestic_isp: row.get(4)?,
        overseas_ip: row.get(5)?,
        overseas_location: row.get(6)?,
        overseas_isp: row.get(7)?,
        local_ip: row.get(8)?,
        ok_count: row.get(9)?,
        total_count: row.get(10)?,
        avg_latency_ms: row.get(11)?,
        changed: row.get::<_, i64>(12)? != 0,
        status: row.get(13)?,
        error: row.get(14)?,
    })
}

fn list_logs_db(conn: &Connection, limit: usize) -> Result<(Vec<EgressMonitorLog>, i64), String> {
    let clamped = limit.clamp(10, 1000) as i64;
    let total_logs: i64 = conn
        .query_row("SELECT COUNT(*) FROM egress_monitor_logs", [], |row| row.get(0))
        .map_err(|_| "统计出口监测日志失败")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, checked_at, domestic_ip, domestic_location, domestic_isp,
                    overseas_ip, overseas_location, overseas_isp, local_ip,
                    ok_count, total_count, avg_latency_ms, changed, status, error
             FROM egress_monitor_logs
             ORDER BY checked_at DESC, id DESC
             LIMIT ?1",
        )
        .map_err(|_| "查询出口监测日志失败")?;
    let rows = stmt
        .query_map([clamped], map_log_row)
        .map_err(|_| "读取出口监测日志失败")?;
    let logs = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "解析出口监测日志失败")?;
    Ok((logs, total_logs))
}

fn record_probe_summary_db(
    conn: &Connection,
    summary: &ProbeSummary,
    scope: &str,
    record_mode: &str,
    force_insert: bool,
) -> Result<bool, String> {
    let previous = latest_log_db(conn)?;
    let changed = detect_ip_change(
        previous.as_ref(),
        summary.domestic.ip.as_deref(),
        summary.overseas.ip.as_deref(),
        scope,
    );

    let should_insert = if force_insert || record_mode != "changes" {
        true
    } else {
        // 仅记录 IP 变化模式：首次成功获得 IP 时保留一条基线日志，之后仅在变化时落盘。
        let has_any_ip = summary.domestic.ip.is_some() || summary.overseas.ip.is_some();
        (previous.is_none() && has_any_ip) || changed
    };

    if !should_insert {
        return Ok(false);
    }

    conn.execute(
        "INSERT INTO egress_monitor_logs(
            checked_at, domestic_ip, domestic_location, domestic_isp,
            overseas_ip, overseas_location, overseas_isp, local_ip,
            ok_count, total_count, avg_latency_ms, changed, status, error
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            summary.checked_at,
            summary.domestic.ip,
            summary.domestic.location,
            summary.domestic.isp,
            summary.overseas.ip,
            summary.overseas.location,
            summary.overseas.isp,
            summary.local_ip,
            summary.ok_count,
            summary.total_count,
            summary.avg_latency_ms,
            if changed { 1 } else { 0 },
            summary.status,
            summary.error,
        ],
    )
    .map_err(|_| "保存出口监测日志失败")?;

    conn.execute(
        "DELETE FROM egress_monitor_logs
         WHERE id NOT IN (
             SELECT id FROM egress_monitor_logs
             ORDER BY checked_at DESC, id DESC
             LIMIT ?1
         )",
        [MAX_LOGS_RETAINED as i64],
    )
    .map_err(|_| "清理过期出口监测日志失败")?;

    Ok(true)
}

fn clear_logs_db(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM egress_monitor_logs", [])
        .map_err(|_| "清空出口监测日志失败")?;
    Ok(())
}

impl EgressMonitorStore {
    fn ensure_config(&self) -> Result<EgressMonitorConfig, String> {
        {
            let guard = self.runtime.lock().map_err(|_| "监测状态锁异常")?;
            if let Some(cfg) = &guard.config {
                return Ok(cfg.clone());
            }
        }
        let conn = open_db()?;
        let loaded = load_config_db(&conn)?;
        let mut guard = self.runtime.lock().map_err(|_| "监测状态锁异常")?;
        if guard.config.is_none() {
            guard.config = Some(loaded.clone());
        }
        Ok(guard.config.clone().unwrap_or(loaded))
    }

    fn build_snapshot(&self, limit: usize) -> Result<EgressMonitorSnapshot, String> {
        let config = self.ensure_config()?;
        let conn = open_db()?;
        let (logs, total_logs) = list_logs_db(&conn, limit)?;
        let guard = self.runtime.lock().map_err(|_| "监测状态锁异常")?;
        let last_checked_at = guard
            .last_checked_at
            .or_else(|| logs.first().map(|item| item.checked_at));
        Ok(EgressMonitorSnapshot {
            config: guard.config.clone().unwrap_or(config),
            running: guard.running,
            probing: guard.probing,
            last_checked_at,
            next_check_at: guard.next_check_at,
            last_error: guard.last_error.clone(),
            logs,
            total_logs,
        })
    }

    async fn execute_probe(
        &self,
        scope: &str,
        record_mode: &str,
        force_insert: bool,
    ) -> Result<(), String> {
        let _probe_guard = self.probe_lock.lock().await;
        if let Ok(mut guard) = self.runtime.lock() {
            guard.probing = true;
        }
        let report_result = probe_egress_ips_for_scope(scope).await;
        let finish_result = match report_result {
            Ok(report) => {
                let summary = summarize_probe_report(&report);
                let db_res = open_db().and_then(|conn| {
                    record_probe_summary_db(&conn, &summary, scope, record_mode, force_insert)
                });
                if let Ok(mut guard) = self.runtime.lock() {
                    guard.probing = false;
                    guard.last_checked_at = Some(summary.checked_at);
                    guard.last_error = match &db_res {
                        Ok(_) => summary.error.clone(),
                        Err(err) => Some(err.clone()),
                    };
                }
                db_res.map(|_| ())
            }
            Err(err) => {
                if let Ok(mut guard) = self.runtime.lock() {
                    guard.probing = false;
                    guard.last_error = Some(err.clone());
                }
                Err(err)
            }
        };
        finish_result
    }

    fn restart_loop(&self, config: EgressMonitorConfig, run_immediately: bool) -> Result<(), String> {
        let (generation, should_spawn) = {
            let mut guard = self.runtime.lock().map_err(|_| "监测状态锁异常")?;
            guard.generation = guard.generation.wrapping_add(1);
            guard.config = Some(config.clone());
            guard.running = config.enabled;
            if !config.enabled {
                guard.next_check_at = None;
                (guard.generation, false)
            } else {
                let next_at = if run_immediately {
                    Utc::now().timestamp_millis()
                } else {
                    Utc::now().timestamp_millis() + (config.interval_secs as i64) * 1000
                };
                guard.next_check_at = Some(next_at);
                (guard.generation, true)
            }
        };

        if !should_spawn {
            return Ok(());
        }

        let runtime = Arc::clone(&self.runtime);
        let probe_lock = Arc::clone(&self.probe_lock);
        tauri::async_runtime::spawn(async move {
            let mut immediate = run_immediately;
            loop {
                let active_config = {
                    let Ok(guard) = runtime.lock() else {
                        break;
                    };
                    if guard.generation != generation || !guard.running {
                        break;
                    }
                    guard.config.clone().unwrap_or_default()
                };

                if !immediate {
                    let wait_ms = (active_config.interval_secs.clamp(MIN_INTERVAL_SECS, MAX_INTERVAL_SECS)) * 1000;
                    if let Ok(mut guard) = runtime.lock() {
                        if guard.generation != generation || !guard.running {
                            break;
                        }
                        guard.next_check_at = Some(Utc::now().timestamp_millis() + wait_ms as i64);
                    }
                    tokio::time::sleep(Duration::from_millis(wait_ms)).await;
                }
                immediate = false;

                let run_cfg = {
                    let Ok(guard) = runtime.lock() else {
                        break;
                    };
                    if guard.generation != generation || !guard.running {
                        break;
                    }
                    guard.config.clone().unwrap_or_default()
                };

                let _probe_guard = probe_lock.lock().await;
                if let Ok(mut guard) = runtime.lock() {
                    if guard.generation != generation || !guard.running {
                        break;
                    }
                    guard.probing = true;
                }

                let result = probe_egress_ips_for_scope(&run_cfg.scope).await;
                let now_ms = Utc::now().timestamp_millis();
                match result {
                    Ok(report) => {
                        let summary = summarize_probe_report(&report);
                        let db_res = open_db().and_then(|conn| {
                            record_probe_summary_db(
                                &conn,
                                &summary,
                                &run_cfg.scope,
                                &run_cfg.record_mode,
                                false,
                            )
                        });
                        if let Ok(mut guard) = runtime.lock() {
                            guard.probing = false;
                            guard.last_checked_at = Some(summary.checked_at);
                            guard.last_error = match &db_res {
                                Ok(_) => summary.error.clone(),
                                Err(err) => Some(err.clone()),
                            };
                            if guard.generation == generation && guard.running {
                                guard.next_check_at = Some(
                                    now_ms + (run_cfg.interval_secs as i64) * 1000,
                                );
                            }
                        }
                    }
                    Err(err) => {
                        if let Ok(mut guard) = runtime.lock() {
                            guard.probing = false;
                            guard.last_error = Some(err);
                            if guard.generation == generation && guard.running {
                                guard.next_check_at = Some(
                                    now_ms + (run_cfg.interval_secs as i64) * 1000,
                                );
                            }
                        }
                    }
                }
            }
        });

        Ok(())
    }
}

/// 应用启动时如果上次关闭前开启了出口监测，则自动在后台恢复定时任务。
pub(crate) fn initialize_egress_monitor(app: &tauri::AppHandle) {
    let store = app.state::<EgressMonitorStore>();
    if let Ok(config) = store.ensure_config() {
        if config.enabled {
            let _ = store.restart_loop(config, false);
        }
    }
}

#[tauri::command]
pub(crate) fn egress_monitor_snapshot(
    state: tauri::State<'_, EgressMonitorStore>,
    limit: Option<usize>,
) -> PlatformResult<EgressMonitorSnapshot> {
    let limit = limit.unwrap_or(DEFAULT_SNAPSHOT_LIMIT);
    let config = state.ensure_config()?;
    let should_resume = {
        let guard = state.runtime.lock().map_err(|_| "监测状态锁异常")?;
        config.enabled && !guard.running
    };
    if should_resume {
        state.restart_loop(config, false)?;
    }
    Ok(state.build_snapshot(limit)?)
}

#[tauri::command]
pub(crate) fn egress_monitor_update(
    state: tauri::State<'_, EgressMonitorStore>,
    enabled: bool,
    interval_secs: u64,
    scope: String,
    record_mode: String,
) -> PlatformResult<EgressMonitorSnapshot> {
    let prev = state.ensure_config()?;
    let next = EgressMonitorConfig {
        enabled,
        interval_secs,
        scope,
        record_mode,
    }
    .normalized();

    let conn = open_db()?;
    save_config_db(&conn, &next)?;
    let run_immediately = next.enabled && (!prev.enabled || prev.scope != next.scope);
    state.restart_loop(next, run_immediately)?;
    Ok(state.build_snapshot(DEFAULT_SNAPSHOT_LIMIT)?)
}

#[tauri::command]
pub(crate) async fn egress_monitor_probe_now(
    state: tauri::State<'_, EgressMonitorStore>,
    scope: Option<String>,
) -> PlatformResult<EgressMonitorSnapshot> {
    let cfg = state.ensure_config()?;
    let target_scope = scope
        .map(|s| match s.trim() {
            "domestic" => "domestic".to_string(),
            "overseas" => "overseas".to_string(),
            _ => "both".to_string(),
        })
        .unwrap_or_else(|| cfg.scope.clone());
    state
        .execute_probe(&target_scope, &cfg.record_mode, true)
        .await?;
    Ok(state.build_snapshot(DEFAULT_SNAPSHOT_LIMIT)?)
}

#[tauri::command]
pub(crate) fn egress_monitor_clear(
    state: tauri::State<'_, EgressMonitorStore>,
) -> PlatformResult<EgressMonitorSnapshot> {
    let conn = open_db()?;
    clear_logs_db(&conn)?;
    if let Ok(mut guard) = state.runtime.lock() {
        guard.last_error = None;
    }
    Ok(state.build_snapshot(DEFAULT_SNAPSHOT_LIMIT)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::database::EGRESS_MONITOR_SCHEMA;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS client_preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);",
        )
        .expect("create prefs");
        conn.execute_batch(EGRESS_MONITOR_SCHEMA)
            .expect("create egress_monitor_logs");
        conn
    }

    fn sample_item(
        node_id: &'static str,
        name: &'static str,
        region: &'static str,
        ip: Option<&str>,
        location: Option<&str>,
        isp: Option<&str>,
        latency_ms: u64,
    ) -> EgressProbeItem {
        EgressProbeItem {
            node_id,
            name,
            region,
            ok: ip.is_some(),
            ip: ip.map(ToOwned::to_owned),
            location: location.map(ToOwned::to_owned),
            isp: isp.map(ToOwned::to_owned),
            extra: None,
            latency_ms,
            error: ip.is_none().then(|| "超时".to_string()),
        }
    }

    #[test]
    fn summarizes_dominant_ip_per_region_and_latency() {
        let report = EgressProbeReport {
            checked_at: 1_700_000_000_000,
            local_ip: Some("192.168.1.20".to_string()),
            results: vec![
                sample_item("baota", "宝塔 IP 库", "domestic", Some("1.2.3.4"), Some("中国 · 广东 · 深圳"), Some("电信"), 80),
                sample_item("cip-cc", "CIP.cc", "domestic", Some("1.2.3.4"), None, Some("中国电信"), 120),
                sample_item("bilibili", "B站", "domestic", Some("5.6.7.8"), Some("中国 · 北京"), None, 100),
                sample_item("ippure", "IPPure", "overseas", Some("9.9.9.9"), Some("US · CA · San Jose"), Some("AS13335 Cloudflare"), 220),
                sample_item("ipify", "ipify", "overseas", None, None, None, 6000),
            ],
        };

        let summary = summarize_probe_report(&report);
        assert_eq!(summary.domestic.ip.as_deref(), Some("1.2.3.4"));
        assert_eq!(summary.domestic.location.as_deref(), Some("中国 · 广东 · 深圳"));
        assert_eq!(summary.domestic.isp.as_deref(), Some("电信"));
        assert_eq!(summary.overseas.ip.as_deref(), Some("9.9.9.9"));
        assert_eq!(summary.ok_count, 4);
        assert_eq!(summary.total_count, 5);
        assert_eq!(summary.avg_latency_ms, Some(130));
        assert_eq!(summary.status, "partial");
    }

    #[test]
    fn records_only_changes_when_record_mode_is_changes() {
        let conn = memory_db();
        let make_summary = |ts: i64, dom: &str, ov: &str| ProbeSummary {
            checked_at: ts,
            domestic: RegionConsensus {
                ip: Some(dom.to_string()),
                location: Some("中国 · 上海".to_string()),
                isp: Some("电信".to_string()),
            },
            overseas: RegionConsensus {
                ip: Some(ov.to_string()),
                location: Some("SG".to_string()),
                isp: Some("Edge".to_string()),
            },
            local_ip: None,
            ok_count: 10,
            total_count: 13,
            avg_latency_ms: Some(110),
            status: "partial".to_string(),
            error: None,
        };

        assert!(record_probe_summary_db(&conn, &make_summary(1000, "1.1.1.1", "8.8.8.8"), "both", "changes", false).unwrap());
        assert!(!record_probe_summary_db(&conn, &make_summary(2000, "1.1.1.1", "8.8.8.8"), "both", "changes", false).unwrap());
        assert!(record_probe_summary_db(&conn, &make_summary(3000, "1.1.1.1", "8.8.4.4"), "both", "changes", false).unwrap());

        let (logs, total) = list_logs_db(&conn, 50).unwrap();
        assert_eq!(total, 2);
        assert!(logs[0].changed);
        assert_eq!(logs[0].overseas_ip.as_deref(), Some("8.8.4.4"));
        assert!(!logs[1].changed);
    }

    #[test]
    fn config_round_trip_and_normalization() {
        let conn = memory_db();
        let cfg = EgressMonitorConfig {
            enabled: true,
            interval_secs: 3,
            scope: "invalid".to_string(),
            record_mode: "changes".to_string(),
        }
        .normalized();
        assert_eq!(cfg.interval_secs, MIN_INTERVAL_SECS);
        assert_eq!(cfg.scope, "both");
        assert_eq!(cfg.record_mode, "changes");

        save_config_db(&conn, &cfg).unwrap();
        let loaded = load_config_db(&conn).unwrap();
        assert_eq!(loaded, cfg);
    }
}
