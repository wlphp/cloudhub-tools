use super::{
    activity, chat_attachment_text, chat_caller, chat_calls, chat_error, chat_history,
    chat_image_allowed, open_db, ChatAttachmentInput, ChatGuard, PetChatTraceStep,
};
use crate::core::{
    ai::{self, PetRequestTrace, RequestStore, DEFAULT_PET_CHAT_PROMPT},
    ai_images::{self, ImageInput},
    error::PlatformResult,
    pet_agent::{self, AgentConfig, HistoryTurn},
    repositories::{ai as profiles, preferences},
};
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, Emitter, Manager, State, WebviewWindow};

const SETTINGS_KEY: &str = "mobile-pet-chat-v1";

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct MobileChatSettings {
    chat_prompt: String,
    harness_trace_enabled: bool,
    appearance: Option<String>,
    pub(super) voice: super::mobile_voice::MobileVoiceSettings,
}

pub(super) fn settings() -> Result<MobileChatSettings, String> {
    let values = preferences::list(&open_db()?)?;
    values.get(SETTINGS_KEY).map_or_else(
        || Ok(MobileChatSettings::default()),
        |value| serde_json::from_str(value).map_err(|_| "无法读取聊天设置".into()),
    )
}

#[tauri::command]
pub fn pet_mobile_chat_settings(window: WebviewWindow) -> PlatformResult<MobileChatSettings> {
    chat_caller(&window)?;
    settings().map_err(chat_error)
}

#[tauri::command]
pub fn pet_mobile_chat_save_settings(
    window: WebviewWindow,
    mut input: MobileChatSettings,
) -> PlatformResult<()> {
    chat_caller(&window)?;
    input.chat_prompt = input.chat_prompt.trim().to_owned();
    if input.chat_prompt.chars().count() > 2000 {
        return Err(chat_error("聊天提示词不能超过 2,000 字符".into()));
    }
    validate_text(&input.chat_prompt, "").map_err(chat_error)?;
    input.voice.validate().map_err(chat_error)?;
    if input
        .appearance
        .as_deref()
        .is_some_and(|name| !matches!(name, "alpaca" | "dog" | "penguin" | "fish" | "human"))
    {
        return Err(chat_error("小小驼形象无效".into()));
    }
    super::save_json(SETTINGS_KEY, &input).map_err(chat_error)
}

pub(super) fn validate_text(text: &str, key: &str) -> Result<(), String> {
    if (!key.is_empty() && text.contains(key)) || ai::preview(text)?.removed_lines > 0 {
        return Err("内容包含疑似凭据，请移除后重试".into());
    }
    Ok(())
}

#[derive(Clone, Serialize)]
pub struct MobileChatEvent {
    text: &'static str,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    step: Option<PetChatTraceStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    approval: Option<crate::core::pet_agent::approval::ApprovalRequest>,
}

