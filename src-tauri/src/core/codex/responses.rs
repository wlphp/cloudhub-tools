//! Responses protocol validation. Function tools are forwarded to the model;
//! this module never invokes tools or interprets their arguments as commands.
use serde_json::{json, Value};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::Cursor;

const INVALID: &str = "Responses 请求参数无效";

fn string<'a>(value: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    value.get(key).and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= max).ok_or_else(|| INVALID.into())
}
fn image_part(part: &Value) -> Result<Value, String> {
    const ERROR: &str = "图片输入无效，请使用不超过2MB、1600像素的PNG、JPEG或WebP内嵌图片";
    if part.get("file_id").is_some() { return Err(ERROR.into()); }
    let url = string(part, "image_url", 2_800_000)?;
    let (header, encoded) = url.split_once(',').ok_or(ERROR)?;
    let format = match header {
        "data:image/png;base64" => image::ImageFormat::Png,
        "data:image/jpeg;base64" => image::ImageFormat::Jpeg,
        "data:image/webp;base64" => image::ImageFormat::WebP,
        _ => return Err(ERROR.into()),
    };
    let bytes = STANDARD.decode(encoded).map_err(|_| ERROR)?;
    if bytes.len() > 2_097_152 { return Err(ERROR.into()); }
    let reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| ERROR)?;
    if reader.format() != Some(format) { return Err(ERROR.into()); }
    let (width, height) = reader.into_dimensions().map_err(|_| ERROR)?;
    if width == 0 || height == 0 || width > 1600 || height > 1600 { return Err(ERROR.into()); }
    if part.get("detail").is_some_and(|v| !matches!(v.as_str(), Some("auto" | "low" | "high"))) {
        return Err(ERROR.into());
    }
    Ok(part.clone())
}

fn text_parts(value: &Value, role: &str) -> Result<Value, String> {
    let assistant = role == "assistant";
    if let Some(text) = value.as_str() {
        return Ok(json!([{"type":if assistant {"output_text"} else {"input_text"},"text":text}]));
    }
    let parts = value.as_array().filter(|v| v.len() <= 200).ok_or("消息内容格式无效")?;
    let mut result = Vec::new();
    for part in parts {
        match part.get("type").and_then(Value::as_str) {
            Some("input_image") => {
                if role != "user" { return Err("图片仅允许用于用户消息".into()); }
                result.push(image_part(part)?);
            }
            Some("text" | "input_text" | "output_text") => {
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    result.push(json!({"type":if assistant {"output_text"} else {"input_text"},"text":text}));
                } else {
                    result.push(part.clone());
                }
            }
            _ => result.push(part.clone()),
        }
    }
    Ok(Value::Array(result))
}

