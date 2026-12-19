use crate::{
    decrypt_secret, encrypt_secret, open_db, serialize_oci_private_key, AccountInput, CloudAccount,
    ExportAccount, ImportAccount,
};
use crate::core::repositories::accounts as account_repository;
use crate::core::error::PlatformResult;
use chrono::Utc;
use serde_json::Value;
use std::path::PathBuf;

fn validate_secret_reuse(existing: Option<(&str, &str)>, cloud_type: &str, access_key_id: &str, has_new_secret: bool) -> Result<(), String> {
    if has_new_secret || existing.is_none() { return Ok(()); }
    let (old_cloud_type, old_access_key_id) = existing.expect("checked above");
    if old_cloud_type != cloud_type || old_access_key_id != access_key_id.trim() {
        return Err("更改云厂商或 AccessKey ID 时必须填写新的 Secret".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn export_accounts(account_ids: Option<Vec<i64>>) -> PlatformResult<Vec<ExportAccount>> {
    let conn = open_db()?;
    let selected_ids = account_ids.filter(|ids| !ids.is_empty());
    let rows = account_repository::export_records(&conn, selected_ids.as_deref())?;
    let mut result = Vec::new();
    for row in rows {
        result.push(ExportAccount { account_name: row.account_name, cloud_type: row.cloud_type, group_name: row.group_name, access_key_id: row.access_key_id, access_key_secret: decrypt_secret(&row.secret_ciphertext)?, credential_meta: row.credential_meta, region_id: row.region_id, sort_order: row.sort_order, enabled: row.enabled, remark: row.remark, proxy_id: row.proxy_id });
    }
    Ok(result)
}

#[tauri::command]
pub(crate) fn export_accounts_file(account_ids: Option<Vec<i64>>) -> PlatformResult<String> {
    let accounts = export_accounts(account_ids)?;
    let filename = format!("cloudhub-tools-accounts-{}.json", Utc::now().format("%Y%m%d-%H%M%S"));
    let base = dirs::home_dir().unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    // Keep exported credentials easy to find: write to the current user's Desktop.
    // Fall back to the home directory when the Desktop folder is unavailable.
    let desktop = base.join("Desktop");
    let dir = if desktop.exists() { desktop } else { base };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(filename);
    let payload = serde_json::json!({
        "format": "cloudhub-tools-account-export",
        "version": 2,
        "encryption": "plaintext",
        "secret_exported": true,
        "exported_at": Utc::now().to_rfc3339(),
        "accounts": accounts,
    });
    std::fs::write(&path, serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) fn import_accounts(accounts: Vec<ImportAccount>) -> PlatformResult<usize> {
    if accounts.is_empty() { return Err("导入文件中没有云账号".into()); }
    let mut imported = 0usize;
    for (index, account) in accounts.into_iter().enumerate() {
        if account.account_name.trim().is_empty() || account.access_key_id.trim().is_empty() || account.access_key_secret.trim().is_empty() {
            return Err(format!("第 {} 条账号缺少账号名称、AccessKey ID 或 AccessKey Secret", index + 1).into());
        }
        let conn = open_db()?;
        let existing_id = account_repository::id_by_access_key(&conn, &account.access_key_id)?;
        save_account(AccountInput {
            id: existing_id,
            account_name: account.account_name,
            cloud_type: account.cloud_type.unwrap_or_else(|| "aliyun".into()),
            group_name: account.group_name,
            access_key_id: account.access_key_id,
            access_key_secret: Some(account.access_key_secret),
            credential_meta: account.credential_meta,
            region_id: account.region_id,
            sort_order: account.sort_order,
            enabled: account.enabled.unwrap_or(true),
            remark: account.remark,
            proxy_id: account.proxy_id,
        })?;
        imported += 1;
    }
    Ok(imported)
}

#[tauri::command]
pub(crate) fn list_accounts(keyword: Option<String>) -> PlatformResult<Vec<CloudAccount>> {
    let conn = open_db()?;
    let value = keyword.unwrap_or_default().trim().to_string();
    account_repository::list(&conn, &value).map_err(Into::into)
}

#[tauri::command]
pub(crate) fn save_account(mut input: AccountInput) -> PlatformResult<CloudAccount> {
    if input.account_name.trim().is_empty() || input.access_key_id.trim().is_empty() { return Err("账号名称和 AccessKey ID 不能为空".into()); }
    input.proxy_id = input.proxy_id.take().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let conn = open_db()?; let now = Utc::now().timestamp_millis();
    if input.cloud_type == "cloudflare" && (input.access_key_id.trim().len() != 32 || !input.access_key_id.trim().bytes().all(|c| c.is_ascii_hexdigit())) { return Err("Cloudflare Account ID 必须为 32 位十六进制字符".into()); }
    if input.cloud_type == "oracle" {
        if let Some(private_key) = input.access_key_secret.as_mut() { *private_key = serialize_oci_private_key(private_key); }
        let meta: Value = serde_json::from_str(input.credential_meta.as_deref().unwrap_or("{}")).map_err(|_| "OCI 凭证信息格式无效".to_string())?;
        if meta.get("tenancy_ocid").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) || meta.get("key_fingerprint").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) { return Err("OCI 账号需要填写 Tenancy OCID 和 Key Fingerprint".into()); }
    }
    if input.cloud_type == "azure" {
        let meta: Value = serde_json::from_str(input.credential_meta.as_deref().unwrap_or("{}")).map_err(|_| "Azure 凭证信息格式无效".to_string())?;
        if meta.get("tenant_id").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) || meta.get("subscription_id").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) { return Err("Azure 账号需要填写 Tenant ID 和 Subscription ID".into()); }
    }
    if input.cloud_type == "gcp" {
        let meta: Value = serde_json::from_str(input.credential_meta.as_deref().unwrap_or("{}")).map_err(|_| "GCP 凭证信息格式无效".to_string())?;
        if meta.get("project_id").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) { return Err("GCP 账号需要填写 Project ID".into()); }
    }
    let existing = input.id.map(|id| {
        Ok::<_, String>((account_repository::cloud_type(&conn, id)?, account_repository::credential_record(&conn, id)?.0))
    }).transpose()?;
    let has_new_secret = input.access_key_secret.as_ref().is_some_and(|value| !value.trim().is_empty());
    validate_secret_reuse(existing.as_ref().map(|(cloud_type, access_key_id)| (cloud_type.as_str(), access_key_id.as_str())), &input.cloud_type, &input.access_key_id, has_new_secret)?;
    let old_secret = input.id.map(|id| account_repository::secret_ciphertext(&conn, id)).transpose()?.flatten();
    let secret = match input.access_key_secret.as_ref().filter(|v| !v.trim().is_empty()) { Some(value) => encrypt_secret(value)?, None => old_secret.ok_or_else(|| "首次添加必须填写 AccessKey Secret".to_string())? };
    let saved = account_repository::save(&conn, &input, &secret, now)?;
    let credentials_changed = has_new_secret || existing.as_ref().is_none_or(|(cloud_type, access_key_id)| cloud_type != &input.cloud_type || access_key_id.as_str() != input.access_key_id.trim());
    if credentials_changed {
        let _ = crate::core::repositories::balances::delete(&conn, saved.id);
    }
    Ok(saved)
}