#[tauri::command]
pub async fn pet_chat_stream(
    window: WebviewWindow,
    store: State<'_, RequestStore>,
    request_id: String,
    session_id: Option<String>,
    profile_id: String,
    revision: i64,
    model: Option<String>,
    message: String,
    image: Option<ImageInput>,
    attachment: Option<ChatAttachmentInput>,
    compact_context: bool,
    limit_response: bool,
    on_delta: Channel<MobileChatEvent>,
) -> PlatformResult<chat_history::Record> {
    let result = async {
        chat_caller(&window)?;
        if uuid::Uuid::parse_str(&request_id).is_err() {
            return Err("聊天请求标识无效".into());
        }
        let id = format!("pet:{request_id}");
        let (sender, mut cancelled) = tokio::sync::watch::channel(false);
        store.begin(&id, &profile_id, sender)?;
        let _guard = ChatGuard { store: &store, id };
        let (mut profile, key) = profiles::load(&open_db()?, &profile_id)?;
        if profile.updated_at != revision || !profile.enabled {
            return Err("AI 服务配置已变化，请重新打开聊天".into());
        }
        if limit_response { profile.max_output_tokens = profile.max_output_tokens.min(1024); }
        if let Some(model) = model.filter(|model| *model != profile.model) {
            if !profile.models.contains(&model) {
                return Err("所选模型不在渠道配置中".into());
            }
            profile.vision_status = if profile.vision_models.contains(&model) { "supported".into() } else { "unknown".into() };
            profile.model = model;
        }
        if message.trim().is_empty() || message.chars().count() > 2000 {
            return Err("请输入 1 至 2,000 字符的聊天消息".into());
        }
        validate_text(&message, &key)?;
        let current = if let Some(item) = &attachment {
            if item.name.trim().is_empty() || item.name.chars().count() > 180
                || item.name.chars().any(char::is_control) || item.name.contains(['/', '\\'])
                || item.text.trim().is_empty() || item.text.chars().count() > 24_000
            {
                return Err("附件名称或内容无效".into());
            }
            validate_text(&item.name, &key)?;
            validate_text(&item.text, &key)?;
            format!("{message}{}", chat_attachment_text(&item.name, &item.text))
        } else {
            message.clone()
        };
        let image = if let Some(image) = image {
            chat_image_allowed(if profile.supports_vision(&profile.model) { "supported" } else { "unknown" }, image.reviewed)?;
            Some(tauri::async_runtime::spawn_blocking(move || ai_images::normalize(&image.data_url))
                .await.map_err(|_| "处理图片失败")??)
        } else { None };
        let session_id = chat_history::normalize_session_id(session_id.as_deref());
        let history_session = session_id.clone();
        let history_profile = profile_id.clone();
        let mut recent = tauri::async_runtime::spawn_blocking(move ||
            chat_history::recent(&history_session, &history_profile, revision)
        ).await.map_err(|_| "无法读取聊天上下文")??;
        if compact_context { recent.truncate(3); }
        let mut history = Vec::new();
        let mut bytes = current.len();
        for turn in recent {
            let attachment = turn.attachment.map(|item| chat_attachment_text(&item.name, &item.text));
            let user = format!("{}{}", turn.user, attachment.as_deref().unwrap_or(""));
            if bytes + user.len() + turn.reply.len() > 32_000 { break; }
            validate_text(&user, &key)?;
            validate_text(&turn.reply, &key)?;
            bytes += user.len() + turn.reply.len();
            history.push(HistoryTurn { user, assistant: turn.reply });
        }
        history.reverse();
        let chat_settings = settings()?;
        let prompt = chat_settings.chat_prompt;
        let prompt = if prompt.is_empty() { DEFAULT_PET_CHAT_PROMPT } else { &prompt };
        validate_text(prompt, &key)?;
        let config = AgentConfig {
            max_steps: 8,
            max_context_chars: 32_000,
            max_tool_result_chars: 8_000,
            custom_prompt: prompt.into(),
            pet_label: match chat_settings.appearance.as_deref() {
                Some("dog") => "小狗（柯基）",
                Some("penguin") => "企鹅",
                Some("fish") => "大鱼（DeepSeek）",
                Some("human") => "小人（语音助手）",
                _ => "小小驼",
            }.into(),
            ..AgentConfig::default()
        };
        let send = |id, tool: &str, title: &str, state: &str, status: String, detail, output, scope| {
            let _ = on_delta.send(MobileChatEvent {
                text: "",
                status,
                step: Some(PetChatTraceStep { id, tool: tool.into(), title: title.into(), state: state.into(), detail, output, scope }),
                approval: None,
            });
        };
        let send_status = |status: &str, state: &str| send(0, "model", "请求聊天模型", state, status.into(), None, None, None);
        let mut tool_start = None;
        let mut tool_state = "running";
        let mut active_tool = String::from("cloudhub_lookup");
        let progress = |phase: &str, index: usize| {
            let id = index + 1;
            if let Some(tool) = phase.strip_prefix("tool:await_approval:") {
                active_tool = tool.to_owned();
                let title = pet_agent::tools::tool_display_title(tool);
                tool_state = "running";
                send(id, tool, title, tool_state, format!("等待批准：{title}"), None, None, None);
            } else if let Some(tool) = phase.strip_prefix("tool:start:") {
                active_tool = tool.to_owned();
                let title = pet_agent::tools::tool_display_title(tool);
                tool_start = Some(std::time::Instant::now());
                tool_state = "running";
                send(id, tool, title, tool_state, format!("正在{title}…"), None, None, None);
            } else if let Some(rest) = phase.strip_prefix("tool:done:") {
                let (tool, detail) = rest.split_once(':').unwrap_or((active_tool.as_str(), rest));
                let title = pet_agent::tools::tool_display_title(tool);
                let failed = detail.starts_with("执行失败：");
                tool_state = if failed { "failed" } else { "completed" };
                if let Some(started) = tool_start.take() {
                    if tool != "cloudhub_open_security_group_port" {
                        activity::record(window.app_handle(), activity::Kind::Operation, started, title, if failed { "失败" } else { "成功" }, None);
                    }
                }
                let detail = validate_text(detail, &key).is_ok().then(|| detail.to_owned());
                send(id, tool, title, tool_state, "正在整理执行结果…".into(), detail, None, None);
            } else if let Some(rest) = phase.strip_prefix("tool:output:") {
                let (tool, output) = rest.split_once(':').unwrap_or((active_tool.as_str(), rest));
                let title = pet_agent::tools::tool_display_title(tool);
                if validate_text(output, &key).is_ok() {
                    send(id, tool, title, tool_state, "正在整理执行结果…".into(), None, Some(output.to_owned()), None);
                }
            } else if let Some(scope) = phase.strip_prefix("tool:scope:") {
                let title = pet_agent::tools::tool_display_title(&active_tool);
                send(id, &active_tool, title, tool_state, "正在整理查询结果…".into(), None, None, Some(scope.to_owned()));
            }
        };
        let on_approval = |approval: crate::core::pet_agent::approval::ApprovalRequest| {
            let status = format!("等待批准：{}", approval.title);
            let _ = on_delta.send(MobileChatEvent {
                text: "",
                status,
                step: None,
                approval: Some(approval),
            });
        };
        chat_caller(&window)?;
        send_status("正在请求模型…", "running");
        let started_at = chrono::Utc::now().timestamp_millis();
        let started = std::time::Instant::now();
        let mut trace = PetRequestTrace::default();
        let (reply, outcome) = tokio::select! {
            biased;
            _ = cancelled.changed() => (Err("聊天已停止".into()), "cancelled"),
            result = pet_agent::run_turn(Some(window.app_handle()), &profile, &key, &history, &current, image.as_ref(), &config, progress, |_| {}, on_approval, Some(&mut trace)) => {
                let outcome = if result.is_ok() { "success" } else { "failed" };
                (result, outcome)
            },
        };
        if trace.request.is_some() {
            trace.request_body = None;
            trace.response_body = None;
            let record = chat_calls::Record {
                id: request_id, started_at, duration_ms: started.elapsed().as_millis() as u64,
                outcome: outcome.into(), trace,
            };
            if matches!(tauri::async_runtime::spawn_blocking(move || chat_calls::append(&record)).await, Ok(Ok(()))) {
                let _ = window.emit_to(window.label(), "pet-chat-calls-changed", ());
            }
        }
        if reply.is_err() { send_status("模型请求结束", "failed"); }
        let result = reply?;
        chat_caller(&window)?;
        if *cancelled.borrow() { return Err("聊天已停止".into()); }
        let turn = chat_history::Turn {
            user: message, reply: result.reply, image: image.map(|item| item.data_url),
            attachment: attachment.map(|item| chat_history::Attachment { name: item.name, text: item.text }),
            artifacts: Vec::new(), tool_summary: result.tool_summary,
        };
        let saved = tauri::async_runtime::spawn_blocking(move ||
            chat_history::append(&session_id, &profile_id, revision, "", turn)
        ).await.map_err(|_| "无法保存聊天记录")??;
        send_status("模型回复已保存", "completed");
        Ok(saved)
    }.await;
    result.map_err(chat_error)
}
