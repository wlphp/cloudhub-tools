use serde_json::Value;
use std::path::Path;

#[derive(Clone, Copy)]
pub enum ToolRisk {
    ReadOnly,
    Write,
    Execute,
}

pub fn tool_risk(name: &str) -> ToolRisk {
    match name {
        "cloudhub_open_security_group_port" => ToolRisk::Write,
        _ => ToolRisk::ReadOnly,
    }
}

pub fn tool_display_title(name: &str) -> &'static str {
    match name {
        "cloudhub_lookup" => "查询云枢资产",
        "cloudhub_current_public_ip" => "查询当前公网 IP",
        "cloudhub_list_server_security_groups" => "查询服务器安全组",
        "cloudhub_open_security_group_port" => "开放安全组端口",
        "dev_toolbox_domain_check" => "域名与备案检测",
        "dev_toolbox_port_scan" => "端口扫描",
        "dev_toolbox_tls_cert" => "TLS 证书检测",
        "dev_toolbox_hash_digest" => "计算摘要哈希",
        _ => "未知工具",
    }
}

pub fn tool_definitions(_local_access: bool, _has_workspace: bool) -> Vec<Value> {
    let mut tools = vec![super::cloudhub::definition()];
    tools.extend(super::security_group::definitions());
    tools.extend(super::dev_toolbox::definitions());
    tools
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
        "cloudhub_current_public_ip" => super::security_group::current_public_ip().await,
        "cloudhub_list_server_security_groups" => {
            super::security_group::list_server_security_groups(app, input).await
        }
        "cloudhub_open_security_group_port" => {
            super::security_group::open_security_group_port(app, input).await
        }
        "dev_toolbox_domain_check" => super::dev_toolbox::domain_check(input).await,
        "dev_toolbox_port_scan" => super::dev_toolbox::port_scan(input).await,
        "dev_toolbox_tls_cert" => super::dev_toolbox::tls_cert(input).await,
        "dev_toolbox_hash_digest" => super::dev_toolbox::hash_digest(input),
        _ => Err("模型请求了未授权的工具".into()),
    }
}
