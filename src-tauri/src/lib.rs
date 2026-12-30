use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    future::Future,
    path::PathBuf,
    sync::{mpsc, Arc, Mutex},
};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use russh::client;
use uuid::Uuid;

mod core;
use core::storage::{decrypt_secret, encrypt_secret, open_db};
use core::repositories::managed_hosts as managed_host_repository;
use core::repositories::accounts as account_repository;
use core::repositories::logs as log_repository;
mod commands;
use commands::member::{member_me, member_web_handoff, member_send_code, member_login, member_avatar, member_nickname, member_bio, member_logout, member_login_logs, member_messages, member_message, member_messages_read_all};
#[cfg(desktop)]
use commands::member::member_save_identity_card_png;
#[cfg(mobile)]
use commands::cloud_sync::{cloud_sync_state, cloud_sync_save, cloud_sync_test, cloud_sync_upload, cloud_sync_download, cloud_sync_reveal_secret, cloud_sync_versions, cloud_sync_channels, cloud_sync_delete, cloud_sync_delete_version};
use commands::app_lock::{app_lock_lock_now, app_lock_note_background, app_lock_remove_secret, app_lock_set_config, app_lock_set_secret, app_lock_status, app_lock_verify};
#[cfg(mobile)]
use commands::app_lock::{app_lock_biometric_verify, mobile_trigger_haptic};
#[cfg(mobile)]
use commands::lan::{lan_annotate, lan_cancel, lan_clear_ledger, lan_delete_device, lan_export, lan_interfaces, lan_ledger, lan_probe_device, lan_start, lan_status};
#[cfg(mobile)]
use commands::network::{network_proxy_export, network_proxy_get, network_proxy_reveal_password, network_proxy_reveal_username, network_proxy_save, network_proxy_test};
#[cfg(mobile)]
use commands::speed_test::{speed_test_cancel, speed_test_history, speed_test_network_info, speed_test_start, speed_test_status};
pub(crate) use commands::ip_location::{query_ip_location, list_ip_locations, delete_ip_location, probe_egress_ips, probe_ip_channels, open_external_url};
pub(crate) use commands::egress_monitor::{egress_monitor_snapshot, egress_monitor_update, egress_monitor_probe_now, egress_monitor_clear};
pub(crate) use commands::icp::query_domain_icp;
#[cfg(desktop)]
pub(crate) use commands::codex_config::{codex_config_source, codex_refresh_model_catalog};
#[cfg(desktop)]
pub(crate) use commands::codex_diagnostics::{claude_connection_diagnostics, codex_diagnostics};
#[cfg(desktop)]
pub(crate) use commands::codex_history::{codex_history_list,codex_history_action};
#[cfg(desktop)]
pub(crate) use commands::codex_providers::{codex_provider_list, codex_provider_save, codex_provider_duplicate, codex_provider_remove, codex_provider_reveal_key, codex_provider_preview, codex_provider_apply, codex_provider_restore, codex_provider_models, codex_provider_probe, codex_provider_usage, codex_provider_import, codex_provider_export, codex_provider_logs, codex_provider_logs_clear, codex_provider_aggregate_list, codex_provider_aggregate_save, codex_provider_aggregate_remove};
#[cfg(desktop)]
pub(crate) use commands::wechat_data_detection::wechat_sessions_detect;
#[cfg(desktop)]
pub(crate) use commands::wechat_sessions::{wechat_sessions_delete, wechat_sessions_list, wechat_sessions_select, wechat_sessions_capture, wechat_sessions_launch, wechat_sessions_click_login, wechat_sessions_restore};
#[cfg(desktop)]
use commands::browser::*;
#[cfg(desktop)]
pub(crate) use commands::wechat_plugin::{wechat_plugin_status, wechat_plugin_select, wechat_plugin_launch};
#[cfg(desktop)]
pub(crate) use commands::hardware_info::{hardware_info_get, hardware_info_export_png, hardware_wifi_password_reveal};
#[cfg(desktop)]
pub(crate) use commands::wsl_dashboard::{wsl_dashboard_backup, wsl_dashboard_clone, wsl_dashboard_config_get, wsl_dashboard_config_save, wsl_dashboard_control, wsl_dashboard_details, wsl_dashboard_install, wsl_dashboard_import_rootfs, wsl_dashboard_list, wsl_dashboard_logs_clear, wsl_dashboard_logs_get, wsl_dashboard_mirror_install, wsl_dashboard_mirror_list, wsl_dashboard_move, wsl_dashboard_network_info, wsl_dashboard_network_save, wsl_dashboard_network_topology, wsl_dashboard_online_list, wsl_dashboard_open_folder, wsl_dashboard_open_terminal, wsl_dashboard_runtime_info, wsl_dashboard_save_settings, wsl_dashboard_select_install_location, wsl_dashboard_select_move_location, wsl_dashboard_select_rootfs_file, wsl_dashboard_settings_get, wsl_dashboard_shutdown, wsl_dashboard_update};
#[cfg(desktop)]
pub(crate) use commands::windows_toolbox::{windows_toolbox_scan_nul_files, windows_toolbox_delete_nul_files, windows_toolbox_credssp_apply, windows_toolbox_credssp_status, windows_toolbox_explorer_preferences, windows_toolbox_monitor_brightness, windows_toolbox_open, windows_toolbox_set_explorer_preference, windows_toolbox_set_monitor_brightness, windows_toolbox_turn_off_display};
pub(crate) use commands::dev_toolbox::{dev_toolbox_aes_keys_list, dev_toolbox_aes_key_reveal, dev_toolbox_aes_key_save, dev_toolbox_aes_key_delete, dev_toolbox_aes_key_set_default, dev_toolbox_aes_transform, dev_toolbox_hash_digest, dev_toolbox_rsa_keys_list, dev_toolbox_rsa_key_reveal, dev_toolbox_rsa_generate_keypair, dev_toolbox_rsa_key_save, dev_toolbox_rsa_key_delete, dev_toolbox_rsa_key_set_default, dev_toolbox_rsa_transform, dev_toolbox_rsa_verify, dev_toolbox_rsa_read_key_files, dev_toolbox_pepper_argon2_hash, dev_toolbox_pepper_argon2_verify, dev_toolbox_export_plain_json_file, dev_toolbox_port_scan, dev_toolbox_ping_in_terminal, dev_toolbox_network_tool_in_terminal, dev_toolbox_lookup_site_ownership, dev_toolbox_check_tls_cert, dev_toolbox_read_clipboard_image};
pub(crate) use commands::ai::{ai_list_profiles, ai_reveal_key,ai_save_profile,ai_delete_profile,ai_preview,ai_run,ai_cancel};
pub(crate) use commands::ai::{ai_list_models, ai_provider_usage, ai_test_vision};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) use commands::ai::ai_read_image_file;
pub(crate) use commands::ai_transfer::{ai_export_config,ai_prepare_import,ai_confirm_import,ai_cancel_import};
#[cfg(desktop)]
pub(crate) use commands::codex_details::{codex_account_details, codex_account_events, codex_save_account_details, codex_account_secret};
#[cfg(desktop)]
pub(crate) use commands::codex::{codex_open_default, codex_get_state, codex_import_local, codex_import_file, codex_import_text, codex_save_metadata, codex_save_proxy, codex_save_proxies, codex_detect_proxies, codex_remote_logs, codex_remote_log_detail, codex_remote_logs_configure, codex_remote_logs_clear, codex_refresh_benefits, codex_consume_reset, codex_delete_account, codex_refresh_quota, codex_auth_metadata, codex_force_refresh, codex_prepare_switch, codex_close_default_processes, codex_confirm_switch, codex_restore_profile};
#[cfg(desktop)]
pub(crate) use commands::antigravity::{antigravity_list_accounts, antigravity_add_account, antigravity_import_accounts, antigravity_import_file, antigravity_scan_local_db, antigravity_import_custom_db, antigravity_export_accounts_text, antigravity_export_accounts_file, antigravity_list_quota_refresh_logs, antigravity_save_account_proxy, antigravity_refresh_quota, antigravity_refresh_all, antigravity_save_metadata, antigravity_save_priorities, antigravity_save_project_id, antigravity_fetch_project_id, antigravity_save_tags, antigravity_read_local_device_profile, antigravity_device_storage_action, antigravity_save_device_profile, antigravity_warmup_account, antigravity_set_current, antigravity_switch_target, antigravity_reorder_accounts, antigravity_delete_accounts, antigravity_start_oauth, antigravity_submit_oauth_callback, antigravity_poll_oauth, antigravity_cancel_oauth};
#[cfg(desktop)]
pub(crate) use commands::codex_runtime::{codex_start_login, codex_open_login_url, codex_copy_login_url, codex_poll_login, codex_cancel_login, CodexRuntimeStore};
#[cfg(desktop)]
pub(crate) use commands::codex_instances::{ codex_open_default_cli, codex_launch_config, codex_bind_instance, codex_list_instances, codex_create_instance, codex_start_instance, codex_stop_instance,codex_delete_instance};
#[cfg(desktop)]
pub(crate) use commands::codex_backup::{codex_export_accounts_file, codex_export_accounts_text};
#[cfg(desktop)]
pub(crate) use commands::codex_gateway::{codex_gateway_configure, codex_gateway_log_detail, codex_gateway_logs, codex_gateway_clear_logs, codex_gateway_models,codex_gateway_state,codex_gateway_start,codex_gateway_stop,codex_gateway_copy_key, codex_gateway_reveal_key, codex_gateway_save_port, codex_gateway_set_auto_start, codex_gateway_save_pool, codex_gateway_set_allow_lan, codex_gateway_copy_share_config, codex_gateway_lan_interfaces,codex_wake_account, codex_test_account};
#[cfg(desktop)]
pub(crate) use commands::codex_pelican::{codex_pelican_start, codex_pelican_active, codex_pelican_get, codex_pelican_cancel, codex_pelican_dismiss, codex_pelican_retry, codex_pelican_artifact, codex_pelican_browser, codex_pelican_history, codex_pelican_delete, codex_pelican_clear_all, codex_pelican_retention_get, codex_pelican_retention_set, codex_pelican_cleanup};
pub(crate) use commands::authenticator::{authenticator_reveal_secret,authenticator_status,authenticator_unlock,authenticator_lock,authenticator_list,authenticator_touch,authenticator_codes,authenticator_save,authenticator_remove,authenticator_advance,authenticator_copy,authenticator_prepare,authenticator_import,authenticator_cancel,authenticator_export};
#[cfg(desktop)]
pub fn run_browser_authenticator() { commands::authenticator::browser::run(); }