pub fn normalize(bytes: &[u8]) -> Result<(Value, bool), String> {
    let mut body: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    // Codex 客户端附带的遥测/关联元数据不参与模型请求语义，不应转发给供应商。
    if let Some(object) = body.as_object_mut() { object.remove("client_metadata"); }
    if !super::gateway::model_valid(string(&body, "model", 100)?) { return Err("模型 ID 无效".into()); }
    if body.get("store").is_some_and(|v| v != &json!(false)) {
        return Err("本网关不支持服务端会话存储，请传递完整历史并设置 store=false".into());
    }
    let stream = match body.get("stream") { None => false, Some(v) => v.as_bool().ok_or(INVALID)? };
    if let Some(reasoning) = body.get_mut("reasoning").and_then(Value::as_object_mut) {
        // Codex 客户端扩展字段，不属于上游 Responses reasoning 参数。
        reasoning.remove("context");
    }
    if body.get("text").is_some_and(Value::is_string) {
        body.as_object_mut().ok_or(INVALID)?.remove("text");
    }
    let input = body.get("input").ok_or(INVALID)?;
    if input.as_str().is_some_and(str::is_empty) { return Err("输入不能为空".into()); }
    let rows = if input.is_string() { vec![json!({"role":"user","content":input})] }
        else { input.as_array().filter(|v| !v.is_empty() && v.len() <= 2000).ok_or("输入消息数量无效")?.clone() };
    let mut normalized = Vec::new();
    for mut row in rows {
        match row.get("type").and_then(Value::as_str) {
            // Codex 客户端把首条用户消息直接写成顶层 input_text 条目，
            // 官方 Responses 允许这种简写，部分上游只接受 message 形态。
            Some("input_text") | Some("text") => {
                if let Some(text) = row.get("text").and_then(Value::as_str) {
                    row = json!({"role":"user","content":[{"type":"input_text","text":text}]});
                }
            }
            Some("output_text") | Some("refusal") => {
                if let Some(text) = row.get("text").and_then(Value::as_str) {
                    row = json!({"role":"assistant","content":[{"type":"output_text","text":text}]});
                }
            }
            None | Some("message") => {
                let role = string(&row, "role", 16)?;
                if !matches!(role, "user" | "assistant" | "system" | "developer") { return Err("消息角色无效".into()); }
                let content = text_parts(row.get("content").ok_or(INVALID)?, role)?;
                row = json!({"role":role,"content":content});
            }
            Some("function_call") | Some("function_call_output") | Some("custom_tool_call") | Some("custom_tool_call_output") | Some("reasoning") => {
                if let Some(obj) = row.as_object_mut() { obj.remove("status"); }
            }
            Some("additional_tools") => {
                // Codex 扩展元数据，不是模型对话内容；仅在其为数组时忽略。
                if !row.get("additional_tools").is_none_or(Value::is_array) {
                    return Err("Responses additional_tools 格式无效".into());
                }
                continue;
            }
            Some(_) => {}
        }
        normalized.push(row);
    }
    body["input"] = Value::Array(normalized);
    body["stream"] = json!(true);
    body["store"] = json!(false);
    let object = body.as_object_mut().ok_or(INVALID)?;
    object.entry("instructions").or_insert(json!(""));
    object.entry("tools").or_insert(json!([]));
    object.entry("parallel_tool_calls").or_insert(json!(true));
    Ok((body, stream))
}

