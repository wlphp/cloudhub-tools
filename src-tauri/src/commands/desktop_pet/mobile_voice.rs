use super::{activity, chat_caller, chat_error, mobile_chat, open_db};
use crate::core::{error::PlatformResult, pet_speech, repositories::ai};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};

const MAX_PCM_BYTES: usize = 60 * 16_000 * 2;
const MAX_SPEECH_CHARS: usize = 500;

#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct MobileVoiceSettings {
    pub(super) asr_profile_id: String,
    pub(super) asr_model: String,
    pub(super) asr_path: String,
    pub(super) tts_profile_id: String,
    pub(super) tts_voice: String,
    pub(super) speak: bool,
    pub(super) auto_send: bool,
}

impl Default for MobileVoiceSettings {
    fn default() -> Self {
        Self {
            asr_profile_id: String::new(),
            asr_model: "whisper-1".into(),
            asr_path: String::new(),
            tts_profile_id: String::new(),
            tts_voice: "冰糖".into(),
            speak: false,
            auto_send: false,
        }
    }
}

impl MobileVoiceSettings {
    pub(super) fn validate(&self) -> Result<(), String> {
        for id in [&self.asr_profile_id, &self.tts_profile_id] {
            if !id.is_empty() && uuid::Uuid::parse_str(id).is_err() {
                return Err("语音服务渠道无效".into());
            }
        }
        if self.asr_model.trim().is_empty()
            || self.asr_model.len() > 160
            || self.asr_model.chars().any(char::is_control)
        {
            return Err("语音识别模型无效".into());
        }
        if !self.asr_path.is_empty()
            && (!self.asr_path.starts_with('/')
                || self.asr_path.starts_with("//")
                || self.asr_path.len() > 250
                || self.asr_path.contains(['?', '#', '\\'])
                || self.asr_path.chars().any(char::is_control))
        {
            return Err("识别路径应为同一服务地址下的路径，例如 /v1/speech_to_text".into());
        }
        if !matches!(self.tts_voice.as_str(), "冰糖" | "茉莉") {
            return Err("不支持所选 MiMo 音色".into());
        }
        Ok(())
    }
}

fn load_profile(id: &str) -> Result<(ai::Profile, zeroize::Zeroizing<String>), String> {
    if id.is_empty() {
        return Err("请先在小小驼的语音设置中选择服务渠道".into());
    }
    let (profile, key) = ai::load(&open_db()?, id).map_err(|_| "无法读取语音服务渠道")?;
    if !profile.enabled || key.is_empty() {
        return Err("请启用语音服务渠道并配置 API 密钥".into());
    }
    Ok((profile, key))
}

fn asr_url(base: &str, path: &str, allow_http: bool) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(base.trim()).map_err(|_| "语音服务地址无效")?;
    if (url.scheme() != "https" && !(url.scheme() == "http" && allow_http))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("语音识别服务需要有效的 HTTPS 地址（或开启允许 HTTP 选项）".into());
    }
    let endpoint = if path.is_empty() {
        let trimmed = url.path().trim_end_matches('/');
        if trimmed.ends_with("/v1") || trimmed.ends_with("/v1beta") {
            format!("{trimmed}/audio/transcriptions")
        } else {
            format!("{trimmed}/v1/audio/transcriptions")
        }
    } else {
        path.to_owned()
    };
    url.set_path(&endpoint);
    Ok(url)
}

#[tauri::command]
pub async fn pet_mobile_voice_transcribe(
    window: WebviewWindow,
    audio: String,
) -> PlatformResult<Option<String>> {
    chat_caller(&window)?;
    let started = std::time::Instant::now();
    let result = async {
        if audio.len() > (MAX_PCM_BYTES + 2) / 3 * 4 {
            return Err("录音超过 60 秒".into());
        }
        let pcm = STANDARD.decode(audio).map_err(|_| "录音格式无效")?;
        if pcm.is_empty() || pcm.len() % 2 != 0 || pcm.len() > MAX_PCM_BYTES {
            return Err("录音为空或长度无效".into());
        }
        let voice = mobile_chat::settings()?.voice;
        voice.validate()?;
        let (profile, key) = load_profile(&voice.asr_profile_id)?;
        let url = asr_url(&profile.base_url, &voice.asr_path, profile.allow_loopback_http)?;
        let wav = pet_speech::pcm16_wav(&pcm);
        let transcript = pet_speech::transcribe(
            url.as_str(),
            key.as_str(),
            &voice.asr_model,
            &wav,
            std::time::Duration::from_secs(15),
            |_| {},
        )
        .await?;
        chat_caller(&window)?;
        mobile_chat::validate_text(&transcript, key.as_str())?;
        if transcript.chars().count() > 2_000 {
            return Err("识别文本过长，请分段录音".into());
        }
        Ok((!transcript.is_empty()).then_some(transcript))
    }
    .await;
    activity::record(
        window.app_handle(),
        activity::Kind::Voice,
        started,
        "云端语音识别",
        if result.is_ok() { "成功" } else { "失败" },
        None,
    );
    result.map_err(chat_error)
}

#[tauri::command]
pub async fn pet_mobile_voice_synthesize(
    window: WebviewWindow,
    text: String,
    preset: Option<String>,
) -> PlatformResult<String> {
    chat_caller(&window)?;
    let started = std::time::Instant::now();
    let result = async {
        let text = text.trim();
        if text.is_empty() || text.chars().count() > MAX_SPEECH_CHARS {
            return Err("单段播报需要 1 至 500 字符".into());
        }
        let voice = mobile_chat::settings()?.voice;
        let (profile, key) = load_profile(&voice.tts_profile_id)?;
        let url =
            pet_speech::mimo_endpoint(&profile.base_url).ok_or("请选择可用的小米 MiMo 渠道")?;
        mobile_chat::validate_text(text, key.as_str())?;
        let preset = preset.as_deref().unwrap_or(&voice.tts_voice);
        if !matches!(preset, "冰糖" | "茉莉") {
            return Err("不支持所选 MiMo 音色".into());
        }
        let body = pet_speech::mimo_request_body(preset, text);
        let wave = pet_speech::synthesize_mimo(url, key.as_str(), &body, |_| {}).await?;
        chat_caller(&window)?;
        Ok(STANDARD.encode(wave))
    }
    .await;
    activity::record(
        window.app_handle(),
        activity::Kind::Tts,
        started,
        "MiMo 语音播报",
        if result.is_ok() { "成功" } else { "失败" },
        None,
    );
    result.map_err(chat_error)
}