#[cfg(desktop)]
pub fn run_browser_database() {
    if core::paths::initialize_browser_database_dir().is_ok() {
        commands::database_migration::browser::run();
    }
}
pub(crate) use commands::accounts::{delete_account, export_accounts, export_accounts_file, import_accounts, list_accounts, reveal_account_secret, save_account};
pub(crate) use commands::preferences::{list_client_preferences, save_client_preference};
pub(crate) use commands::notes::{notes_snapshot, notes_save, notes_delete, notes_restore, notes_purge, notes_group_save, notes_group_delete};
#[cfg(desktop)]
pub(crate) use commands::notes::{notes_open, notes_reminder_complete, notes_reminder_dismiss, notes_reminder_snooze};
#[cfg(desktop)]
pub(crate) use commands::lan::{lan_interfaces, lan_status, lan_start, lan_cancel, lan_ledger, lan_annotate, lan_export, lan_delete_device, lan_clear_ledger, lan_probe_device};
#[cfg(desktop)]
pub(crate) use commands::speed_test::{speed_test_status, speed_test_start, speed_test_cancel, speed_test_history, speed_test_network_info};
#[cfg(desktop)]
pub(crate) use commands::http_debug_proxy::{http_debug_proxy_certificates, http_debug_proxy_clear, http_debug_proxy_delete_application_certificate, http_debug_proxy_export_session, http_debug_proxy_remove_certificate, http_debug_proxy_restore_system_proxy, http_debug_proxy_session, http_debug_proxy_set_certificate, http_debug_proxy_start, http_debug_proxy_intercepts, http_debug_proxy_configure_intercept, http_debug_proxy_intercept_detail, http_debug_proxy_resolve_intercept, http_debug_proxy_state, http_debug_proxy_stop};
pub(crate) use commands::claude_providers::{claude_provider_list, claude_provider_save, claude_provider_delete, claude_provider_switch, claude_provider_restore_backup, claude_provider_current_settings, claude_routing_models_save};
#[cfg(desktop)]
pub(crate) use commands::claude_providers::claude_provider_reveal;
#[cfg(desktop)]
use commands::claude_workbench::*;
#[cfg(desktop)]
use commands::pi_config::pi_config_action;
pub(crate) use commands::trash::{trash_list, trash_restore, trash_purge, trash_empty, trash_set_scrub_days, trash_scrub_now};
#[cfg(desktop)]
use commands::desktop_pet::{pet_settings, pet_snapshot, pet_save_settings, pet_show, pet_hide, pet_layout, pet_resize_chat, pet_move, pet_open, pet_computer_action, pet_capture_open, pet_capture_bar, pet_capture_close, pet_take_screenshot, pet_screen_record_start, pet_screen_record_stop, pet_screen_record_status, pet_create_desktop_folders, pet_create_desktop_workbook, pet_shell_command, pet_snooze, pet_ignore, pet_check, pet_sprite, pet_regions, pet_notice, pet_dismiss, pet_chat_services, pet_chat_lookup, pet_chat_history,pet_chat_calls,pet_activity_history, pet_chat_clear_history, pet_chat_stream, pet_chat_cancel, pet_agent_approve, pet_agent_open_path, pet_chat_sessions, pet_chat_create_session, pet_chat_delete_session, pet_chat_read_image, pet_chat_read_document, pet_life_state, pet_life_action, pet_life_weather, pet_voice_status, pet_voice_transcribe, pet_voice_open_models_dir, pet_voice_download_model, pet_voice_cancel_model_download, pet_voice_intent, pet_voice_speak, pet_voice_continue, pet_voice_reveal_xfyun};
#[cfg(mobile)]
use commands::monitoring::{monitor_alerts_clear_selected, monitor_alerts_check, monitor_alerts_ignore, monitor_alerts_save_settings, monitor_alerts_settings, monitor_alerts_snapshot};
#[cfg(mobile)]
use commands::monitoring::{
    lookup::pet_chat_lookup,
    mobile_chat::{pet_chat_stream, pet_mobile_chat_save_settings, pet_mobile_chat_settings},
    mobile_voice::{pet_mobile_voice_synthesize, pet_mobile_voice_transcribe},
    pet_activity_history, pet_agent_approve, pet_chat_calls, pet_chat_cancel, pet_chat_clear_history,
    pet_chat_create_session, pet_chat_delete_session, pet_chat_history, pet_chat_read_document_bytes,
    pet_chat_services, pet_chat_sessions,
};
pub(crate) use commands::baota_certificates::{confirm_baota_certificate_retry,list_baota_site_certificates, sync_baota_site_certificates, remove_baota_site_domain, import_baota_site_certificate, renew_baota_site_certificate, deploy_certificate_to_baota_site, resolve_baota_site_domain};
pub(crate) use commands::certificate_import::{prepare_certificate_import_text, prepare_certificate_import_files, select_certificate_import_files, confirm_certificate_import, cancel_certificate_import};
pub(crate) use commands::logs::{clear_api_logs, clear_operation_logs, list_api_logs};
pub(crate) use commands::assets::{delete_local_asset, list_local_assets};
pub(crate) use commands::managed_hosts::{clear_managed_host_auth_logs, delete_managed_host, delete_managed_host_group, export_managed_hosts_file, import_managed_hosts, list_managed_host_auth_logs, list_managed_hosts, pick_ssh_private_key_file, probe_managed_host, rename_managed_host_group, save_managed_host, update_managed_host_proxy};
pub(crate) use commands::panel_connections::{delete_panel_connection, export_panel_connections_file, import_panel_connections, reveal_panel_api_key, list_panel_connections, open_panel_temporary_login, panel_temporary_login, refresh_panel_connection, save_panel_connection, update_panel_connection_order, update_panel_connection_proxy, update_panel_connection_remark};
pub(crate) use commands::connections::{delete_ssh_connection, get_rdp_connection, get_ssh_connection, reveal_rdp_password, reveal_ssh_password, reveal_managed_host_credential};
pub(crate) use commands::database_migration::{cancel_database_import, confirm_database_import, create_database_backup, delete_database_backup, download_database_backup, database_transfer_catalog, export_database_file, import_database_backup, import_database_file, list_database_backups, prepare_database_backup_restore, prepare_database_import, plan_database_import, DatabaseImportStore};
pub(crate) use commands::app_updates::{app_update_probe, app_update_info};
pub(crate) use commands::app::{app_data_path, list_app_data_directory, app_exit, app_is_development, open_app_data_directory, app_cache_summary, app_cache_clear};

pub(crate) use commands::domains::{resolve_domain_nameservers, add_dns_record, delete_dns_record, list_dns_records, list_domain_logs, list_rds_accounts, list_rds_databases, rds_connection_addresses, rds_storage_usage, list_redis_accounts, query_whois, toggle_dns_record, update_dns_record};
pub(crate) use commands::storage::{discard_oss_upload_selection, download_oss_object, download_oss_objects, get_oss_acl, get_oss_cors, get_oss_cnames, create_oss_cname_token, bind_oss_cname, delete_oss_cname, get_oss_object_url, list_oss_objects, read_oss_text_object, write_oss_text_object, select_oss_upload_file, set_oss_cors, set_oss_public_read, stage_oss_upload_file, upload_oss_object};
pub(crate) use commands::resources::{cancel_cloud_asset_sync, list_cloud_resources, sync_cloud_assets};
pub(crate) use commands::servers::{ctyun_instance_action, list_ctyun_security_groups, authorize_ctyun_security_group_rule, modify_ctyun_security_group_rule, revoke_ctyun_security_group_rule, volc_instance_action, update_volc_security_group_rule, update_light_firewall_rule_description, modify_aliyun_security_group_rule, modify_baidu_security_group_rule, modify_light_firewall_rule, modify_tencent_security_group_rule, list_volc_security_groups, authorize_volc_security_group_rule, revoke_volc_security_group_rule, authorize_aliyun_security_group_rule, authorize_baidu_security_group_rule, authorize_tencent_security_group_rule, create_light_firewall_rule, create_vultr_firewall_rule, cvm_instance_action, cvm_instance_reboot, delete_light_firewall_rule, delete_vultr_firewall_rule, esa_overview, instance_status, list_aliyun_security_groups, list_baidu_security_groups, list_instance_disks, list_oracle_security_groups, authorize_oracle_security_group_rule, modify_oracle_security_group_rule, revoke_oracle_security_group_rule, list_light_firewall_rules, list_tencent_security_groups, list_vultr_firewall_rules, oracle_instance_action, reboot_instance, rename_server, revoke_aliyun_security_group_rule, revoke_baidu_security_group_rule, revoke_tencent_security_group_rule, start_instance, stop_instance, swas_instance_action, vultr_instance_action, vultr_instance_manage};
#[cfg(desktop)]
pub(crate) use commands::security_local_test::run_security_local_test;
pub(crate) use commands::ssh::{authenticate_ssh, launch_managed_host_rdp, launch_rdp_connection, ssh_connect, ssh_delete_path, ssh_disconnect, ssh_download_file, ssh_list_files, ssh_make_directory, ssh_read, ssh_read_text_file, ssh_resize, ssh_saved_connection, ssh_test_connection, ssh_upload_file, ssh_write, ssh_write_text_file, tcp_port_probe};
pub(crate) use commands::sync::{acknowledge_sync_delta, apply_sync_delta_bundle, approve_sync_transfer, cancel_sync_transfer, cancel_sync_transfer_import, complete_sync_delta_push, confirm_sync_transfer_import, create_sync_account_bundle, create_sync_delta_bundle, fetch_sync_transfer, get_sync_device_identity, import_sync_account_bundle, list_pending_sync_acknowledgements, list_sync_devices, preview_sync_account_bundle, preview_sync_delta_bundle, preview_sync_config, revoke_sync_device, save_sync_account_bundle, save_sync_acknowledgement_file, save_sync_delta_bundle_file, send_sync_delta_ack_lan, send_sync_delta_bundle_lan, set_sync_device_share_scope, start_sync_delta_receiver, start_sync_delta_transfer, start_sync_transfer, take_received_sync_delta, SyncTransferStore};
pub(crate) use commands::cloudflare::cloudflare_manage;
pub(crate) use commands::providers::{baidu_instance_action, verify_aws_account, verify_azure_account, verify_baidu_account, verify_ctyun_account, verify_gcp_account, verify_huawei_account, verify_jdcloud_account, verify_ksyun_account, verify_qingcloud_account, verify_qiniu_account, verify_ucloud_account, verify_vultr_account};
pub(crate) use commands::flow::{delete_flow_connection, get_flow_job_log, get_flow_job_run_log, get_flow_job_steps, get_flow_latest_run, get_flow_run, reveal_flow_token, list_flow_connections, list_flow_groups, list_flow_pipelines, get_flow_pipeline_cache, list_flow_runs, run_flow_pipeline, save_flow_connection, test_flow_connection};
#[cfg(desktop)]
pub(crate) use commands::frp::gateway_tunnel::{codex_tunnel_state, codex_tunnel_save, codex_tunnel_retry};
pub(crate) use commands::frp::{apply_frp_profile, control_frpc, delete_frp_server, list_frp_releases, select_frp_tls_file, get_frp_port_conflict, terminate_stale_frpc, get_frp_global_settings, reveal_frp_admin_password, reveal_frp_server_token, reveal_frp_server_panel_password, open_frp_server_panel, get_frpc_runtime, get_frpc_logs, get_frp_local_paths, open_frp_config_file, open_frp_install_directory, install_frpc, list_frp_servers, open_frpc_panel, save_frp_global_settings, save_frp_server, FrpProcessStore};
pub(crate) use commands::summary::cloud_account_summary;
pub(crate) use commands::balances::{list_account_balances, refresh_account_balance};
pub(crate) use commands::esa_certificates::{esa_certificate_context, esa_deploy_certificate};
pub(crate) use commands::certificates::{cancel_certificate_request, delete_certificate, export_certificate_domains, export_certificate_material, get_certificate_material, get_certificate_preview, list_certificates, list_certificate_summaries, request_certificate};
mod cloud;

struct SshTerminal {
    commands: tokio::sync::mpsc::UnboundedSender<SshCommand>,
    output: mpsc::Receiver<String>,
    profile: SshConnectionProfile,
}

enum SshCommand {
    Data(String),
    Resize(u32, u32),
    Disconnect,
}

#[derive(Clone)]
struct SshConnectionProfile {
    host: String,
    port: u16,
    username: String,
    credentials: SshCredentials,
    fingerprint: String,
    proxy_id: Option<String>,
}

#[derive(Clone)]
enum SshCredentials {
    Password(String),
    PrivateKey { key: String, passphrase: Option<String> },
}

struct SshTerminalStore {
    terminals: Mutex<HashMap<String, SshTerminal>>,
}

