use std::time::Duration;

pub fn pcm16_wav(pcm: &[u8]) -> Vec<u8> {
    let data_len = pcm.len() as u32;
    let mut wav = Vec::with_capacity(44 + pcm.len());
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&16000u32.to_le_bytes());
    wav.extend_from_slice(&(16000u32 * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend_from_slice(pcm);
    wav
}

pub async fn transcribe(
    url: &str,
    key: &str,
    model: &str,
    wav: &[u8],
    timeout: Duration,
    mut observe: impl FnMut(serde_json::Value) + Send,
) -> Result<String, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err("云端识别地址为空".into());
    }
    if !url.starts_with("https://") {
        return Err("云端识别地址必须为 https".into());
    }
    if model.trim().is_empty() {
        return Err("云端识别模型未填写".into());
    }
    let boundary = format!("CloudHubVoice{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::with_capacity(wav.len() + 512);
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    body.extend_from_slice(wav);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{}\r\n--{boundary}--\r\n", model.trim()).as_bytes());
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "云端识别网络客户端不可用")?;
    let mut response = client
        .post(url)
        .bearer_auth(key)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .timeout(timeout)
        .body(body)
        .send()
        .await
        .map_err(|_| "云端识别请求失败，请检查网络".to_string())?;
    let http_status = response.status();
    observe(serde_json::json!({"httpStatus":http_status.as_u16()}));
    let mut response_bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "云端识别响应读取失败".to_string())?
    {
        if chunk.len() > (256 * 1024usize).saturating_sub(response_bytes.len()) {
            return Err("云端识别响应过大".into());
        }
        response_bytes.extend_from_slice(&chunk);
    }
    let parsed = serde_json::from_slice::<serde_json::Value>(&response_bytes);
    observe(
        serde_json::json!({"httpStatus":http_status.as_u16(),"body":parsed.as_ref().ok().cloned().unwrap_or_else(|| serde_json::json!({"说明":"非JSON响应","receivedBytes":response_bytes.len()}))}),
    );
    if !http_status.is_success() {
        return Err(format!("云端识别返回错误状态：{}", http_status.as_u16()));
    }
    let json = parsed.map_err(|_| "云端识别响应非 JSON".to_string())?;
    // MiniMax 等服务商把业务错误包在 HTTP 200 的 base_resp 里（如密钥无效、欠费），必须显式检查。
    if let Some(base) = json.get("base_resp") {
        let code = base
            .get("status_code")
            .and_then(|value| value.as_i64())
            .unwrap_or(0);
        if code != 0 {
            return Err(format!("服务商返回错误 {code}"));
        }
    }
    let text = json
        .get("text")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    // 空文本 = 服务端判定无清晰语音（噪声段），由调用方静默回落本地识别，不算错误。
    Ok(text)
}

use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::sync::OnceLock;
const MAX_RESPONSE: usize = 16 * 1024 * 1024;

pub fn mimo_endpoint(base: &str) -> Option<reqwest::Url> {
    let mut url = reqwest::Url::parse(base).ok()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(
            url.host_str()?,
            "api.xiaomimimo.com"
                | "token-plan-cn.xiaomimimo.com"
                | "token-plan-sgp.xiaomimimo.com"
                | "token-plan-ams.xiaomimimo.com"
        )
    {
        return None;
    }
    url.set_path("/v1/chat/completions");
    Some(url)
}

pub fn mimo_request_body(voice: &str, text: &str) -> serde_json::Value {
    serde_json::json!({
        "model": "mimo-v2.5-tts",
        "messages": [{"role": "assistant", "content": text}],
        "audio": {"format": "wav", "voice": voice},
        "stream": false,
    })
}

pub async fn synthesize_mimo(
    url: reqwest::Url,
    key: &str,
    request: &serde_json::Value,
    mut observe: impl FnMut(serde_json::Value) + Send,
) -> Result<Vec<u8>, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, reqwest::Error>> = OnceLock::new();
    let client = CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(12))
                .build()
        })
        .as_ref()
        .map_err(|_| "小米 MiMo 网络客户端不可用")?;
    let mut response = client
        .post(url)
        .bearer_auth(key)
        .json(request)
        .send()
        .await
        .map_err(|_| "无法连接小米 MiMo，请检查网络后重试")?;
    let status = response.status();
    observe(serde_json::json!({"httpStatus":status.as_u16()}));
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "读取小米 MiMo 音频失败")?
    {
        if chunk.len() > MAX_RESPONSE - body.len() {
            return Err("小米 MiMo 返回的音频过长".into());
        }
        body.extend_from_slice(&chunk);
    }
    let mut response_json = serde_json::from_slice::<serde_json::Value>(&body)
        .unwrap_or_else(|_| serde_json::json!({"说明":"响应不是JSON","receivedBytes":body.len()}));
    if let Some(choices) = response_json
        .get_mut("choices")
        .and_then(serde_json::Value::as_array_mut)
    {
        for choice in choices {
            if let Some(audio) = choice
                .pointer_mut("/message/audio")
                .and_then(serde_json::Value::as_object_mut)
            {
                if let Some(data) = audio.remove("data") {
                    audio.insert("data".into(), serde_json::json!({"说明":"音频数据不保存","encodedCharacters":data.as_str().map(str::len)}));
                }
            }
        }
    }
    observe(serde_json::json!({"httpStatus":status.as_u16(),"body":response_json}));
    if !status.is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => "小米 MiMo 拒绝请求，请检查 API Key 和账户权限",
            402 => "小米 MiMo 账户额度不足，请检查账户",
            429 => "小米 MiMo 请求过于频繁，请稍后重试",
            _ => "小米 MiMo 合成失败，请稍后重试",
        }
        .into());
    }
    mimo_audio(&body).ok_or_else(|| "小米 MiMo 返回的音频无效".into())
}

pub fn mimo_audio(body: &[u8]) -> Option<Vec<u8>> {
    let response: serde_json::Value = serde_json::from_slice(body).ok()?;
    let data = response
        .pointer("/choices/0/message/audio/data")?
        .as_str()?;
    let wave = STANDARD.decode(data).ok()?;
    if wave.get(..4) != Some(b"RIFF") || wave.get(8..12) != Some(b"WAVE") {
        return None;
    }
    let declared_size = u32::from_le_bytes(wave.get(4..8)?.try_into().ok()?) as usize;
    if declared_size.checked_add(8)? > wave.len() {
        return None;
    }
    Some(wave)
}