#[tauri::command]
pub(crate) fn delete_account(id: i64) -> PlatformResult<()> {
    let conn = open_db()?;
    account_repository::delete(&conn, id, chrono::Utc::now().timestamp_millis())?;
    let _ = crate::core::repositories::balances::delete(&conn, id);
    Ok(())
}

#[tauri::command]
pub(crate) fn reveal_account_secret(id: i64) -> PlatformResult<String> {
    let conn = open_db()?;
    let ciphertext = account_repository::secret_ciphertext(&conn, id)?.ok_or("读取账号 Secret 失败")?;
    Ok(decrypt_secret(&ciphertext)?)
}

#[cfg(test)]
mod tests {
    use super::validate_secret_reuse;

    #[test]
    fn blank_secret_can_preserve_unchanged_identity() {
        assert!(validate_secret_reuse(Some(("aliyun", "key-1")), "aliyun", "key-1", false).is_ok());
    }

    #[test]
    fn changed_identity_requires_new_secret() {
        assert!(validate_secret_reuse(Some(("aliyun", "key-1")), "aliyun", "key-2", false).is_err());
        assert!(validate_secret_reuse(Some(("aliyun", "key-1")), "tencent", "key-1", false).is_err());
        assert!(validate_secret_reuse(Some(("aliyun", "key-1")), "tencent", "key-2", true).is_ok());
    }
}