pub fn prepare_chatgpt(body: &mut Value) -> Result<(), String> {
    let object = body.as_object_mut().ok_or(INVALID)?;
    for field in ["max_output_tokens", "temperature", "top_p", "metadata", "truncation"] { object.remove(field); }
    // The subscription endpoint takes string tool_choice. Preserve a forced
    // function exactly by restricting its definitions before requiring a call.
    if object.get("tool_choice").is_some_and(Value::is_object) {
        if let Some(name) = object["tool_choice"].get("name").and_then(Value::as_str).map(str::to_string) {
            let tools = object.get_mut("tools").and_then(Value::as_array_mut).ok_or(INVALID)?;
            tools.retain(|tool| tool.get("name").and_then(Value::as_str) == Some(name.as_str()));
            if tools.len() != 1 { return Err("工具选择参数无效".into()); }
            object.insert("tool_choice".into(), json!("required"));
        }
    }
    let include = object.entry("include").or_insert(json!([])).as_array_mut().ok_or(INVALID)?;
    if !include.iter().any(|v| v.as_str() == Some("reasoning.encrypted_content")) { include.push(json!("reasoning.encrypted_content")); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vision_input_survives_normalization_and_subscription_adaptation() {
        let (image, _) = crate::core::ai_images::challenge().unwrap();
        let part = json!({"type":"input_image","image_url":image.data_url,"detail":"high"});
        let (mut value, _) = normalize_value(json!({"model":"gpt-test","input":[{"role":"user","content":[{"type":"input_text","text":"Read colors"},part.clone()]}]})).unwrap();
        prepare_chatgpt(&mut value).unwrap();
        assert_eq!(value["input"][0]["content"][1], part);
        let mut detail = super::super::gateway_controls::CallDetail::default();
        let logged = detail.sanitize(&value).to_string();
        assert!(!logged.contains(&image.base64));
        assert!(logged.contains("图片内容已隐藏"));
    }
    #[test]
    fn invalid_images_and_non_user_images_are_rejected_without_echoing_data() {
        let (image, _) = crate::core::ai_images::challenge().unwrap();
        for part in [
            json!({"type":"input_image","image_url":"https://private.test/image"}),
            json!({"type":"input_image","image_url":"data:image/jpeg;base64,test-only-private"}),
            json!({"type":"input_image","image_url":image.data_url,"detail":"invalid"}),
            json!({"type":"input_image","image_url":image.data_url,"file_id":"private"}),
            json!({"type":"input_image","image_url":image.data_url.replace("image/jpeg", "image/png")}),
        ] {
            let error = normalize_value(json!({"model":"gpt-test","input":[{"role":"user","content":[part]}]})).unwrap_err();
            assert!(!error.contains("private"));
            assert!(!error.contains(&image.base64));
        }
        for role in ["assistant", "system", "developer"] {
            assert!(normalize_value(json!({"model":"gpt-test","input":[{"role":role,"content":[{"type":"input_image","image_url":image.data_url}]}]})).is_err());
        }
    }
    fn normalize_value(value: Value) -> Result<(Value, bool), String> { normalize(value.to_string().as_bytes()) }
    #[test]
    fn codex_client_metadata_is_dropped_but_unknown_fields_pass_through() {
        let marker = "private-client-correlation-marker";
        let (value, _) = normalize_value(json!({
            "model":"gpt-test",
            "input":"hello",
            "client_metadata":{"session_id":marker,"installation_id":"private-install-marker"},
            "reasoning":{"context":"all_turns","effort":"medium","summary":"detailed"},
            "text":"plain text format",
            "extra_passthrough_field":true
        })).unwrap();
        assert!(value.get("client_metadata").is_none());
        assert!(value.get("reasoning").unwrap().get("context").is_none());
        assert!(value.get("text").is_none());
        assert_eq!(value["extra_passthrough_field"], true);
        assert!(!value.to_string().contains(marker));
    }
    #[test]
    fn codex_additional_tools_metadata_is_ignored_but_not_forwarded() {
        let (value, _) = normalize_value(json!({
            "model":"gpt-test",
            "input":[{"type":"additional_tools","additional_tools":[{"name":"local_search"}]}]
        })).unwrap();
        assert!(value["input"].as_array().unwrap().is_empty());
        assert!(!value.to_string().contains("additional_tools"));
        assert!(normalize_value(json!({"model":"gpt-test","input":[{"type":"additional_tools","additional_tools":"invalid"}]})).is_err());
    }

    #[test]
    fn codex_style_top_level_input_text_becomes_a_user_message() {
        // Codex 客户端首条消息使用顶层 input_text 条目，必须能规范成用户消息。
        let (value, _) = normalize_value(json!({"model":"gpt-test","input":[{"type":"input_text","text":"hello"}]})).unwrap();
        assert_eq!(value["input"][0]["role"],"user");
        assert_eq!(value["input"][0]["content"][0]["type"],"input_text");
        assert_eq!(value["input"][0]["content"][0]["text"],"hello");
        let (value, _) = normalize_value(json!({"model":"gpt-test","input":[{"type":"text","text":"hello"}]})).unwrap();
        assert_eq!(value["input"][0]["role"],"user");
        // 新型或扩展顶层输入条目原样透传给上游。
        let (value, _) = normalize_value(json!({"model":"gpt-test","input":[{"type":"computer_call","call_id":"c1"}]})).unwrap();
        assert_eq!(value["input"][0]["type"],"computer_call");
    }
    fn tool() -> Value { json!({"type":"function","name":"read_file","description":"Test only","parameters":{"type":"object","properties":{"path":{"type":"string"}}},"strict":false}) }
    #[test]
    fn claude_controls_and_tools_survive_and_subscription_body_is_adapted() {
        let (mut value, stream) = normalize_value(json!({"model":"gpt-test","input":"hi","stream":true,"max_output_tokens":64000,"temperature":1,"top_p":0.9,"tools":[tool()],"tool_choice":{"type":"function","name":"read_file"},"parallel_tool_calls":false,"reasoning":{"effort":"high","summary":"auto"},"text":{"format":{"type":"text"}},"prompt_cache_key":"test-only-session"})).unwrap();
        assert!(stream);
        assert_eq!(value["tools"][0], tool());
        assert_eq!(value["reasoning"]["summary"], "auto");
        prepare_chatgpt(&mut value).unwrap();
        assert_eq!(value["tool_choice"], "required");
        assert_eq!(value["parallel_tool_calls"], false);
        assert_eq!(value["include"], json!(["reasoning.encrypted_content"]));
        assert!(value.get("max_output_tokens").is_none());
        assert!(value.get("temperature").is_none());
        assert!(value.get("top_p").is_none());
    }
    #[test]
    fn full_parallel_tool_history_preserves_ids_outputs_and_encrypted_reasoning() {
        let history = json!([
            {"role":"user","content":"Read two test files"},
            {"type":"reasoning","id":"reasoning-test","encrypted_content":"test-only-opaque","summary":[{"type":"summary_text","text":"Checking"}]},
            {"type":"function_call","call_id":"call-test-1","name":"read_file","arguments":"{\"path\":\"one.test\"}"},
            {"type":"function_call","call_id":"call-test-2","name":"read_file","arguments":"{\"path\":\"two.test\"}"},
            {"type":"function_call_output","call_id":"call-test-2","output":"second test output"},
            {"type":"function_call_output","call_id":"call-test-1","output":"first test output"}
        ]);
        let (value, _) = normalize_value(json!({"model":"gpt-test","tools":[tool()],"input":history})).unwrap();
        assert_eq!(value["input"].as_array().unwrap()[1..], history.as_array().unwrap()[1..]);
    }
    #[test]
    fn builtin_tools_and_store_constraints_behave_without_echoing_sensitive_values() {
        let (value, _) = normalize_value(json!({"model":"gpt-test","input":"hi","tools":[{"type":"computer_use_preview"}]})).unwrap();
        assert_eq!(value["tools"][0]["type"], "computer_use_preview");
        for extra in [json!({"store":true}),json!({"base_url":"http://test-only-untrusted","store":true})] {
            let mut value=json!({"model":"gpt-test","input":"hi"});
            value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            let error=normalize_value(value).unwrap_err();
            assert!(!error.contains("test-only-untrusted"));
        }
    }

    #[test]
    fn codex_namespace_custom_and_web_search_tools_and_custom_calls_survive() {
        let custom_tool = json!({
            "type":"custom",
            "name":"apply_patch",
            "description":"Apply freeform patch",
            "format":{"type":"grammar","syntax":"lark","definition":"start: \"ok\""}
        });
        let namespace_tool = json!({
            "type":"namespace",
            "name":"message_user",
            "description":"Ask the user",
            "tools":[
                {"type":"function","name":"request_user_input","description":"Prompt user","strict":false,"parameters":{"type":"object","properties":{}}}
            ]
        });
        let web_search = json!({"type":"web_search","external_web_access":true,"search_context_size":"medium"});
        let tool_search = json!({"type":"tool_search","execution":"client"});
        let history = json!([
            {"role":"user","content":"hi"},
            {"type":"custom_tool_call","id":"ctc_1","status":"completed","call_id":"call_ctc_1","name":"apply_patch","input":"patch text"},
            {"type":"custom_tool_call_output","id":"ctco_1","call_id":"call_ctc_1","output":"ok"},
            {"type":"function_call","id":"fc_1","status":"completed","call_id":"call_fc_1","name":"request_user_input","namespace":"message_user","arguments":"{}"},
            {"type":"function_call_output","id":"fco_1","call_id":"call_fc_1","output":"done"}
        ]);
        let (mut value, _) = normalize_value(json!({
            "model":"gpt-5.6-luna",
            "tools":[tool(), custom_tool.clone(), namespace_tool.clone(), web_search.clone(), tool_search],
            "tool_choice":{"type":"custom","name":"apply_patch"},
            "input":history
        })).unwrap();
        assert_eq!(value["tools"][1], custom_tool);
        assert_eq!(value["tools"][2], namespace_tool);
        assert_eq!(value["tools"][3], web_search);
        assert_eq!(value["input"][1]["type"], "custom_tool_call");
        assert!(value["input"][1].get("status").is_none());
        assert_eq!(value["input"][2]["type"], "custom_tool_call_output");
        assert_eq!(value["input"][3]["namespace"], "message_user");
        prepare_chatgpt(&mut value).unwrap();
        assert_eq!(value["tool_choice"], "required");
        assert_eq!(value["tools"].as_array().unwrap().len(), 1);
        assert_eq!(value["tools"][0]["name"], "apply_patch");
    }
}
