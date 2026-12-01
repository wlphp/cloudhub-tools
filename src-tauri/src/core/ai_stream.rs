use serde_json::{json, Value};

#[derive(Default)]
struct OpenAiToolCallAcc {
    id: String,
    name: String,
    arguments: String,
}

enum ClaudeBlockAcc {
    Text(String),
    ToolUse {
        id: String,
        name: String,
        input_json: String,
    },
    Other,
}

/// Bounded SSE framing. No partial model text is sent to the UI before validation.
pub struct Collector {
    protocol: String,
    allow_tools: bool,
    buffer: Vec<u8>,
    data: Vec<String>,
    data_bytes: usize,
    pub finished: bool,
    text: String,
    reason: Option<String>,
    input: Option<u64>,
    output: Option<u64>,
    response: Option<Value>,
    events: usize,
    openai_tool_calls: Vec<OpenAiToolCallAcc>,
    claude_blocks: Vec<ClaudeBlockAcc>,
    gemini_parts: Vec<Value>,
}
impl Collector {
    pub fn new(protocol: &str) -> Self {
        Self::with_tools(protocol, false)
    }
    /// 允许在流式响应中接收工具调用（仅用于桌宠 Agent 循环，非工具任务禁止开启）。
    pub fn new_with_tools(protocol: &str) -> Self {
        Self::with_tools(protocol, true)
    }
    fn with_tools(protocol: &str, allow_tools: bool) -> Self {
        Self {
            protocol: protocol.into(),
            allow_tools,
            buffer: vec![],
            data: vec![],
            data_bytes: 0,
            finished: false,
            text: String::new(),
            reason: None,
            input: None,
            output: None,
            response: None,
            events: 0,
            openai_tool_calls: Vec::new(),
            claude_blocks: Vec::new(),
            gemini_parts: Vec::new(),
        }
    }
    /// 已累积的模型文本：调用方据此把新增部分透出给增量回调（未完成前仅供展示侧使用）。
    pub fn text_len(&self) -> usize {
        self.text.len()
    }
    pub fn text(&self) -> &str {
        &self.text
    }
    pub fn push(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.buffer.extend_from_slice(bytes);
        if self.buffer.len() > 524_288 {
            return Err("AI流式事件超过大小限制".into());
        }
        let mut consumed = 0;
        let mut lines = Vec::new();
        for (index, byte) in self.buffer.iter().enumerate() {
            if *byte == b'\n' {
                let line = std::str::from_utf8(&self.buffer[consumed..index])
                    .map_err(|_| "AI流式文本编码无效")?
                    .trim_end_matches('\r')
                    .to_string();
                lines.push(line);
                consumed = index + 1;
            }
        }
        self.buffer.drain(..consumed);
        for line in lines {
            if self.finished {
                break;
            }
            self.line(&line)?;
        }
        Ok(())
    }
    fn line(&mut self, line: &str) -> Result<(), String> {
        if line.is_empty() {
            if self.data.is_empty() {
                return Ok(());
            }
            let data = self.data.join("\n");
            self.data.clear();
            self.data_bytes = 0;
            self.event(&data)?;
        } else if let Some(data) = line.strip_prefix("data:") {
            let data = data.strip_prefix(' ').unwrap_or(data);
            self.data_bytes += data.len();
            if self.data_bytes > 524_288 || self.data.len() >= 128 {
                return Err("AI流式事件超过大小限制".into());
            }
            self.data.push(data.into());
        }
        Ok(())
    }
    fn append(&mut self, text: &str) -> Result<(), String> {
        if self.text.len() + text.len() > 524_288 {
            return Err("AI流式结果超过大小限制".into());
        }
        self.text.push_str(text);
        Ok(())
    }
    fn event(&mut self, data: &str) -> Result<(), String> {
        self.events += 1;
        if self.events > 20_000 {
            return Err("AI流式事件数量超过限制".into());
        }
        if data == "[DONE]" {
            let valid_reason = if self.allow_tools {
                matches!(self.reason.as_deref(), Some("stop" | "tool_calls" | "length") | None)
                    && (!self.text.is_empty() || !self.openai_tool_calls.is_empty() || self.reason.is_some())
            } else {
                self.reason.as_deref() == Some("stop")
            };
            if self.protocol != "openai_chat" || !valid_reason {
                return Err("AI流式响应未完整结束".into());
            }
            self.finished = true;
            return Ok(());
        }
        let value: Value = serde_json::from_str(data).map_err(|_| "AI流式事件格式无效")?;
        if value.get("error").is_some_and(|v| !v.is_null()) {
            return Err("AI流式服务返回错误，请重试".into());
        }
        match self.protocol.as_str() {
            "openai_chat" => {
                if let Some(usage) = value.get("usage") {
                    self.input = usage
                        .get("prompt_tokens")
                        .and_then(Value::as_u64)
                        .or(self.input);
                    self.output = usage
                        .get("completion_tokens")
                        .and_then(Value::as_u64)
                        .or(self.output);
                }
                if let Some(choice) = value.pointer("/choices/0") {
                    if choice
                        .pointer("/delta/refusal")
                        .is_some_and(|v| !v.is_null() && v.as_str() != Some(""))
                    {
                        return Err("AI流式响应包含拒绝或未授权工具".into());
                    }
                    if let Some(tool_calls) = choice.pointer("/delta/tool_calls").and_then(Value::as_array) {
                        if !self.allow_tools {
                            return Err("AI流式响应包含拒绝或未授权工具".into());
                        }
                        for call in tool_calls {
                            let idx = call.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                            if idx >= 64 {
                                return Err("AI流式工具调用数量超过限制".into());
                            }
                            while self.openai_tool_calls.len() <= idx {
                                self.openai_tool_calls.push(OpenAiToolCallAcc::default());
                            }
                            let acc = &mut self.openai_tool_calls[idx];
                            if let Some(id) = call.get("id").and_then(Value::as_str) {
                                if !id.is_empty() {
                                    acc.id = id.into();
                                }
                            }
                            if let Some(name) = call.pointer("/function/name").and_then(Value::as_str) {
                                acc.name.push_str(name);
                            }
                            if let Some(args) = call.pointer("/function/arguments").and_then(Value::as_str) {
                                if acc.arguments.len() + args.len() > 262_144 {
                                    return Err("AI流式工具参数超过大小限制".into());
                                }
                                acc.arguments.push_str(args);
                            }
                        }
                    } else if choice.pointer("/delta/function_call").is_some_and(|v| !v.is_null()) {
                        return Err("AI流式响应包含拒绝或未授权工具".into());
                    }
                    if let Some(text) = choice.pointer("/delta/content").and_then(Value::as_str) {
                        self.append(text)?;
                    }
                    if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
                        let ok = if self.allow_tools {
                            matches!(reason, "stop" | "tool_calls" | "length")
                        } else {
                            reason == "stop"
                        };
                        if !ok {
                            return Err("AI流式响应未完整结束".into());
                        }
                        self.reason = Some(reason.into());
                    }
                }
            }
            "openai_responses" => match value
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
            {
                "response.output_text.delta" => {
                    if let Some(text) = value.get("delta").and_then(Value::as_str) {
                        self.append(text)?;
                    }
                }
                "response.completed" => {
                    let response = value.get("response").ok_or("AI流式完成事件无效")?;
                    if response.get("status").and_then(Value::as_str) != Some("completed") {
                        return Err("AI流式响应未完整结束".into());
                    }
                    self.response = Some(response.clone());
                    self.finished = true;
                }
                "response.output_item.added" => {
                    let item_type = value.pointer("/item/type").and_then(Value::as_str);
                    let allowed = match item_type {
                        Some("message" | "reasoning") | None => true,
                        Some("function_call") => self.allow_tools,
                        _ => false,
                    };
                    if !allowed {
                        return Err("AI流式响应包含拒绝或未授权工具".into());
                    }
                }
                "response.refusal.delta" | "response.failed" | "response.incomplete" | "error" => {
                    return Err("AI流式服务返回错误，请重试".into())
                }
                _ => {}
            },
            "claude" => match value
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
            {
                "message_start" => {
                    self.input = value
                        .pointer("/message/usage/input_tokens")
                        .and_then(Value::as_u64);
                }
                "content_block_start" => {
                    let idx = value.get("index").and_then(Value::as_u64).unwrap_or(self.claude_blocks.len() as u64) as usize;
                    if idx >= 128 {
                        return Err("AI流式内容块数量超过限制".into());
                    }
                    while self.claude_blocks.len() <= idx {
                        self.claude_blocks.push(ClaudeBlockAcc::Other);
                    }
                    match value.pointer("/content_block/type").and_then(Value::as_str) {
                        Some("text") => {
                            let initial = value
                                .pointer("/content_block/text")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            if !initial.is_empty() {
                                self.append(initial)?;
                            }
                            self.claude_blocks[idx] = ClaudeBlockAcc::Text(initial.into());
                        }
                        Some("tool_use") if self.allow_tools => {
                            let id = value
                                .pointer("/content_block/id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let name = value
                                .pointer("/content_block/name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            self.claude_blocks[idx] = ClaudeBlockAcc::ToolUse {
                                id,
                                name,
                                input_json: String::new(),
                            };
                        }
                        Some("thinking") | Some("redacted_thinking") => {
                            self.claude_blocks[idx] = ClaudeBlockAcc::Other;
                        }
                        _ => return Err("AI流式响应包含拒绝或未授权工具".into()),
                    }
                }
                "content_block_delta" => {
                    let idx = value.get("index").and_then(Value::as_u64).map(|i| i as usize);
                    match value.pointer("/delta/type").and_then(Value::as_str) {
                        Some("text_delta") => {
                            if let Some(text) = value.pointer("/delta/text").and_then(Value::as_str) {
                                self.append(text)?;
                                if let Some(ClaudeBlockAcc::Text(buf)) = idx.and_then(|i| self.claude_blocks.get_mut(i)) {
                                    buf.push_str(text);
                                }
                            }
                        }
                        Some("input_json_delta") if self.allow_tools => {
                            if let Some(partial) = value.pointer("/delta/partial_json").and_then(Value::as_str) {
                                if let Some(ClaudeBlockAcc::ToolUse { input_json, .. }) = idx.and_then(|i| self.claude_blocks.get_mut(i)) {
                                    if input_json.len() + partial.len() > 262_144 {
                                        return Err("AI流式工具参数超过大小限制".into());
                                    }
                                    input_json.push_str(partial);
                                }
                            }
                        }
                        Some("thinking_delta") | Some("signature_delta") => {}
                        _ => return Err("AI流式响应包含拒绝或未授权工具".into()),
                    }
                }
                "message_delta" => {
                    self.reason = value
                        .pointer("/delta/stop_reason")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    self.output = value
                        .pointer("/usage/output_tokens")
                        .and_then(Value::as_u64)
                        .or(self.output);
                }
                "message_stop" => {
                    let ok = if self.allow_tools {
                        matches!(self.reason.as_deref(), Some("end_turn" | "tool_use" | "max_tokens"))
                    } else {
                        self.reason.as_deref() == Some("end_turn")
                    };
                    if !ok {
                        return Err("AI流式响应未完整结束".into());
                    }
                    self.finished = true;
                }
                "error" => return Err("AI流式服务返回错误，请重试".into()),
                _ => {}
            },
            "gemini" => {
                if let Some(parts) = value
                    .pointer("/candidates/0/content/parts")
                    .and_then(Value::as_array)
                {
                    for part in parts {
                        if part.get("functionCall").is_some() {
                            if !self.allow_tools {
                                return Err("AI流式响应包含拒绝或未授权工具".into());
                            }
                            self.gemini_parts.push(part.clone());
                            continue;
                        }
                        if let Some(text) = part.get("text").and_then(Value::as_str) {
                            self.append(text)?;
                            self.gemini_parts.push(json!({"text": text}));
                        }
                    }
                }
                self.input = value
                    .pointer("/usageMetadata/promptTokenCount")
                    .and_then(Value::as_u64)
                    .or(self.input);
                self.output = value
                    .pointer("/usageMetadata/candidatesTokenCount")
                    .and_then(Value::as_u64)
                    .or(self.output);
                if let Some(reason) = value
                    .pointer("/candidates/0/finishReason")
                    .and_then(Value::as_str)
                {
                    let ok = if self.allow_tools {
                        matches!(reason, "STOP" | "MAX_TOKENS")
                    } else {
                        reason == "STOP"
                    };
                    if !ok {
                        return Err("AI流式响应未完整结束".into());
                    }
                    self.reason = Some(reason.into());
                    self.finished = true;
                }
            }
            _ => return Err("AI协议无效".into()),
        }
        Ok(())
    }
    pub fn finish(self) -> Result<Value, String> {
        let implicitly_finished = self.allow_tools
            && self.protocol == "openai_chat"
            && self.reason.is_some();
        if !self.finished && !implicitly_finished {
            return Err("AI流式响应未完整结束".into());
        }
        Ok(match self.protocol.as_str() {
            "openai_chat" => {
                let finish_reason = self.reason.unwrap_or_else(|| {
                    if self.openai_tool_calls.is_empty() { "stop" } else { "tool_calls" }.into()
                });
                let content_val = if self.text.is_empty() && !self.openai_tool_calls.is_empty() {
                    Value::Null
                } else {
                    json!(self.text)
                };
                let mut message = json!({"role": "assistant", "content": content_val});
                if !self.openai_tool_calls.is_empty() {
                    let calls: Vec<Value> = self
                        .openai_tool_calls
                        .into_iter()
                        .enumerate()
                        .filter(|(_, call)| !call.name.is_empty())
                        .map(|(i, call)| {
                            let id = if call.id.is_empty() { format!("call_{i}") } else { call.id };
                            let args = if call.arguments.trim().is_empty() { "{}".into() } else { call.arguments };
                            json!({
                                "id": id,
                                "type": "function",
                                "function": {"name": call.name, "arguments": args}
                            })
                        })
                        .collect();
                    if !calls.is_empty() {
                        message["tool_calls"] = Value::Array(calls);
                    }
                }
                json!({"choices":[{"finish_reason":finish_reason,"message":message}],"usage":{"prompt_tokens":self.input,"completion_tokens":self.output}})
            }
            "openai_responses" => self.response.ok_or("AI流式完成事件无效")?,
            "claude" => {
                let stop_reason = self.reason.unwrap_or_else(|| "end_turn".into());
                let content = if self.allow_tools && !self.claude_blocks.is_empty() {
                    let mut blocks = Vec::new();
                    for block in self.claude_blocks {
                        match block {
                            ClaudeBlockAcc::Text(t) if !t.is_empty() => {
                                blocks.push(json!({"type": "text", "text": t}));
                            }
                            ClaudeBlockAcc::ToolUse { id, name, input_json } if !name.is_empty() => {
                                let input: Value = if input_json.trim().is_empty() {
                                    json!({})
                                } else {
                                    serde_json::from_str(&input_json).unwrap_or_else(|_| json!({}))
                                };
                                blocks.push(json!({"type": "tool_use", "id": id, "name": name, "input": input}));
                            }
                            _ => {}
                        }
                    }
                    blocks
                } else {
                    vec![json!({"type":"text","text":self.text})]
                };
                json!({"stop_reason":stop_reason,"content":content,"usage":{"input_tokens":self.input,"output_tokens":self.output}})
            }
            "gemini" => {
                let finish_reason = self.reason.unwrap_or_else(|| "STOP".into());
                let parts = if self.allow_tools && !self.gemini_parts.is_empty() {
                    self.gemini_parts
                } else {
                    vec![json!({"text":self.text})]
                };
                json!({"candidates":[{"finishReason":finish_reason,"content":{"parts":parts}}],"usageMetadata":{"promptTokenCount":self.input,"candidatesTokenCount":self.output}})
            }
            _ => return Err("AI协议无效".into()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn utf8_boundaries_and_required_terminal_markers() {
        let content = "{\"summary\":\"连接正常😀\"}";
        let event = format!(
            "data: {}\r\n\r\ndata: {}\r\n\r\ndata: [DONE]\r\n\r\n",
            json!({"choices":[{"delta":{"content":content}}]}),
            json!({"choices":[{"delta":{},"finish_reason":"stop"}]})
        );
        let mut collector = Collector::new("openai_chat");
        for byte in event.as_bytes() {
            collector.push(&[*byte]).unwrap();
        }
        let value = collector.finish().unwrap();
        assert_eq!(
            value
                .pointer("/choices/0/message/content")
                .and_then(Value::as_str),
            Some(content)
        );
        let mut cut = Collector::new("openai_chat");
        cut.push(
            format!(
                "data: {}\n\n",
                json!({"choices":[{"delta":{"content":content}}]})
            )
            .as_bytes(),
        )
        .unwrap();
        assert!(cut.finish().is_err());
    }
    #[test]
    fn claude_gemini_and_responses_completion() {
        let text = "{\"summary\":\"正常\"}";
        let cases = [
            (
                "claude",
                vec![
                    json!({"type":"message_start","message":{"usage":{"input_tokens":2}}}),
                    json!({"type":"content_block_start","content_block":{"type":"text","text":""}}),
                    json!({"type":"content_block_delta","delta":{"type":"text_delta","text":text}}),
                    json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}),
                    json!({"type":"message_stop"}),
                ],
            ),
            (
                "gemini",
                vec![
                    json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":text}]}}]}),
                ],
            ),
            (
                "openai_responses",
                vec![
                    json!({"type":"response.output_text.delta","delta":text}),
                    json!({"type":"response.completed","response":{"status":"completed","output":[{"content":[{"type":"output_text","text":text}]}]}}),
                ],
            ),
        ];
        for (protocol, events) in cases {
            let mut collector = Collector::new(protocol);
            for event in events {
                collector
                    .push(format!("event: event\ndata: {event}\n\n").as_bytes())
                    .unwrap();
            }
            assert!(collector.finish().is_ok());
        }
    }
    #[test]
    fn rejects_tool_invocations_and_malformed_events() {
        for (protocol, event) in [
            (
                "claude",
                json!({"type":"content_block_start","content_block":{"type":"tool_use"}}),
            ),
            (
                "gemini",
                json!({"candidates":[{"content":{"parts":[{"functionCall":{}}]}}]}),
            ),
            (
                "openai_chat",
                json!({"choices":[{"delta":{"tool_calls":[]}}]}),
            ),
        ] {
            let mut collector = Collector::new(protocol);
            assert!(collector
                .push(format!("data: {event}\n\n").as_bytes())
                .is_err());
        }
        assert!(Collector::new("claude")
            .push(b"data: not-json\n\n")
            .is_err());
    }
    #[test]
    fn collects_streaming_tool_calls_when_enabled() {
        let mut openai = Collector::new_with_tools("openai_chat");
        for event in [
            json!({"choices":[{"delta":{"content":"先查一下"}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\"path\":"}}]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"README.md\"}"}}]}}]}),
            json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]}),
        ] {
            openai.push(format!("data: {event}\n\n").as_bytes()).unwrap();
        }
        openai.push(b"data: [DONE]\n\n").unwrap();
        let value = openai.finish().unwrap();
        assert_eq!(value.pointer("/choices/0/finish_reason").and_then(Value::as_str), Some("tool_calls"));
        assert_eq!(value.pointer("/choices/0/message/tool_calls/0/function/name").and_then(Value::as_str), Some("read_file"));
        assert_eq!(value.pointer("/choices/0/message/tool_calls/0/function/arguments").and_then(Value::as_str), Some("{\"path\":\"README.md\"}"));

        let mut claude = Collector::new_with_tools("claude");
        for event in [
            json!({"type":"message_start","message":{"usage":{"input_tokens":10}}}),
            json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"思考中"}}),
            json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"grep_search"}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"pattern\":\"foo\"}"}}),
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":5}}),
            json!({"type":"message_stop"}),
        ] {
            claude.push(format!("data: {event}\n\n").as_bytes()).unwrap();
        }
        let value = claude.finish().unwrap();
        assert_eq!(value.get("stop_reason").and_then(Value::as_str), Some("tool_use"));
        assert_eq!(value.pointer("/content/1/name").and_then(Value::as_str), Some("grep_search"));
        assert_eq!(value.pointer("/content/1/input/pattern").and_then(Value::as_str), Some("foo"));
    }
}
