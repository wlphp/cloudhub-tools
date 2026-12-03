use serde::Deserialize;
use serde_json::{json, Value};

#[cfg(desktop)]
use crate::commands::desktop_pet::lookup::agent_lookup;
#[cfg(mobile)]
use crate::commands::monitoring::lookup::agent_lookup;

pub fn definition() -> Value {
    json!({
        "name": "cloudhub_lookup",
        "description": "Query read-only local CloudHub Tools inventory (cloud accounts, balances, ECS/SWAS servers, domains, certificates/expiry, OSS, RDS, Redis, ESA, managed SSH hosts, Baota panels, or notes). Never exposes credentials or secrets.",
        "input_schema": {
            "type": "object",
            "properties": {
                "scope": {
                    "type": "string",
                    "enum": ["assets", "accounts", "balance", "ecs", "swas", "domain", "domain_assets", "certificates", "expiry", "oss", "rds", "redis", "esa", "hosts", "panels", "notes"],
                    "description": "Resource category to query"
                },
                "keyword": {
                    "type": "string",
                    "description": "Optional filter keyword (domain name, server name, account name, etc.)"
                }
            },
            "required": ["scope"],
            "additionalProperties": false
        }
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LookupInput<'a> {
    scope: &'a str,
    #[serde(default)]
    keyword: &'a str,
}

pub async fn lookup(app: Option<&tauri::AppHandle>, input: &Value) -> Result<Value, String> {
    let app = app.ok_or("当前环境无法查询云枢本地资产")?;
    let input = LookupInput::deserialize(input).map_err(|_| "云枢查询参数无效")?;
    let content = agent_lookup(app.clone(), input.scope, input.keyword).await?;
    #[cfg(mobile)]
    if crate::core::ai::preview(&content)?.removed_lines > 0 {
        return Err("查询结果含有疑似凭据，已停止外发".into());
    }
    Ok(json!({
        "scope": input.scope.trim().to_ascii_lowercase(),
        "content": content,
        "note": "结果来自本机云枢只读缓存，已脱敏。"
    }))
}
