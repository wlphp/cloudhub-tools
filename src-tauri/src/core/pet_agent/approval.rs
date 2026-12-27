//! 工具级挂起审批门（Codex / Pi 风格）：
//! 当智能体处于“请求批准”模式并准备执行写入文件或 Shell 命令时，
//! Rust 执行循环通过 oneshot channel 挂起等待前端用户确认，确认或拒绝后再继续推理。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tokio::sync::oneshot;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub approval_id: String,
    pub tool: String,
    pub title: String,
    pub summary: String,
    pub preview: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalDecision {
    AllowOnce,
    AllowSession,
    Deny { reason: Option<String> },
}

static PENDING: OnceLock<Mutex<HashMap<String, oneshot::Sender<ApprovalDecision>>>> =
    OnceLock::new();

fn table() -> &'static Mutex<HashMap<String, oneshot::Sender<ApprovalDecision>>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 注册一条待审批请求，返回对应的 receiver；若调用方取消，需调用 `cancel` 清理。
pub fn register(approval_id: &str) -> oneshot::Receiver<ApprovalDecision> {
    let (tx, rx) = oneshot::channel();
    if let Ok(mut map) = table().lock() {
        map.insert(approval_id.to_string(), tx);
    }
    rx
}

/// 由前端 Tauri 命令提交用户审批决定。
pub fn resolve(approval_id: &str, decision: ApprovalDecision) -> Result<(), String> {
    let sender = table()
        .lock()
        .map_err(|_| "审批状态锁定失败".to_string())?
        .remove(approval_id);
    match sender {
        Some(tx) => {
            let _ = tx.send(decision);
            Ok(())
        }
        None => Err("该审批请求已失效或已处理".into()),
    }
}

/// 清理未决的审批项（例如任务取消或超时）。
pub fn cancel(approval_id: &str) {
    if let Ok(mut map) = table().lock() {
        map.remove(approval_id);
    }
}

/// 为写文件/编辑文件/Shell 命令生成安全、脱敏的审批预览。
pub fn build_request(name: &str, input: &Value) -> ApprovalRequest {
    let approval_id = uuid::Uuid::new_v4().to_string();
    let title = super::tools::tool_display_title(name).to_string();
    let (summary, raw_preview) = match name {
        "write_file" => {
            let path = input.get("path").and_then(Value::as_str).unwrap_or("(未指定路径)");
            let content = input.get("content").and_then(Value::as_str).unwrap_or("");
            let overwrite = input.get("overwrite").and_then(Value::as_bool).unwrap_or(false);
            let summary = format!(
                "{}：{}（{} 字节）",
                if overwrite { "覆写文件" } else { "创建文件" },
                path,
                content.len()
            );
            (summary, content.chars().take(1_200).collect::<String>())
        }
        "edit_file" => {
            let path = input.get("path").and_then(Value::as_str).unwrap_or("(未指定路径)");
            let old_text = input.get("old_text").and_then(Value::as_str).unwrap_or("");
            let new_text = input.get("new_text").and_then(Value::as_str).unwrap_or("");
            let summary = format!("局部修改：{path}");
            let old_snip: String = old_text.chars().take(500).collect();
            let new_snip: String = new_text.chars().take(500).collect();
            let diff = format!("--- 替换前 ---\n{old_snip}\n+++ 替换后 +++\n{new_snip}");
            (summary, diff)
        }
        "run_shell" => {
            let command = input.get("command").and_then(Value::as_str).unwrap_or("");
            let cwd = input.get("cwd").and_then(Value::as_str).unwrap_or("当前工作区");
            let shell = input.get("shell").and_then(Value::as_str).unwrap_or("powershell");
            let summary = format!("在 {cwd} 执行 {shell} 命令");
            (summary, command.chars().take(1_200).collect::<String>())
        }
        "cloudhub_open_security_group_port" => {
            let server = input
                .get("server_name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| input.get("instance_id").and_then(Value::as_str))
                .unwrap_or("(未指定服务器)");
            let region = input.get("region_id").and_then(Value::as_str).unwrap_or("-");
            let sg = input
                .get("security_group_id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("实例防火墙 / 默认安全组");
            let proto = input.get("ip_protocol").and_then(Value::as_str).unwrap_or("TCP").to_ascii_uppercase();
            let port = input.get("port_range").and_then(Value::as_str).unwrap_or("-");
            let source = input.get("source_cidr_ip").and_then(Value::as_str).unwrap_or("-");
            let desc = input
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("小小驼快捷放行");
            let summary = format!("{server} · {proto} {port} ← {source}");
            let preview = format!(
                "目标服务器：{server}\n地域：{region}\n安全组/防火墙：{sg}\n方向与策略：入方向 · 允许（ACCEPT）\n协议与端口：{proto} {port}\n来源 IP / CIDR：{source}\n备注：{desc}"
            );
            (summary, preview)
        }
        _ => (
            format!("执行工具：{name}"),
            input.to_string().chars().take(800).collect::<String>(),
        ),
    };
    let preview = match crate::core::ai::preview(&raw_preview) {
        Ok(p) => p.text,
        Err(_) => "[预览内容已脱敏]".into(),
    };
    ApprovalRequest {
        approval_id,
        tool: name.to_string(),
        title,
        summary,
        preview,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn builds_edit_preview_and_resolves_channel() {
        let req = build_request(
            "edit_file",
            &json!({"path": "src/main.rs", "old_text": "foo", "new_text": "bar"}),
        );
        assert_eq!(req.tool, "edit_file");
        assert!(req.preview.contains("foo"));
        assert!(req.preview.contains("bar"));

        let mut rx = register(&req.approval_id);
        resolve(&req.approval_id, ApprovalDecision::AllowOnce).unwrap();
        assert!(matches!(rx.try_recv(), Ok(ApprovalDecision::AllowOnce)));
    }
}
