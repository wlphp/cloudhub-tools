use serde_json::Value;
use std::path::Path;

#[derive(Clone, Copy)]
pub enum ToolRisk {
    ReadOnly,
    Write,
    Execute,
}

pub fn tool_risk(_name: &str) -> ToolRisk {
    ToolRisk::ReadOnly
}

pub fn tool_display_title(name: &str) -> &'static str {
    match name {
        "cloudhub_lookup" => "查询云枢资产",
        _ => "未知工具",
    }
}

pub fn tool_definitions(_local_access: bool, _has_workspace: bool) -> Vec<Value> {
    vec![super::cloudhub::definition()]
}

pub async fn execute(
    app: Option<&tauri::AppHandle>,
    name: &str,
    input: &Value,
    _local_access: bool,
    _workspace_root: Option<&Path>,
) -> Result<Value, String> {
    match name {
        "cloudhub_lookup" => super::cloudhub::lookup(app, input).await,
        _ => Err("模型请求了未授权的工具".into()),
    }
}