struct OssUploadSelectionStore {
    files: Mutex<HashMap<String, PathBuf>>,
}

#[derive(Default)]
struct AssetSyncStore {
    cancelled_accounts: Arc<Mutex<HashSet<i64>>>,
    running_accounts: Arc<Mutex<HashSet<i64>>>,
}

#[derive(Default)]
pub(crate) struct CertificateRequestStore {
    cancelled_operations: Arc<Mutex<HashSet<String>>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OssUploadSelection {
    token: String,
    name: String,
    size: u64,
}

#[derive(Clone)]
struct SavedSshCredentials {
    host: String,
    port: u16,
    username: String,
    platform: String,
    auth_method: String,
    password_ciphertext: Option<String>,
    private_key_ciphertext: Option<String>,
    key_passphrase_ciphertext: Option<String>,
    private_key_file_path_ciphertext: Option<String>,
    private_key_file_passphrase_ciphertext: Option<String>,
    host_key_fingerprint: Option<String>,
    proxy_id: Option<String>,
}

struct SshHostKeyHandler {
    expected_fingerprint: Option<String>,
    observed_fingerprint: Arc<Mutex<Option<String>>>,
}

impl client::Handler for SshHostKeyHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let fingerprint = server_public_key.public_key().fingerprint(russh::keys::HashAlg::Sha256).to_string();
        if let Ok(mut observed) = self.observed_fingerprint.lock() { *observed = Some(fingerprint.clone()); }
        Ok(self.expected_fingerprint.as_ref().is_none_or(|known| known == &fingerprint))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshConnectInput {
    account_id: Option<i64>,
    asset_key: Option<String>,
    managed_host_id: Option<i64>,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    auth_method: Option<String>,
    private_key: Option<String>,
    key_passphrase: Option<String>,
    direct: Option<bool>,
    save_password: bool,
    cols: Option<u32>,
    rows: Option<u32>,
    #[serde(default)]
    proxy_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedSshConnection {
    host: String,
    port: u16,
    username: String,
    password_saved: bool,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RdpConnectionInput {
    target_key: String,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    save_password: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedRdpConnection {
    host: String,
    port: u16,
    username: String,
    password_saved: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SshConnectResult {
    session_id: String,
    host_key_fingerprint: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SshFileEntry {
    name: String,
    path: String,
    is_dir: bool,
    is_file: bool,
    size: u64,
    mode: String,
    owner: String,
    group: String,
    modified: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SshDirectoryListing {
    path: String,
    entries: Vec<SshFileEntry>,
}

#[derive(Debug, Serialize, Clone)]
struct ManagedHost {
    id: i64,
    name: String,
    host: String,
    port: u16,
    username: String,
    platform: String,
    auth_method: String,
    group_name: Option<String>,
    tags: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    password_saved: bool,
    private_key_saved: bool,
    inline_private_key_saved: bool,
    key_passphrase_saved: bool,
    private_key_file_saved: bool,
    private_key_file_passphrase_saved: bool,
    private_key_path: Option<String>,
    last_login_auth_method: Option<String>,
    last_login_at: Option<i64>,
    host_key_fingerprint: Option<String>,
    status: String,
    last_latency_ms: Option<i64>,
    metrics: Value,
    last_checked_at: Option<i64>,
    last_error: Option<String>,
    remark: Option<String>,
    proxy_id: Option<String>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Serialize, Clone)]
struct ManagedHostAuthLog {
    id: i64,
    managed_host_id: i64,
    action: String,
    auth_method: String,
    host: String,
    port: u16,
    username: String,
    success: bool,
    message: Option<String>,
    created_at: i64,
}

#[derive(Debug, Deserialize)]
struct ManagedHostInput {
    id: Option<i64>,
    name: String,
    host: String,
    port: Option<u16>,
    username: String,
    password: Option<String>,
    platform: Option<String>,
    auth_method: Option<String>,
    private_key: Option<String>,
    key_passphrase: Option<String>,
    #[serde(default)]
    private_key_file_path: Option<String>,
    #[serde(default)]
    private_key_file_passphrase: Option<String>,
    group_name: Option<String>,
    tags: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    remark: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
struct PanelConnection {
    id: i64,
    name: String,
    panel_url: String,
    sort_order: i64,
    allow_insecure_tls: bool,
    /// 是否参与监控预警巡检；关闭后不产生访问异常、CPU、磁盘与服务预警。
    monitor_enabled: bool,
    group_name: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    api_key_saved: bool,
    status: String,
    summary: Value,
    last_checked_at: Option<i64>,
    last_error: Option<String>,
    remark: Option<String>,
    proxy_id: Option<String>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Deserialize)]
struct PanelConnectionInput {
    id: Option<i64>,
    name: String,
    panel_url: String,
    sort_order: i64,
    api_key: Option<String>,
    allow_insecure_tls: bool,
    /// 兼容旧客户端与旧导入文件：缺省视为参与监控预警。
    #[serde(default = "default_true")]
    monitor_enabled: bool,
    group_name: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    remark: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
    /// 用户看到验证失败提示后选择「仍要保存」时置 true，跳过面板 API 连通性拦截。
    force: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
struct ExportPanelConnection {
    name: String,
    panel_url: String,
    sort_order: i64,
    api_key: String,
    allow_insecure_tls: bool,
    #[serde(default = "default_true")]
    monitor_enabled: bool,
    group_name: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    remark: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ImportPanelConnection {
    name: String,
    panel_url: String,
    sort_order: Option<i64>,
    api_key: String,
    allow_insecure_tls: Option<bool>,
    monitor_enabled: Option<bool>,
    group_name: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    remark: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct ExportManagedHost {
    name: String,
    host: String,
    port: u16,
    username: String,
    platform: String,
    auth_method: String,
    password: Option<String>,
    private_key: Option<String>,
    key_passphrase: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    private_key_file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    private_key_file_passphrase: Option<String>,
    group_name: Option<String>,
    tags: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    remark: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ImportManagedHost {
    name: String,
    host: String,
    port: Option<u16>,
    username: String,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    auth_method: Option<String>,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    private_key: Option<String>,
    #[serde(default)]
    key_passphrase: Option<String>,
    #[serde(default)]
    private_key_file_path: Option<String>,
    #[serde(default)]
    private_key_file_passphrase: Option<String>,
    group_name: Option<String>,
    tags: Option<String>,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    remark: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
}


#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CloudAccount {
    pub id: i64, pub account_name: String, pub cloud_type: String, pub group_name: Option<String>,
    pub access_key_id: String, pub credential_meta: Option<String>, pub region_id: Option<String>, pub sort_order: i64, pub enabled: bool, pub remark: Option<String>,
    pub proxy_id: Option<String>,
    pub created_at: i64, pub updated_at: i64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowConnection {
    pub id: i64, pub name: String, pub edition: String, pub organization_id: Option<String>, pub domain: String,
    pub token_saved: bool, pub created_at: i64, pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowConnectionInput {
    pub id: Option<i64>, pub name: String, pub edition: String, pub organization_id: Option<String>, pub domain: Option<String>, pub token: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowPipeline { pub pipeline_id: String, pub pipeline_name: String, pub create_time: Option<i64>, pub latest_status: Option<String> }
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowPipelineCache { pub pipelines: Vec<FlowPipeline>, pub updated_at: Option<i64> }
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowGroup { pub group_id: String, pub group_name: String }

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowRun { pub pipeline_run_id: String, pub start_time: Option<i64>, pub end_time: Option<i64>, pub status: Option<String>, pub trigger_mode: Option<i64>, pub creator_account_id: Option<String> }

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowStep { pub step_index: Option<i64>, pub build_id: Option<i64>, pub name: Option<String>, pub status: Option<String> }

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowLogPage { pub logs: String, pub more: bool, pub next_offset: i64 }

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowJob { pub id: Option<String>, pub name: Option<String>, pub status: Option<String>, pub start_time: Option<i64>, pub end_time: Option<i64>, pub steps: Vec<FlowStep> }

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowStage { pub name: Option<String>, pub status: Option<String>, pub start_time: Option<i64>, pub end_time: Option<i64>, pub jobs: Vec<FlowJob> }

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowSource { pub source_type: Option<String>, pub repository: Option<String>, pub branch: Option<String>, pub commit_id: Option<String>, pub commit_message: Option<String> }

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FlowRunDetail { pub pipeline_run_id: String, pub status: Option<String>, pub start_time: Option<i64>, pub end_time: Option<i64>, pub trigger_mode: Option<i64>, pub creator_account_id: Option<String>, pub creator_email: Option<String>, pub sources: Vec<FlowSource>, pub stages: Vec<FlowStage> }

#[derive(Debug, Deserialize)]
pub struct AccountInput {
    pub id: Option<i64>, pub account_name: String, pub cloud_type: String, pub group_name: Option<String>,
    pub access_key_id: String, pub access_key_secret: Option<String>, pub region_id: Option<String>, pub sort_order: Option<i64>,
    pub credential_meta: Option<String>,
    pub enabled: bool, pub remark: Option<String>,
    #[serde(default)]
    pub proxy_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ExportAccount {
    pub account_name: String,
    pub cloud_type: String,
    pub group_name: Option<String>,
    pub access_key_id: String,
    pub access_key_secret: String,
    pub credential_meta: Option<String>,
    pub region_id: Option<String>, pub sort_order: i64,
    pub enabled: bool,
    pub remark: Option<String>,
    pub proxy_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ImportAccount {
    pub account_name: String,
    pub cloud_type: Option<String>,
    pub group_name: Option<String>,
    pub access_key_id: String,
    pub access_key_secret: String,
    pub credential_meta: Option<String>,
    pub region_id: Option<String>, pub sort_order: Option<i64>,
    pub enabled: Option<bool>,
    pub remark: Option<String>,
    #[serde(default)]
    pub proxy_id: Option<String>,
}

const fn default_true() -> bool {
    true
}

struct ActiveAssetSyncStream {
    app: tauri::AppHandle,
    access_key_id: String,
    started_at: std::time::Instant,
    completed: usize,
    total: usize,
}

static ACTIVE_ASSET_SYNC_STREAMS: std::sync::OnceLock<Mutex<HashMap<i64, ActiveAssetSyncStream>>> = std::sync::OnceLock::new();

fn active_asset_sync_streams() -> &'static Mutex<HashMap<i64, ActiveAssetSyncStream>> {
    ACTIVE_ASSET_SYNC_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn register_asset_sync_stream(account_id: i64, access_key_id: String, app: tauri::AppHandle, started_at: std::time::Instant, total: usize) {
    if let Ok(mut streams) = active_asset_sync_streams().lock() {
        streams.insert(account_id, ActiveAssetSyncStream { app, access_key_id, started_at, completed: 0, total });
    }
}

pub(crate) fn update_asset_sync_stream_completed(account_id: i64, completed: usize) {
    if let Ok(mut streams) = active_asset_sync_streams().lock() {
        if let Some(stream) = streams.get_mut(&account_id) {
            stream.completed = completed;
        }
    }
}

pub(crate) fn unregister_asset_sync_stream(account_id: i64) {
    if let Ok(mut streams) = active_asset_sync_streams().lock() {
        streams.remove(&account_id);
    }
}

fn sanitize_sync_endpoint(endpoint: &str) -> String {
    let without_query = endpoint.split('?').next().unwrap_or(endpoint).trim();
    let without_auth = if let Some(scheme_pos) = without_query.find("://") {
        let after_scheme = &without_query[scheme_pos + 3..];
        if let Some(at_pos) = after_scheme.find('@') {
            format!("{}{}", &without_query[..scheme_pos + 3], &after_scheme[at_pos + 1..])
        } else {
            without_query.to_string()
        }
    } else {
        without_query.to_string()
    };
    without_auth.chars().take(96).collect()
}

fn extract_sync_region(params: &Value) -> Option<String> {
    let object = params.as_object()?;
    for key in ["RegionId", "regionId", "regionID", "region", "Region", "zone", "Zone", "location", "Location"] {
        if let Some(raw) = object.get(key).and_then(Value::as_str) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && trimmed.len() <= 48 && !trimmed.contains('\n') && !trimmed.contains('\r') {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn emit_active_sync_api_event(account_id: Option<i64>, access_key_id: &str, endpoint: &str, action: &str, request_params: &Value, status: &str, message: Option<&str>) {
    let target = {
        let Ok(streams) = active_asset_sync_streams().lock() else { return; };
        if streams.is_empty() { return; }
        let matched = account_id
            .and_then(|id| streams.get(&id).map(|stream| (id, stream)))
            .or_else(|| {
                if access_key_id.is_empty() {
                    None
                } else {
                    streams.iter().find(|(_, stream)| stream.access_key_id == access_key_id).map(|(&id, stream)| (id, stream))
                }
            });
        matched.map(|(id, stream)| (stream.app.clone(), id, stream.completed, stream.total, stream.started_at.elapsed().as_millis()))
    };
    let Some((app, id, completed, total, elapsed_ms)) = target else { return; };
    let clean_endpoint = sanitize_sync_endpoint(endpoint);
    let clean_action: String = action.trim().chars().take(96).collect();
    let clean_message = message
        .map(|raw| core::error::sanitize_resource_error(raw))
        .filter(|text| !text.trim().is_empty())
        .map(|text| text.chars().take(160).collect::<String>());
    use tauri::Emitter;
    let _ = app.emit("asset-sync-progress", AssetSyncProgress {
        account_id: id,
        completed,
        total,
        resource_type: String::new(),
        status: if status == "成功" { "api_ok" } else { "api_err" }.into(),
        elapsed_ms,
        item_count: None,
        message: clean_message,
        endpoint: if clean_endpoint.is_empty() { None } else { Some(clean_endpoint) },
        action: if clean_action.is_empty() { None } else { Some(clean_action) },
        region: extract_sync_region(request_params),
    });
}

fn write_api_log(access_key_id: &str, endpoint: &str, action: &str, request_params: &Value, response: Option<&Value>, status: &str, message: Option<&str>) {
    let mut logged_account_id = None;
    if let Ok(conn) = open_db() {
        let mut params = request_params.clone();
        if !params.is_object() { params = serde_json::json!({"payload": params}); }
        if let Some(object) = params.as_object_mut() { object.insert("_network".into(), api_log_proxy_route()); }
        if let Ok(account_id) = log_repository::write_api(&conn, access_key_id, endpoint, action, &params, response, status, message, Utc::now().timestamp_millis()) {
            logged_account_id = account_id;
        }
    }
    emit_active_sync_api_event(logged_account_id, access_key_id, endpoint, action, request_params, status, message);
}

fn api_log_proxy_route() -> Value {
    #[cfg(desktop)]
    { serde_json::to_value(core::network::current_route()).unwrap_or_else(|_| serde_json::json!({"used": false, "mode": "unknown", "url": null})) }
    #[cfg(mobile)]
    { serde_json::json!({"used": false, "mode": "unknown", "url": null}) }
}

fn account_credentials(id: i64) -> Result<(String, String), String> {
    let conn = open_db()?;
    let row = account_repository::credential_record(&conn, id)?;
    if row.2 != 1 { return Err("云账号已停用".into()); }
    // Cloud access-key secrets cannot contain meaningful leading/trailing whitespace.
    // Tolerate accidental whitespace from a pasted credential without rewriting it.
    Ok((row.0, decrypt_secret(&row.1)?.trim().to_string()))
}

fn ensure_aliyun_account(id: i64) -> Result<(), String> {
    let conn = open_db()?;
    let cloud_type = account_repository::cloud_type(&conn, id)?;
    if cloud_type != "aliyun" {
        return Err(format!("{}资源 API 尚未接入", if cloud_type == "tencent" { "腾讯云" } else { "当前云类型" }));
    }
    Ok(())
}

fn account_cloud_type(id: i64) -> Result<String, String> {
    account_repository::cloud_type(&open_db()?, id)
}

fn account_region_id(id: i64) -> Result<String, String> {
    Ok(account_repository::region_id(&open_db()?, id)?.filter(|value| !value.is_empty()).unwrap_or_else(|| "ap-guangzhou".into()))
}

// Aliyun RPC uses RFC3986 encoding: only ALPHA / DIGIT / - . _ ~ remain unescaped.
fn rpc_encode(value: &str) -> String {
    cloud::aliyun::encode(value)
}

fn configured_regions(id: i64, fallback: &str) -> Result<Vec<String>, String> {
    let value = account_repository::region_id(&open_db()?, id)?;
    let mut regions = value.unwrap_or_else(|| fallback.into()).split(|character: char| character == ',' || character == '，' || character.is_whitespace()).filter(|value| !value.is_empty()).map(String::from).collect::<Vec<_>>();
    if regions.is_empty() { regions.push(fallback.into()); } regions.sort(); regions.dedup(); Ok(regions)
}

fn value_first_string(value: Option<&Value>) -> Value { value.and_then(Value::as_array).and_then(|items| items.first()).cloned().or_else(|| value.cloned()).unwrap_or(json!("")) }
async fn aliyun_esa(action: &str, params: BTreeMap<String, String>, method: &str, access_key_id: &str, access_key_secret: &str) -> Result<Value, String> {
    let host = "esa.cn-hangzhou.aliyuncs.com";
    let encoded_query = { let mut values: Vec<(String, String)> = params.iter().map(|(key, value)| (rpc_encode(key), rpc_encode(value))).collect(); values.sort(); values.iter().map(|(key, value)| format!("{key}={value}")).collect::<Vec<_>>().join("&") };
    let payload_hash = format!("{:x}", Sha256::digest(b""));
    let acs_date = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let nonce = Uuid::new_v4().to_string();
    let mut headers = BTreeMap::new();
    headers.insert("host", host.to_string()); headers.insert("x-acs-action", action.to_string()); headers.insert("x-acs-content-sha256", payload_hash.clone()); headers.insert("x-acs-date", acs_date.clone()); headers.insert("x-acs-signature-nonce", nonce.clone()); headers.insert("x-acs-version", "2024-09-10".to_string());
    let canonical_headers = headers.iter().map(|(key, value)| format!("{key}:{value}\n")).collect::<String>(); let signed_headers = headers.keys().cloned().collect::<Vec<_>>().join(";"); let method = method.to_uppercase(); let canonical_request = format!("{method}\n/\n{encoded_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"); let string_to_sign = format!("ACS3-HMAC-SHA256\n{:x}", Sha256::digest(canonical_request.as_bytes()));
    let mut mac: Hmac<Sha256> = <Hmac<Sha256> as Mac>::new_from_slice(access_key_secret.as_bytes()).map_err(|e| e.to_string())?; mac.update(string_to_sign.as_bytes()); let authorization = format!("ACS3-HMAC-SHA256 Credential={access_key_id},SignedHeaders={signed_headers},Signature={}", hex::encode(mac.finalize().into_bytes()));
    let url = if encoded_query.is_empty() { format!("https://{host}/") } else { format!("https://{host}/?{encoded_query}") }; let client = reqwest::Client::new(); let request = if method == "POST" { client.post(url) } else { client.get(url) };
    let response = request.header("host", host).header("x-acs-action", action).header("x-acs-content-sha256", payload_hash).header("x-acs-date", acs_date).header("x-acs-signature-nonce", nonce).header("x-acs-version", "2024-09-10").header("authorization", authorization).timeout(std::time::Duration::from_secs(25)).send().await.map_err(|_| format!("ESA 查询失败：{action}（网络连接失败）"))?;
    let status = response.status(); let data: Value = response.json().await.map_err(|_| format!("ESA 查询失败：{action}（响应格式无效）"))?;
    if !status.is_success() || data.get("Code").is_some() {
        let code = data.get("Code").and_then(Value::as_str).filter(|value| is_safe_esa_api_code(value)).unwrap_or("Unknown");
        let message = format!("ESA 查询失败：{action}（HTTP {}，错误代码 {code}）", status.as_u16());
        write_api_log(access_key_id, host, action, &json!(params), Some(&data), "失败", Some(code));
        return Err(message);
    }
    write_api_log(access_key_id, host, action, &json!(params), Some(&data), "成功", None); Ok(data)
}

fn is_safe_esa_api_code(value: &str) -> bool {
    !value.is_empty() && value.len() <= 80 && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn string_params(entries: &[(&str, String)]) -> BTreeMap<String, String> { entries.iter().map(|(key, value)| ((*key).to_string(), value.clone())).collect() }

fn array_at<'a>(value: &'a Value, path: &[&str]) -> Vec<&'a Value> { let mut current = value; for key in path { current = match current.get(*key) { Some(value) => value, None => return vec![] }; } match current { Value::Array(items) => items.iter().collect(), Value::Object(_) => vec![current], _ => vec![] } }

#[derive(Debug, Serialize)]
struct ResourceResponse { resource_type: String, items: Vec<Value>, errors: Vec<String>, fetched_at: i64 }

fn esa_field_details<'a>(data: &'a Value, field_name: &str) -> Vec<&'a Value> {
    array_at(data, &["Data"]).into_iter()
        .find(|item| item.get("FieldName").and_then(Value::as_str) == Some(field_name))
        .map(|item| array_at(item, &["DetailData"]))
        .unwrap_or_default()
}

fn esa_number(value: Option<&Value>) -> f64 {
    value.and_then(Value::as_f64)
        .or_else(|| value.and_then(Value::as_str).and_then(|text| text.parse::<f64>().ok()))
        .unwrap_or(0.0)
}

fn tencent_number(value: Option<&Value>) -> f64 {
    value.and_then(Value::as_f64)
        .or_else(|| value.and_then(Value::as_i64).map(|number| number as f64))
        .or_else(|| value.and_then(Value::as_str).and_then(|text| text.parse::<f64>().ok()))
        .unwrap_or(0.0)
}

fn validate_object_key(key: &str) -> Result<(), String> {
    if key.is_empty() { return Err("对象路径不能为空".into()); }
    if key.as_bytes().len() > 1023 { return Err("对象路径不能超过 1023 字节".into()); }
    if key.starts_with('/') || key.starts_with('\\') { return Err("对象路径不能以斜杠开头".into()); }
    if key.chars().any(char::is_control) { return Err("对象路径不能包含控制字符".into()); }
    Ok(())
}

pub(crate) fn xml_text(body: &str, tag: &str) -> String {
    let open = format!("<{tag}>"); let close = format!("</{tag}>");
    body.find(&open).and_then(|start| body[start + open.len()..].find(&close).map(|end| body[start + open.len()..start + open.len() + end].to_string())).unwrap_or_default()
}

pub(crate) fn xml_blocks(body: &str, tag: &str) -> Vec<String> {
    let open = format!("<{tag}>"); let close = format!("</{tag}>"); let mut values = Vec::new(); let mut rest = body;
    while let Some(start) = rest.find(&open) { let chunk = &rest[start + open.len()..]; let Some(end) = chunk.find(&close) else { break }; values.push(chunk[..end].to_string()); rest = &chunk[end + close.len()..]; }
    values
}

fn normalize_oci_private_key(value: &str) -> String {
    let mut key = value.trim().to_string();
    if key.to_ascii_uppercase().starts_with("OCI_API_KEY") {
        if let Some((name, rest)) = key.split_once('=') {
            if name.trim().eq_ignore_ascii_case("OCI_API_KEY") { key = rest.trim().to_string(); }
        }
    }
    if key.len() >= 2 && ((key.starts_with('"') && key.ends_with('"')) || (key.starts_with('\'') && key.ends_with('\''))) {
        key = key[1..key.len() - 1].to_string();
    }
    key = key.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\r", "\n").replace("\r\n", "\n").replace('\r', "\n");
    key = key.lines().map(|line| {
        let trimmed = line.trim_start();
        if (trimmed.starts_with("\\-----BEGIN ") || trimmed.starts_with("\\-----END ")) && (trimmed.contains("PRIVATE KEY-----")) {
            &trimmed[1..]
        } else { line }
    }).collect::<Vec<_>>().join("\n");

    for kind in ["PRIVATE KEY", "RSA PRIVATE KEY"] {
        let begin = format!("-----BEGIN {kind}-----");
        let end = format!("-----END {kind}-----");
        let Some(start) = key.find(&begin) else { continue };
        let body_start = start + begin.len();
        let Some(end_offset) = key[body_start..].find(&end) else { continue };
        let body = key[body_start..body_start + end_offset].chars().filter(|character| !character.is_whitespace()).collect::<String>();
        if body.is_empty() || !body.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/' || byte == b'=') { return key; }
        let lines = body.as_bytes().chunks(64).map(|chunk| std::str::from_utf8(chunk).expect("OCI PEM body is ASCII")).collect::<Vec<_>>().join("\n");
        return format!("{begin}\n{lines}\n{end}");
    }
    key
}

fn serialize_oci_private_key(value: &str) -> String {
    normalize_oci_private_key(value).replace('\n', "\\n")
}

#[cfg(test)]
mod oci_private_key_tests {
    use super::{normalize_oci_private_key, serialize_oci_private_key};

    #[test]
    fn serializes_and_restores_a_pem_key() {
        let input = "OCI_API_KEY=\"\\-----BEGIN PRIVATE KEY-----\\nQUJDRA==\\n\\-----END PRIVATE KEY-----\"";
        let expected = "-----BEGIN PRIVATE KEY-----\nQUJDRA==\n-----END PRIVATE KEY-----";
        assert_eq!(serialize_oci_private_key(input), "-----BEGIN PRIVATE KEY-----\\nQUJDRA==\\n-----END PRIVATE KEY-----");
        assert_eq!(normalize_oci_private_key(&serialize_oci_private_key(input)), expected);
    }
}


#[cfg(test)]
fn oracle_object_storage_host(region: &str) -> String {
    format!("objectstorage.{region}.oci.customer-oci.com")
}

#[cfg(test)]
fn oracle_is_user_compartment(compartment: &Value) -> bool {
    !compartment.get("name").and_then(Value::as_str).is_some_and(|name| name.eq_ignore_ascii_case("ManagedCompartmentForPaaS"))
}

#[cfg(test)]
mod oracle_resource_tests {
    use super::{oracle_is_user_compartment, oracle_object_storage_host};
    use serde_json::json;

    #[test]
    fn uses_the_tls_validated_object_storage_endpoint() {
        assert_eq!(oracle_object_storage_host("me-dubai-1"), "objectstorage.me-dubai-1.oci.customer-oci.com");
    }

    #[test]
    fn excludes_the_oracle_managed_paas_compartment_only() {
        assert!(!oracle_is_user_compartment(&json!({"name": "ManagedCompartmentForPaaS"})));
        assert!(oracle_is_user_compartment(&json!({"name": "业务资源组"})));
    }
}





#[derive(Debug, Serialize)]
struct LocalAsset { account_id: i64, resource_type: String, asset_key: String, region_id: Option<String>, payload: Value, fetched_at: i64 }

#[derive(Debug, Serialize)]
struct AssetSyncResult { fetched: usize, counts: BTreeMap<String, usize>, errors: Vec<String>, fetched_at: i64 }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssetSyncProgress {
    pub(crate) account_id: i64,
    pub(crate) completed: usize,
    pub(crate) total: usize,
    pub(crate) resource_type: String,
    pub(crate) status: String,
    pub(crate) elapsed_ms: u128,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) item_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) region: Option<String>,
}

#[derive(Debug, Serialize)]
struct ApiLog { id: i64, account_id: Option<i64>, account_name: Option<String>, endpoint: String, action: String, request_params: String, response_params: Option<String>, status: String, message: Option<String>, created_at: i64 }

fn managed_host_saved_connection(id: i64) -> Result<Option<SavedSshCredentials>, String> {
    managed_host_repository::saved_connection(&open_db()?, id)
}


fn asset_key(resource_type: &str, item: &Value, _index: usize) -> String {
    if resource_type == "security_group" {
        if let Some(sg_id) = item.get("SecurityGroupId").and_then(Value::as_str).filter(|v| !v.is_empty()) {
            let region = item.get("_region_id").or_else(|| item.get("RegionId")).and_then(Value::as_str).filter(|v| !v.is_empty()).unwrap_or("global");
            return format!("{region}:{sg_id}");
        }
    }
    for key in ["InstanceId", "DBInstanceId", "KVStoreInstanceId", "SecurityGroupId", "AssetId", "SiteId", "DomainName", "Name", "BucketName", "Id", "id"] {
        if let Some(value) = item.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()) { return value.to_string(); }
        if let Some(value) = item.get(key).and_then(Value::as_i64) { return value.to_string(); }
    }
    let region = item.get("_region_id").or_else(|| item.get("RegionId")).and_then(Value::as_str).unwrap_or("global");
    let identity = item.get("PrivateIpAddress").or_else(|| item.get("PublicIpAddress")).or_else(|| item.get("ConnectionDomain")).or_else(|| item.get("Endpoint")).and_then(Value::as_str).filter(|v| !v.is_empty());
    if let Some(identity) = identity { return format!("{resource_type}:{region}:{identity}"); }
    let payload = serde_json::to_vec(item).unwrap_or_default();
    format!("{resource_type}:{region}:{:x}", Sha256::digest(payload))
}

fn resource_errors_retryable(errors: &[String]) -> bool {
    !errors.is_empty() && !errors.iter().any(|error| error.contains("部分地域未完成")) && errors.iter().all(|error| {
        let normalized = error.to_ascii_lowercase();
        normalized.contains("超时") || normalized.contains("网络") || normalized.contains("连接") || normalized.contains("请求失败") || normalized.contains("timeout") || normalized.contains("network") || normalized.contains("connection") || normalized.contains("429") || normalized.contains("502") || normalized.contains("503") || normalized.contains("504")
    })
}

async fn fetch_once_with_cancellation<Fut, C>(future: Fut, is_cancelled: &C) -> Result<ResourceResponse, String>
where
    Fut: Future<Output = ResourceResponse>,
    C: Fn() -> bool,
{
    if is_cancelled() { return Err("同步已取消".into()); }
    tokio::pin!(future);
    loop {
        tokio::select! {
            response = &mut future => return Ok(response),
            _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {
                if is_cancelled() { return Err("同步已取消".into()); }
            }
        }
    }
}

async fn fetch_resource_with_retry<F, Fut, C>(mut fetch: F, is_cancelled: C) -> Result<ResourceResponse, String>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = ResourceResponse>,
    C: Fn() -> bool,
{
    let mut response = fetch_once_with_cancellation(fetch(), &is_cancelled).await?;
    for delay in [250_u64, 750_u64] {
        if !response.items.is_empty() || response.errors.is_empty() || !resource_errors_retryable(&response.errors) { return Ok(response); }
        if is_cancelled() { return Err("同步已取消".into()); }
        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        response = fetch_once_with_cancellation(fetch(), &is_cancelled).await?;
    }
    if is_cancelled() { Err("同步已取消".into()) } else { Ok(response) }
}

#[cfg(test)]
mod asset_key_tests {
    use super::{asset_key, fetch_resource_with_retry, resource_errors_retryable, ResourceResponse};
    use serde_json::json;
    use std::sync::{atomic::{AtomicBool, Ordering}, Arc};

    #[test]
    fn does_not_depend_on_result_order_when_no_provider_id_exists() {
        let item = json!({"Name":"unnamed","_region_id":"cn-hz"});
        assert_eq!(asset_key("ecs", &item, 0), asset_key("ecs", &item, 99));
    }

    #[test]
    fn includes_region_and_connection_identity_for_fallback_keys() {
        assert_eq!(asset_key("ecs", &json!({"PublicIpAddress":"1.2.3.4","_region_id":"cn-hz"}), 0), "ecs:cn-hz:1.2.3.4");
    }

    #[test]
    fn retries_only_transient_resource_errors() {
        assert!(resource_errors_retryable(&["请求超时".into(), "HTTP 503".into()]));
        assert!(!resource_errors_retryable(&["AccessKey 凭据无效".into()]));
        assert!(!resource_errors_retryable(&["请求超时".into(), "权限不足".into()]));
    }

    #[tokio::test]
    async fn cancels_an_inflight_resource_request() {
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancel_for_check = cancelled.clone();
        let task = tokio::spawn(async move {
            fetch_resource_with_retry(
                || async {
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    ResourceResponse { resource_type: "ecs".into(), items: vec![], errors: vec![], fetched_at: 0 }
                },
                move || cancel_for_check.load(Ordering::Relaxed),
            ).await
        });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        cancelled.store(true, Ordering::Relaxed);
        let result = task.await.expect("取消测试任务应正常结束");
        assert_eq!(result.expect_err("请求应被取消"), "同步已取消");
    }
}


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();
    // 单实例插件需最先注册：快捷方式等二次启动时在首个实例内回调聚焦窗口，当前进程随即退出。
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            commands::desktop_shortcut::handle_second_instance(app, argv);
        }));
    }
    let builder = builder
        .manage(FrpProcessStore::default())
        .manage(SshTerminalStore { terminals: Mutex::new(HashMap::new()) })
        .manage(OssUploadSelectionStore { files: Mutex::new(HashMap::new()) })
        .manage(AssetSyncStore::default())
        .manage(CertificateRequestStore::default())
        .manage(DatabaseImportStore::default())
        .manage(core::ai::RequestStore::default())
        .manage(core::ai_transfer::ImportStore::default())
        .manage(SyncTransferStore::default())
        .manage(core::authenticator::vault::VaultStore::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());
    let mut builder = builder
        .manage(commands::app_lock::AppLockStore::default())
        .manage(commands::egress_monitor::EgressMonitorStore::default());
    #[cfg(mobile)]
    {
        builder = builder.manage(commands::monitoring::MonitoringStore::default());
        builder = builder.manage(commands::notes::NotesStore::default());
        builder = builder.manage(commands::speed_test::SpeedTestStore::default()).manage(commands::lan::LanStore::default());
        builder = builder.plugin(tauri_plugin_fs::init());
        builder = builder.plugin(tauri_plugin_cloudhub_keystore::init());
        builder = builder.plugin(tauri_plugin_barcode_scanner::init());
        builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    }
    #[cfg(desktop)]
    {
        if !core::paths::desktop_development() {
            builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
        }
        builder = builder.manage(commands::cloud_drive::DriveStore::default()).manage(commands::speed_test::SpeedTestStore::default()).manage(commands::lan::LanStore::default()).manage(commands::desktop_pet::PetStore::default()).manage(CodexRuntimeStore::default()).manage(commands::notes::NotesStore::default())
            .on_window_event(|window,event| {
                use tauri::Manager;
                use std::sync::atomic::Ordering;
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if window.label() == "main" && !commands::desktop_pet::wants_tray(window.app_handle()) && commands::cloud_drive::must_keep_running(window.app_handle()) {
                        api.prevent_close();
                        commands::cloud_drive::explain_exit(window.app_handle());
                        return;
                    }
                    if window.label() == "main" && commands::desktop_pet::wants_tray(window.app_handle()) {
                        if window.hide().is_ok() { api.prevent_close(); }
                    } else if window.label() == "main" {
                        if let Some(pet)=window.app_handle().get_webview_window("desktop-pet") { let _=pet.destroy(); }
                        if let Some(notice)=window.app_handle().get_webview_window("desktop-pet-alert") { let _=notice.destroy(); }
                    }
                }
                if matches!(event,tauri::WindowEvent::Destroyed) && window.label() == "main" {
                    window.state::<CodexRuntimeStore>().shutdown();
                    if let Ok(_tunnel) = commands::frp::gateway_tunnel::WRITER.lock() { let _ = commands::frp::gateway_tunnel::pause(window.app_handle()); }
                }
                let state=window.state::<core::authenticator::vault::VaultStore>();
                if matches!(event,tauri::WindowEvent::Destroyed) || matches!(event,tauri::WindowEvent::Focused(false)) && !state.dialog_active.load(Ordering::SeqCst) {
                    state.lock();
                }
            });
    }
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(tauri_plugin_cloudhub_mobile_updater::init());
    }
    let builder = builder.setup(|app| {
            #[cfg(desktop)]
            use tauri::Manager;
            #[cfg(desktop)]
            if app.get_webview_window("main").is_none() {
                let mut window_config = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|window| window.label == "main")
                    .ok_or_else(|| std::io::Error::other("未找到调试版主窗口配置"))?
                    .clone();
                // 携带 --open-app= 启动参数（桌面快捷方式直达）时把应用标识经主窗口 URL 传给前端。
                if let Some(open_app) = commands::desktop_shortcut::open_app_from_launch_args() {
                    window_config.url = tauri::WebviewUrl::App(format!("index.html?openApp={open_app}").into());
                }
                let mut main_builder = tauri::WebviewWindowBuilder::from_config(app, &window_config)?;
                if core::paths::desktop_development() {
                    let data_directory = app.path().app_local_data_dir()?.join("webview2-debug-profile");
                    main_builder = main_builder.data_directory(data_directory);
                }
                core::dialog_windows::attach(main_builder, app.handle().clone()).build()?;
            }
            #[cfg(mobile)]
            core::crypto::initialize_mobile_key_store(app).map_err(|message| std::io::Error::other(message))?;
            #[cfg(mobile)]
            {
                use tauri::Manager;
                if let Some(main) = app.get_webview_window("main") { main.show()?; }
                commands::monitoring::initialize_mobile_monitoring(app.handle());
            }
            if let Ok(conn) = open_db() {
                if core::network::initialize(&conn).is_err() { eprintln!("全局代理配置加载失败，将使用系统默认网络设置"); }
            }
            commands::egress_monitor::initialize_egress_monitor(app.handle());
            #[cfg(desktop)]
            {
                use tauri::Manager;
                use tauri::Listener;
                let startup_app = app.handle().clone();
                app.listen("startup-animation-finished", move |_| {
                    if let Some(main) = startup_app.get_webview_window("main") {
                        let _ = main.show();
                        let _ = main.set_focus();
                    }
                    if let Some(splash) = startup_app.get_webview_window("startup") { let _ = splash.close(); }
                });
                let startup_animation_enabled = open_db()
                    .ok()
                    .and_then(|db| core::repositories::preferences::list(&db).ok())
                    .and_then(|preferences| preferences.get("cloudhub-startup-animation").cloned())
                    .map_or(true, |value| value != "0");
                if startup_animation_enabled {
                    let splash = tauri::WebviewWindowBuilder::new(
                        app,
                        "startup",
                        tauri::WebviewUrl::App("index.html?startup=1".into()),
                    )
                    .title("云枢工具箱")
                    .inner_size(520.0, 320.0)
                    .resizable(false)
                    .decorations(false)
                    .always_on_top(true)
                    .center()
                    .build();
                    if splash.is_err() {
                        if let Some(main) = app.get_webview_window("main") { let _ = main.show(); }
                    }
                } else if let Some(main) = app.get_webview_window("main") {
                    main.show()?;
                }
                commands::desktop_pet::initialize(app.handle());
                commands::cloud_sync::initialize();
                commands::cloud_drive::initialize(app.handle().clone());
                if core::paths::desktop_development() {
                    if let Some(window) = app.get_webview_window("main") {
                        window.set_title("云枢工具箱 · 开发版 · 独立数据")?;
                    }
                }
                core::codex::remote_logs::initialize(&open_db().map_err(std::io::Error::other)?).map_err(std::io::Error::other)?;
                // Recover stale Claude routing before clients can send to a stopped service.
                // Keep the encrypted recovery record intact if a file cannot be restored.
                let _ = core::claude_gateway::recover();
                tauri::async_runtime::spawn(core::claude_desktop::resume());
                // Restore the previous Windows proxy if CloudHub exited unexpectedly.
                commands::http_debug_proxy::recover_abandoned();
                if !core::paths::desktop_development() {
                    let startup_app = app.handle().clone();
                    let provider_app=startup_app.clone();
                    tauri::async_runtime::spawn_blocking(move || commands::codex_providers::resume_gateways(provider_app));
                    tauri::async_runtime::spawn_blocking(move || commands::codex_gateway::auto_start(startup_app));
                }
                let store = app.state::<CodexRuntimeStore>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                        store.cleanup_expired();
                    }
                });
            }
            {
                use tauri::Manager;
                let store=app.state::<core::authenticator::vault::VaultStore>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                        if let Ok(mut guard)=store.session.lock() {
                            if guard.as_ref().is_some_and(|s|s.action.elapsed()>std::time::Duration::from_secs(300) || s.poll.elapsed()>std::time::Duration::from_secs(30)) {*guard=None;}
                        }
                    }
                });
            }
            Ok(())
        });
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        app_update_probe, app_update_info,
        app_data_path, list_app_data_directory, app_cache_summary, app_cache_clear,
        monitor_alerts_settings, monitor_alerts_snapshot, monitor_alerts_save_settings,
        monitor_alerts_check, monitor_alerts_ignore, monitor_alerts_clear_selected,
        pet_chat_services, pet_chat_lookup, pet_chat_history, pet_chat_calls, pet_activity_history,
        pet_chat_sessions, pet_chat_create_session, pet_chat_delete_session, pet_chat_clear_history,
        pet_chat_cancel, pet_agent_approve, pet_chat_read_document_bytes, pet_chat_stream,
        pet_mobile_chat_settings, pet_mobile_chat_save_settings,
        pet_mobile_voice_transcribe, pet_mobile_voice_synthesize,
        member_me, member_web_handoff, member_send_code, member_login, member_avatar, member_nickname, member_bio, member_logout, member_login_logs, member_messages, member_message, member_messages_read_all,
        query_ip_location, list_ip_locations, delete_ip_location, probe_egress_ips, probe_ip_channels, open_external_url,
        egress_monitor_snapshot, egress_monitor_update, egress_monitor_probe_now, egress_monitor_clear, ai_list_models, ai_provider_usage, ai_test_vision, ai_export_config, ai_prepare_import, ai_confirm_import, ai_cancel_import,
        ai_list_profiles, ai_reveal_key, ai_save_profile, ai_delete_profile, ai_preview, ai_run, ai_cancel,
        authenticator_reveal_secret, authenticator_status, authenticator_unlock, authenticator_lock, authenticator_list, authenticator_touch, authenticator_codes, authenticator_save, authenticator_remove, authenticator_advance, authenticator_copy, authenticator_prepare, authenticator_import, authenticator_cancel, authenticator_export,
        reveal_flow_token, list_flow_connections, save_flow_connection, delete_flow_connection, test_flow_connection, list_flow_groups, list_flow_pipelines, get_flow_pipeline_cache, list_flow_runs, get_flow_run, get_flow_latest_run, run_flow_pipeline, get_flow_job_steps, get_flow_job_log, get_flow_job_run_log,
        cloudflare_manage, list_accounts, save_account, delete_account, reveal_account_secret, import_accounts,
        list_local_assets, delete_local_asset, sync_cloud_assets, cancel_cloud_asset_sync, cloud_account_summary, esa_overview,
        list_account_balances, refresh_account_balance,
        list_api_logs, clear_api_logs, clear_operation_logs, list_domain_logs, query_whois,
        start_instance, stop_instance, reboot_instance, instance_status, rename_server, list_instance_disks,
        cvm_instance_action, cvm_instance_reboot, swas_instance_action, baidu_instance_action,
        volc_instance_action, ctyun_instance_action, oracle_instance_action, vultr_instance_action, vultr_instance_manage,
        list_aliyun_security_groups, authorize_aliyun_security_group_rule, modify_aliyun_security_group_rule, revoke_aliyun_security_group_rule,
        list_tencent_security_groups, authorize_tencent_security_group_rule, modify_tencent_security_group_rule, revoke_tencent_security_group_rule,
        list_baidu_security_groups, authorize_baidu_security_group_rule, modify_baidu_security_group_rule, revoke_baidu_security_group_rule,
        list_volc_security_groups, authorize_volc_security_group_rule, update_volc_security_group_rule, revoke_volc_security_group_rule,
        list_ctyun_security_groups, authorize_ctyun_security_group_rule, modify_ctyun_security_group_rule, revoke_ctyun_security_group_rule,
        list_oracle_security_groups, authorize_oracle_security_group_rule, modify_oracle_security_group_rule, revoke_oracle_security_group_rule,
        list_light_firewall_rules, create_light_firewall_rule, modify_light_firewall_rule, delete_light_firewall_rule, update_light_firewall_rule_description,
        list_vultr_firewall_rules, create_vultr_firewall_rule, delete_vultr_firewall_rule,
        list_dns_records, add_dns_record, update_dns_record, delete_dns_record, toggle_dns_record,
        list_oss_objects, read_oss_text_object, write_oss_text_object, get_oss_object_url, get_oss_acl, get_oss_cors, get_oss_cnames, create_oss_cname_token, bind_oss_cname, delete_oss_cname, set_oss_public_read, set_oss_cors,
        trash_list, trash_restore, trash_purge, trash_empty, trash_set_scrub_days, trash_scrub_now,
        speed_test_status, speed_test_start, speed_test_cancel, speed_test_history, speed_test_network_info,
        lan_interfaces, lan_status, lan_start, lan_cancel, lan_ledger, lan_annotate, lan_export, lan_delete_device, lan_clear_ledger, lan_probe_device,
        network_proxy_get, network_proxy_reveal_username, network_proxy_reveal_password, network_proxy_save, network_proxy_test, network_proxy_export,
        notes_snapshot, notes_save, notes_delete, notes_restore, notes_purge, notes_group_save, notes_group_delete,
        claude_provider_list, claude_provider_save, claude_provider_delete, claude_provider_switch, claude_provider_restore_backup, claude_provider_current_settings, claude_routing_models_save,
        list_rds_databases, list_rds_accounts, rds_connection_addresses, rds_storage_usage, list_redis_accounts,
        list_certificates, list_certificate_summaries, request_certificate, cancel_certificate_request, delete_certificate, get_certificate_material, get_certificate_preview, esa_certificate_context, esa_deploy_certificate,
        resolve_domain_nameservers,
        list_managed_hosts, save_managed_host, delete_managed_host, probe_managed_host, update_managed_host_proxy, rename_managed_host_group, delete_managed_host_group,
        reveal_ssh_password, reveal_managed_host_credential,
        list_panel_connections, reveal_panel_api_key, refresh_panel_connection, panel_temporary_login, open_panel_temporary_login, save_panel_connection, delete_panel_connection, update_panel_connection_order, update_panel_connection_remark, update_panel_connection_proxy,
        ssh_connect, ssh_test_connection, tcp_port_probe, ssh_read, ssh_disconnect, ssh_write, ssh_resize, ssh_list_files, ssh_read_text_file, ssh_write_text_file, ssh_make_directory, ssh_delete_path,
        get_sync_device_identity, list_sync_devices, revoke_sync_device, set_sync_device_share_scope, list_pending_sync_acknowledgements,
        create_sync_account_bundle, create_sync_delta_bundle, save_sync_delta_bundle_file, save_sync_acknowledgement_file, preview_sync_delta_bundle, apply_sync_delta_bundle, complete_sync_delta_push, acknowledge_sync_delta, send_sync_delta_ack_lan, start_sync_delta_receiver, send_sync_delta_bundle_lan, take_received_sync_delta, save_sync_account_bundle, preview_sync_account_bundle, import_sync_account_bundle, start_sync_transfer, start_sync_delta_transfer, cancel_sync_transfer, approve_sync_transfer, fetch_sync_transfer, confirm_sync_transfer_import, cancel_sync_transfer_import,
        cloud_sync_state, cloud_sync_save, cloud_sync_test, cloud_sync_upload, cloud_sync_download, cloud_sync_reveal_secret, cloud_sync_versions, cloud_sync_channels, cloud_sync_delete, cloud_sync_delete_version,
        list_client_preferences, save_client_preference,
        app_lock_status, app_lock_verify, app_lock_biometric_verify, mobile_trigger_haptic, app_lock_set_secret, app_lock_remove_secret, app_lock_set_config, app_lock_note_background, app_lock_lock_now,
        database_transfer_catalog, prepare_database_import, plan_database_import, confirm_database_import, cancel_database_import,
        dev_toolbox_aes_keys_list, dev_toolbox_aes_key_reveal, dev_toolbox_aes_key_save, dev_toolbox_aes_key_delete, dev_toolbox_aes_key_set_default, dev_toolbox_aes_transform, dev_toolbox_hash_digest, dev_toolbox_port_scan, dev_toolbox_ping_in_terminal, dev_toolbox_network_tool_in_terminal, dev_toolbox_lookup_site_ownership, dev_toolbox_check_tls_cert, dev_toolbox_read_clipboard_image,
    ]);
    #[cfg(desktop)]
    let builder = builder.manage(core::browser::runtime::BrowserState::default());
    #[cfg(desktop)]
    let builder = builder.invoke_handler(commands::desktop_pet::restricted(tauri::generate_handler![resolve_domain_nameservers,
        app_update_probe, app_update_info, commands::app_updates::desktop::app_update_check, commands::app_updates::desktop::app_update_install,
        ctyun_instance_action, list_ctyun_security_groups, authorize_ctyun_security_group_rule, modify_ctyun_security_group_rule, revoke_ctyun_security_group_rule,
        run_security_local_test,
        volc_instance_action, update_volc_security_group_rule, modify_aliyun_security_group_rule, modify_baidu_security_group_rule, modify_light_firewall_rule, modify_tencent_security_group_rule, list_volc_security_groups, authorize_volc_security_group_rule, revoke_volc_security_group_rule,
        commands::desktop_pet::pet_clear_selected,
        commands::desktop_pet::pet_create_desktop_html,
        commands::desktop_pet::pet_create_desktop_workbook,
        commands::desktop_pet::pet_chat_read_document,
        commands::desktop_pet::pet_chat_read_document_bytes,
        member_me, member_web_handoff, member_send_code, member_login, member_avatar, member_nickname, member_bio, member_logout, member_login_logs, member_messages, member_message, member_messages_read_all, member_save_identity_card_png,
        plan_database_import,
        commands::cloud_drive::cloud_drive_snapshot, commands::cloud_drive::cloud_drive_install,
        commands::cloud_drive::cloud_drive_alipan_begin, commands::cloud_drive::cloud_drive_alipan_finish, commands::cloud_drive::cloud_drive_alipan_cancel,
        commands::cloud_drive::cloud_drive_save, commands::cloud_drive::cloud_drive_remove,
        commands::cloud_drive::cloud_drive_probe, commands::cloud_drive::cloud_drive_list_buckets, commands::cloud_drive::cloud_drive_mount,
        commands::cloud_drive::cloud_drive_unmount, commands::cloud_drive::cloud_drive_open,
        commands::cloud_drive::cloud_drive_clear_recovery, commands::cloud_drive::cloud_drive_winfsp,
        commands::cloud_drive::cloud_drive_select_cache,
        commands::cloud_drive::cloud_drive_suspend, commands::cloud_drive::cloud_drive_credentials,
        commands::cloud_drive::cloud_drive_reveal_secret, commands::cloud_drive::cloud_drive_reveal_session_token,
        commands::cloud_drive::cloud_drive_prepare_import, commands::cloud_drive::cloud_drive_import_selected, commands::cloud_drive::cloud_drive_export_selected,
        commands::mail::mail_accounts, commands::mail::mail_save, commands::mail::mail_remove,
        commands::mail::mail_reveal_secret,
        commands::mail::mail_test, commands::mail::mail_folders, commands::mail::mail_list,
        commands::mail::mail_read, commands::mail::mail_attachment, commands::mail::mail_send,
        commands::mail::mail_prepare_import, commands::mail::mail_import_selected, commands::mail::mail_export_selected,
        query_domain_icp, query_ip_location, list_ip_locations, delete_ip_location, probe_egress_ips, probe_ip_channels, open_external_url,
        egress_monitor_snapshot, egress_monitor_update, egress_monitor_probe_now, egress_monitor_clear,
        lan_interfaces, lan_status, lan_start, lan_cancel, lan_ledger, lan_annotate, lan_export, lan_delete_device, lan_clear_ledger, lan_probe_device,
        speed_test_status, speed_test_start, speed_test_cancel, speed_test_history, speed_test_network_info,
        http_debug_proxy_intercepts, http_debug_proxy_configure_intercept, http_debug_proxy_intercept_detail, http_debug_proxy_resolve_intercept, http_debug_proxy_state, http_debug_proxy_start, http_debug_proxy_stop, http_debug_proxy_restore_system_proxy, http_debug_proxy_set_certificate, http_debug_proxy_certificates, http_debug_proxy_remove_certificate, http_debug_proxy_delete_application_certificate, http_debug_proxy_clear, http_debug_proxy_session, http_debug_proxy_export_session,
        commands::network::network_proxy_get, commands::network::network_proxy_reveal_username, commands::network::network_proxy_reveal_password, commands::network::network_proxy_save,
        commands::network::network_proxy_test, commands::network::network_proxy_detect, commands::network::network_proxy_export,
        commands::cloud_sync::cloud_sync_state, commands::cloud_sync::cloud_sync_save,
        commands::cloud_sync::cloud_sync_test, commands::cloud_sync::cloud_sync_upload,
        commands::cloud_sync::cloud_sync_download,
        commands::cloud_sync::cloud_sync_versions,
        commands::cloud_sync::cloud_sync_delete_version,
        commands::cloud_sync::cloud_sync_channels, commands::cloud_sync::cloud_sync_delete,
        commands::cloud_sync::cloud_sync_reveal_secret,
        commands::cloud_sync::cloud_sync_export_file, commands::cloud_sync::cloud_sync_import_prepare, commands::cloud_sync::cloud_sync_import_confirm,
        codex_config_source, codex_refresh_model_catalog, codex_diagnostics, claude_connection_diagnostics,
        antigravity_list_accounts, antigravity_add_account, antigravity_import_accounts, antigravity_import_file, antigravity_scan_local_db, antigravity_import_custom_db, antigravity_export_accounts_text, antigravity_export_accounts_file, antigravity_list_quota_refresh_logs, antigravity_save_account_proxy, antigravity_refresh_quota, antigravity_refresh_all, antigravity_save_metadata, antigravity_save_priorities, antigravity_save_project_id, antigravity_fetch_project_id, antigravity_save_tags, antigravity_read_local_device_profile, antigravity_device_storage_action, antigravity_save_device_profile, antigravity_warmup_account, antigravity_set_current, antigravity_switch_target, antigravity_reorder_accounts, antigravity_delete_accounts, antigravity_start_oauth, antigravity_submit_oauth_callback, antigravity_poll_oauth, antigravity_cancel_oauth,
        codex_provider_list, codex_provider_save, codex_provider_duplicate, codex_provider_remove, codex_provider_reveal_key,
        codex_provider_preview, codex_provider_apply, codex_provider_restore, codex_provider_models, codex_provider_probe, codex_provider_usage, codex_provider_import, codex_provider_export, codex_provider_logs, codex_provider_logs_clear,
        codex_history_list,codex_history_action,
        codex_provider_aggregate_list, codex_provider_aggregate_save, codex_provider_aggregate_remove,
        wsl_dashboard_update,
        wsl_dashboard_details,
        wsl_dashboard_network_info,
        wsl_dashboard_network_save,
        wsl_dashboard_network_topology,
        wsl_dashboard_config_get,
        wsl_dashboard_config_save,
        wsl_dashboard_runtime_info,
        wsl_dashboard_mirror_list,
        wsl_dashboard_mirror_install,
        claude_desktop_action,pi_config_action,claude_workspace_state,claude_workspace_action,claude_workspace_project,claude_skill_install,claude_session_preview,claude_launch_cli,claude_routing_state,claude_routing_save,claude_routing_activate,claude_routing_clear_logs,cloudflare_manage,claude_provider_action,claude_provider_probe,claude_provider_models,browser_snapshot,browser_reveal_proxy_password,browser_save,browser_set_deleted,browser_launch,browser_stop,browser_install_kernel,browser_cancel_install,browser_import_kernel,browser_uninstall_kernel,browser_remove,browser_move_group,browser_cookie_file,browser_cookie_list,browser_cookie_update,browser_profile_inspect,browser_local_storage_update,browser_check_proxy,pet_settings,pet_snapshot,pet_save_settings,pet_show,pet_hide,pet_layout,pet_resize_chat,pet_move,pet_open,pet_computer_action,pet_capture_open,pet_capture_bar,pet_capture_close,pet_take_screenshot,pet_screen_record_start,pet_screen_record_stop,pet_screen_record_status,pet_create_desktop_folders,pet_create_desktop_workbook,pet_shell_command,pet_snooze,pet_ignore,pet_check,pet_sprite,pet_regions,pet_notice,pet_dismiss,pet_chat_services,pet_chat_lookup,pet_chat_history,pet_chat_calls,pet_activity_history,pet_chat_clear_history,pet_chat_stream,pet_chat_cancel,pet_agent_approve,pet_agent_open_path,pet_chat_sessions,pet_chat_create_session,pet_chat_delete_session,pet_chat_read_image,pet_chat_read_document,pet_life_state,pet_life_action,pet_life_weather,pet_voice_status,pet_voice_transcribe,pet_voice_open_models_dir,pet_voice_download_model,pet_voice_cancel_model_download,pet_voice_intent,pet_voice_speak,pet_voice_continue,pet_voice_reveal_xfyun,notes_open,notes_snapshot,notes_save,notes_delete,notes_group_save,notes_group_delete,notes_reminder_complete,notes_reminder_dismiss,notes_reminder_snooze,wsl_dashboard_backup,wsl_dashboard_move,wsl_dashboard_select_move_location,wsl_dashboard_list,wsl_dashboard_control,wsl_dashboard_shutdown,wsl_dashboard_install,wsl_dashboard_clone,wsl_dashboard_import_rootfs,wsl_dashboard_logs_get,wsl_dashboard_logs_clear,wsl_dashboard_settings_get,wsl_dashboard_save_settings,wsl_dashboard_select_install_location,wsl_dashboard_select_rootfs_file,wsl_dashboard_online_list,wsl_dashboard_open_folder,wsl_dashboard_open_terminal,hardware_info_get,hardware_info_export_png,hardware_wifi_password_reveal,wechat_sessions_delete,wechat_sessions_detect,wechat_sessions_list,wechat_sessions_select,wechat_sessions_capture,wechat_sessions_launch,wechat_sessions_click_login,wechat_sessions_restore,wechat_plugin_status,wechat_plugin_select,wechat_plugin_launch,ai_list_models,ai_provider_usage,ai_test_vision,ai_read_image_file, ai_export_config,ai_prepare_import,ai_confirm_import,ai_cancel_import, ai_list_profiles, ai_reveal_key,ai_save_profile,ai_delete_profile,ai_preview,ai_run,ai_cancel, codex_tunnel_state, codex_tunnel_save, codex_tunnel_retry, confirm_baota_certificate_retry, list_baota_site_certificates, sync_baota_site_certificates, remove_baota_site_domain, import_baota_site_certificate, renew_baota_site_certificate, deploy_certificate_to_baota_site, resolve_baota_site_domain, prepare_certificate_import_text, prepare_certificate_import_files, select_certificate_import_files, confirm_certificate_import, cancel_certificate_import, codex_delete_instance, codex_gateway_configure, codex_gateway_log_detail, codex_gateway_logs, codex_gateway_clear_logs, codex_gateway_models,codex_gateway_state, codex_gateway_start, codex_gateway_stop, codex_gateway_copy_key, codex_gateway_reveal_key, codex_gateway_save_port, codex_gateway_set_auto_start, codex_gateway_save_pool, codex_gateway_set_allow_lan, codex_gateway_copy_share_config, codex_gateway_lan_interfaces, codex_wake_account, codex_test_account, codex_pelican_start, codex_pelican_active, codex_pelican_get, codex_pelican_cancel, codex_pelican_dismiss, codex_pelican_retry, codex_pelican_artifact, codex_pelican_browser, codex_pelican_history, codex_pelican_delete, codex_pelican_clear_all, codex_pelican_retention_get, codex_pelican_retention_set, codex_pelican_cleanup, codex_export_accounts_file, codex_export_accounts_text, codex_account_details, codex_account_events, codex_save_account_details, codex_account_secret, codex_open_default_cli, codex_launch_config, codex_bind_instance, codex_list_instances, codex_create_instance, codex_start_instance, codex_stop_instance, codex_start_login, codex_open_login_url, codex_copy_login_url, codex_poll_login, codex_cancel_login, codex_open_default, codex_get_state, codex_import_local, codex_import_file, codex_import_text, codex_save_metadata, codex_save_proxy, codex_save_proxies, codex_detect_proxies, codex_remote_logs, codex_remote_log_detail, codex_remote_logs_configure, codex_remote_logs_clear, codex_refresh_benefits, codex_consume_reset, codex_delete_account, codex_refresh_quota, codex_auth_metadata, codex_force_refresh, codex_prepare_switch, codex_close_default_processes, codex_confirm_switch, codex_restore_profile, authenticator_reveal_secret,authenticator_status, authenticator_unlock, authenticator_lock, authenticator_list, authenticator_touch, authenticator_codes, authenticator_save, authenticator_remove, authenticator_advance, authenticator_copy, authenticator_prepare, authenticator_import, authenticator_cancel, authenticator_export, select_frp_tls_file, get_frp_port_conflict, terminate_stale_frpc, get_frp_global_settings, reveal_frp_admin_password, reveal_frp_server_token, reveal_frp_server_panel_password, open_frp_server_panel, save_frp_global_settings, list_frp_servers, save_frp_server, delete_frp_server, list_frp_releases, install_frpc, apply_frp_profile, get_frpc_runtime, get_frpc_logs, get_frp_local_paths, open_frp_config_file, open_frp_install_directory, control_frpc, open_frpc_panel, reveal_flow_token, list_flow_connections, save_flow_connection, delete_flow_connection, test_flow_connection, list_flow_groups, list_flow_pipelines, get_flow_pipeline_cache, list_flow_runs, get_flow_run, get_flow_latest_run, run_flow_pipeline, get_flow_job_steps, get_flow_job_log, get_flow_job_run_log, list_accounts, save_account, delete_account, app_data_path, list_app_data_directory, app_exit, app_is_development, open_app_data_directory, app_cache_summary, app_cache_clear, database_transfer_catalog, export_database_file, list_database_backups, create_database_backup, download_database_backup, delete_database_backup, import_database_backup, prepare_database_backup_restore, import_database_file, prepare_database_import, confirm_database_import, cancel_database_import, list_client_preferences, save_client_preference, reveal_account_secret, cloud_account_summary, list_account_balances, refresh_account_balance, list_cloud_resources, sync_cloud_assets, cancel_cloud_asset_sync, verify_vultr_account, verify_ctyun_account, verify_huawei_account, verify_baidu_account, verify_ucloud_account, verify_qiniu_account, verify_qingcloud_account, verify_ksyun_account, verify_aws_account, verify_azure_account, verify_gcp_account, verify_jdcloud_account, esa_overview, list_local_assets, delete_local_asset, list_managed_hosts, save_managed_host, pick_ssh_private_key_file, list_managed_host_auth_logs, clear_managed_host_auth_logs, update_managed_host_proxy, rename_managed_host_group, delete_managed_host_group, delete_managed_host, probe_managed_host, export_managed_hosts_file, import_managed_hosts, reveal_panel_api_key, list_panel_connections, update_panel_connection_order, save_panel_connection, refresh_panel_connection, panel_temporary_login, open_panel_temporary_login, delete_panel_connection, update_panel_connection_remark, update_panel_connection_proxy, export_panel_connections_file, import_panel_connections, list_api_logs, clear_api_logs, clear_operation_logs, list_instance_disks, list_aliyun_security_groups, authorize_aliyun_security_group_rule, revoke_aliyun_security_group_rule, list_tencent_security_groups, authorize_tencent_security_group_rule, revoke_tencent_security_group_rule, list_baidu_security_groups, authorize_baidu_security_group_rule, revoke_baidu_security_group_rule, list_oracle_security_groups, authorize_oracle_security_group_rule, modify_oracle_security_group_rule, revoke_oracle_security_group_rule, list_light_firewall_rules, create_light_firewall_rule, delete_light_firewall_rule, update_light_firewall_rule_description, list_vultr_firewall_rules, create_vultr_firewall_rule, delete_vultr_firewall_rule, instance_status, reboot_instance, start_instance, stop_instance, vultr_instance_action, vultr_instance_manage, oracle_instance_action, cvm_instance_reboot, cvm_instance_action, baidu_instance_action, rename_server, swas_instance_action, list_dns_records, add_dns_record, update_dns_record, delete_dns_record, toggle_dns_record, list_domain_logs, query_whois, trash_list, trash_restore, trash_purge, trash_empty, trash_set_scrub_days, trash_scrub_now, claude_provider_list, claude_provider_save, claude_provider_delete, claude_provider_switch, claude_provider_restore_backup, claude_provider_current_settings, claude_routing_models_save, claude_provider_reveal, notes_open, notes_snapshot, notes_save, notes_delete, notes_restore, notes_purge, notes_group_save, notes_group_delete, notes_reminder_complete, notes_reminder_dismiss, notes_reminder_snooze, list_rds_databases, list_rds_accounts, rds_connection_addresses, rds_storage_usage, list_redis_accounts, list_oss_objects, read_oss_text_object, write_oss_text_object, select_oss_upload_file, stage_oss_upload_file, discard_oss_upload_selection, upload_oss_object, download_oss_object, download_oss_objects, get_oss_object_url, get_oss_acl, get_oss_cors, get_oss_cnames, create_oss_cname_token, bind_oss_cname, delete_oss_cname, set_oss_public_read, set_oss_cors, get_ssh_connection, reveal_ssh_password, reveal_managed_host_credential, delete_ssh_connection, get_rdp_connection, reveal_rdp_password, launch_rdp_connection, launch_managed_host_rdp, ssh_connect, ssh_test_connection, tcp_port_probe, ssh_list_files, ssh_read_text_file, ssh_write_text_file, ssh_upload_file, ssh_download_file, ssh_make_directory, ssh_delete_path, ssh_read, ssh_write, ssh_resize, ssh_disconnect, export_accounts, export_accounts_file, import_accounts, list_certificates, list_certificate_summaries, request_certificate, cancel_certificate_request, esa_certificate_context, esa_deploy_certificate, get_certificate_material, get_certificate_preview, export_certificate_domains, export_certificate_material, delete_certificate, preview_sync_config, get_sync_device_identity, list_sync_devices, revoke_sync_device, set_sync_device_share_scope, list_pending_sync_acknowledgements, save_sync_delta_bundle_file, save_sync_acknowledgement_file, send_sync_delta_ack_lan, send_sync_delta_bundle_lan, create_sync_account_bundle, create_sync_delta_bundle, save_sync_account_bundle, preview_sync_account_bundle, preview_sync_delta_bundle, apply_sync_delta_bundle, import_sync_account_bundle, start_sync_delta_receiver, start_sync_delta_transfer, start_sync_transfer, take_received_sync_delta, cancel_sync_transfer, approve_sync_transfer, fetch_sync_transfer, confirm_sync_transfer_import, cancel_sync_transfer_import, acknowledge_sync_delta, complete_sync_delta_push, windows_toolbox_open, windows_toolbox_scan_nul_files, windows_toolbox_delete_nul_files, windows_toolbox_credssp_status, windows_toolbox_credssp_apply, windows_toolbox_explorer_preferences, windows_toolbox_set_explorer_preference, windows_toolbox_monitor_brightness, windows_toolbox_set_monitor_brightness, windows_toolbox_turn_off_display, dev_toolbox_aes_keys_list, dev_toolbox_aes_key_reveal, dev_toolbox_aes_key_save, dev_toolbox_aes_key_delete, dev_toolbox_aes_key_set_default, dev_toolbox_aes_transform, dev_toolbox_hash_digest, dev_toolbox_rsa_keys_list, dev_toolbox_rsa_key_reveal, dev_toolbox_rsa_generate_keypair, dev_toolbox_rsa_key_save, dev_toolbox_rsa_key_delete, dev_toolbox_rsa_key_set_default, dev_toolbox_rsa_transform, dev_toolbox_rsa_verify, dev_toolbox_rsa_read_key_files, dev_toolbox_pepper_argon2_hash, dev_toolbox_pepper_argon2_verify, dev_toolbox_export_plain_json_file, dev_toolbox_port_scan, dev_toolbox_ping_in_terminal, dev_toolbox_network_tool_in_terminal, dev_toolbox_lookup_site_ownership, dev_toolbox_check_tls_cert, dev_toolbox_read_clipboard_image, app_lock_status, app_lock_verify, app_lock_set_secret, app_lock_remove_secret, app_lock_set_config, app_lock_note_background, app_lock_lock_now]));
    builder.build(tauri::generate_context!())
        .expect("error while building Tauri application")
        .run(|app, event| {
            #[cfg(desktop)]
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                if commands::cloud_drive::must_keep_running(app) {
                    api.prevent_exit();
                    commands::cloud_drive::explain_exit(app);
                }
            }
            #[cfg(desktop)]
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                commands::http_debug_proxy::shutdown();
                app.state::<core::browser::runtime::BrowserState>().shutdown();
                core::claude_gateway::shutdown();
            }
            #[cfg(mobile)]
            let _ = (app, event);
        });
}
