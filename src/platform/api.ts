import { invoke as tauriInvoke } from "@tauri-apps/api/core";

export const runningInTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Tauri Android / iOS 运行时；桌面 Tauri 与浏览器预览均为 false。桌面专属插件据此回退到提示态，避免调用未注册的命令。 */
export const runningOnPhone =
  runningInTauri && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/** 当前系统是否为 Windows；桌面快捷方式等 Windows 专属入口据此显示。 */
export const runningOnWindows = typeof navigator !== "undefined" && /Windows NT/i.test(navigator.userAgent);

export const invoke = tauriInvoke;

export type PlatformErrorCode =
  | "mail"
  | "codex-login"
  | "codex-launch"
  | "codex-config"
  | "codex-import"
  | "claude-workbench"
  | "oss-cname"
  | "local-plugin"
  | "network-speed"
  | "unknown"
  | "ai"
  | "unsupported-in-preview"
  | "validation"
  | "authentication"
  | "permission"
  | "network"
  | "not-found"
  | "conflict"
  | "frp-port-conflict"
  | "codex-account-busy"
  | "codex-gateway-port-conflict"
  | "codex-model-catalog"
  | "codex-provider"
  | "codex-proxy"
  | "cancelled"
  | "certificate"
  | "esa-query"
  | "authenticator-error"
  | "authenticator-locked"
  | "hardware-info"
  | "wsl-dashboard"
  | "browser"
  | "notes"
  | "panel-probe"
  | "database-restore";

// 失败原因一律原样透传。这里只做两件事：把夹带的凭据形状片段脱敏，以及在原生层
// 真的没给出文字时补一句可读提示。按 code 用通用文案覆盖原文没有意义——覆盖之后
// 用户既看不到问题出在哪，也不知道下一步该做什么，只能反复重试同一件事。
const CREDENTIAL_SHAPE = /(private[_-]?key|secret[_-]?key|access[_-]?key|api[_-]?key|password|passwd|secret|token|authorization|signature)(\s*=\s*)[^,;\s]+/gi;
const BEARER_CREDENTIAL = /(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const OTP_URI = /otpauth:\/\/[^\s]+/gi;
const MAX_ERROR_LENGTH = 500;

// 备份恢复只展示下面这些人工写定的原因。原生层与浏览器预览层各自持有一份
// 同样的清单（src-tauri/src/commands/database_browser.rs），任何未列出的
// 报错都回落到通用提示，避免把 SQLite 诊断、路径或包解析细节带到界面上。
const DATABASE_RESTORE_REASONS = [
  "恢复预览已失效",
  "恢复预览已失效，请重新选择文件",
  "恢复范围或方式已变化，请重新预览",
  "本地数据已变化，请重新预览恢复影响",
  "所选模块不在备份范围中",
  "旧备份不支持验证器恢复，请取消选择验证器",
  "备份来自更新版本，请升级客户端",
  "备份来自更新版本，请升级客户端后恢复",
  "恢复方式无效",
  "请选择恢复范围",
  "请选择恢复范围和方式",
  "所选模块被未选择的模块引用；请同时选择关联模块，或使用合并恢复",
  "所选记录仍被 RDP 连接引用，请同时选择关联模块或使用追加恢复",
  "所选记录仍被资产自定义信息引用，请同时选择关联模块或使用追加恢复",
  "SQL 缺少关联的父记录，请同时导出云账号、主机或 FRP 服务端",
  "迁移包包含重复验证码种子",
  "同一验证码标识的种子已变化，已取消导入",
  "数据库正在使用，请重试",
  "恢复未提交，原有数据保持不变",
  "迁移凭据转换失败",
  "备份策略无效",
  "备份范围无效",
  "读取恢复副本失败",
  "打开恢复副本失败",
  "恢复状态不可用",
  "恢复预览状态不可用",
  "请先关闭已有恢复预览",
  "SQL 格式、数据或版本无效；仅支持 CloudHub 导出的 SQL，当前数据未修改",
  "备份密码错误或缺失，请填写正确密码后重新下载",
  "本机密钥已改变，请重新导入 SQL",
  "迁移包校验失败，文件可能已损坏或被篡改",
  "不支持的迁移包版本",
  "迁移包格式无效，请选择 .chdb 导出包或与 .key 同目录的 SQLite 文件",
  "手机端仅支持 CloudHub .chdb 备份包",
  "云备份格式无效，请上传 CloudHub .chdb 备份",
  "验证器本机密钥文件缺失，需从独立备份恢复",
  "无法读取验证器本机密钥",
  "验证码格式无效",
  "验证码标识无效",
  "读取验证码失败",
  "保存验证码失败",
  "资产自定义信息格式无效",
  "云盘凭据转换失败",
  "云盘连接格式无效",
  "读取一致性预览失败",
  "备份超过 256 MB 限制",
];
const DATABASE_RESTORE_FALLBACK = "备份恢复操作失败，请检查备份格式、恢复范围或重新下载备份";

// 仅在原生层返回空文案时才用；正常失败一律显示原文。
const EMPTY_MESSAGE_FALLBACK: Partial<Record<PlatformErrorCode, string>> = {
  "frp-port-conflict": "本机 FRP 面板端口已被占用，请先停止旧连接或占用该端口的进程",
  "codex-account-busy": "所选账号已有 Codex 实例或服务运行，请先停止后再启动 API 服务",
  "codex-gateway-port-conflict": "本地 API 端口已被占用，请换一个端口后重试",
  "authenticator-locked": "验证器已锁定，请重新解锁",
};

function publicPlatformMessage(code: PlatformErrorCode, rawMessage: string): string {
  if (code === "ai") {
    const chatErrors = ["仅桌宠窗口支持聊天", "聊天记录无效或过长，请清空后重试", "聊天消息无效或过长", "聊天内容含疑似凭据，请移除后再发送", "聊天记录过长，请清空后重试", "聊天请求标识无效", "AI配置已更新，请关闭聊天后重新打开", "聊天已停止", "回复为空，请重试", "附件名称或内容无效", "附件疑似包含密钥或凭据，请清理后再发送", "附件疑似包含密钥或凭据，请清理后再发送。", "AI上下文超过模型限制", "聊天上下文超过 42,000 字", "当前任务上下文过长，请缩小问题范围或开启新会话后重试", "模型输出达到长度上限，工具参数被截断，请增大最大输出或让助手分段写入", "上游工具参数无效", "模型工具响应格式无效", "模型工具响应内容无效", "当前 AI 协议暂不支持桌宠工具调用", "模型声明了工具调用但未提供工具参数", "模型提出的工具调用数量超过本轮剩余步数上限", "回复超过处理上限", "回复包含疑似凭据，已停止处理", "工具调用达到 25 步上限，可回复“继续”以接着处理", "读取AI响应失败", "模型响应超过本地 4 MiB 接收上限", "初始化AI连接失败", "上游没有返回有效结果", "工具名称无效", "工具调用标识无效", "工具参数无效", "无法读取聊天上下文", "无法保存聊天记录"];
    // 桌宠语音：本地识别的错误为固定文案，不含任何动态内容。
    const petVoiceErrors = ["请先在桌宠设置中启用语音对话", "尚未放置语音模型，请下载 ggml 模型放入模型文件夹", "语音模型文件不存在，请检查语音设置", "语音模型文件不可读", "语音模型文件大小异常", "语音模型加载失败，请确认文件完整", "语音识别初始化失败", "语音识别失败", "语音识别任务失败", "语音引擎状态不可用", "未识别到语音内容，请靠近麦克风再试一次", "录音数据无效", "录音数据无效或过大", "录音过长", "录音过短", "语音指令无效或过长", "语音内容含疑似凭据，已停止处理", "识别已停止"];
    if (chatErrors.includes(rawMessage) || petVoiceErrors.includes(rawMessage)) return rawMessage;
    if (/^AI服务拒绝请求（HTTP (400|404|422)）：(参数 (model|instructions|tools|tool_choice|input|reasoning|max_output_tokens|temperature|top_p|store|stream|include|service_tier|text|prompt_cache_key) 不兼容|模型不可用或模型参数不兼容|请求参数不受支持|指令参数不兼容|请求被拒绝)$/.test(rawMessage)) return rawMessage;
    const safe = ["AI任务状态不可用", "AI请求标识无效", "请先填写或选择分析内容", "内容含疑似凭据，请先使用发送预览移除后再提交", "AI任务已在运行或并发已达上限", "AI请求已取消", "AI服务地址无效", "AI服务地址不能包含账号、密码、查询参数或片段", "AI服务须使用HTTPS；本地回环HTTP需明确开启", "AI服务默认须使用HTTPS；如需HTTP明文地址请先开启允许HTTP选项", "AI协议无效", "模型名称只支持字母、数字、点、下划线、冒号及连字符", "AI配置字段或限额无效", "AI密钥格式无效", "最多保存20个AI服务配置", "首次添加须填写AI密钥", "AI服务已停用", "分析内容过长，请选择较短片段", "内容包含私钥或验证器凭据，请移除后再分析", "模型未完整返回结果，请缩短输入或调整输出上限", "模型响应未完成或被拒绝", "模型响应未完成或请求了未授权工具", "模型响应未完成或内容被拒绝", "模型返回了敏感内容，结果已拦截", "AI结果格式不合法，请重试或手动填写", "AI结果超过处理上限", "AI结果包含未允许的字段或无效值", "AI结果包含疑似凭据，结果已拦截", "AI请求超时，可重试或继续手动操作", "AI连接失败，请检查地址与网络", "AI认证失败，请检查密钥和权限", "AI服务限流或额度不足，请稍后重试", "AI服务发生重定向，请填写最终HTTPS地址", "AI协议、路径或模型不受支持，请检查配置", "AI服务暂不可用，请稍后重试", "AI响应超过大小限制", "AI服务返回无效响应", "AI结果为空，请重试或手动填写", "更改AI服务来源时须重新填写密钥"];
    safe.push("启用AI服务须填写密钥", "请选择1～20个AI配置", "所选AI配置已变化，请刷新后重试", "AI迁移包类型、版本或数量无效", "AI迁移配置字段无效", "请选择迁移预览中的有效AI配置", "导入后AI配置将超过20个，请先整理配置", "导入AI配置失败，未写入任何配置", "AI配置文件超过大小限制", "AI配置文件格式无效", "AI迁移状态不可用", "请先关闭其他AI迁移预览", "AI迁移预览已过期，请重新选择文件", "保存AI迁移包失败", "导出AI配置失败", "读取AI迁移配置失败", "导出AI迁移任务失败", "读取AI迁移任务失败");
    safe.push("AI配置已变更，请关闭辅助面板后重新打开", "AI服务拒绝请求（HTTP 400），请检查模型和请求参数", "AI接口不存在（HTTP 404），请检查服务地址和接口协议", "AI请求参数无效（HTTP 422），请检查模型和服务兼容性");
    safe.push("AI流式事件超过大小限制", "AI流式文本编码无效", "AI流式结果超过大小限制", "AI流式事件数量超过限制", "AI流式响应未完整结束", "AI流式事件格式无效", "AI流式服务返回错误，请重试", "AI流式响应包含拒绝或未授权工具", "AI流式完成事件无效", "截图超过大小限制，请裁剪后重试", "截图格式无效，请使用PNG或JPEG图片", "截图数据无效", "截图格式与实际内容不一致", "截图尺寸无效", "截图尺寸须在1600像素以内，请裁剪或缩小", "无法解码截图", "截图包含二维码，请裁剪或遮挡后重试", "处理截图失败", "生成图像测试失败", "请先完成图像能力测试并确认截图已裁剪遮挡", "保存图像测试结果失败", "服务模型目录格式不兼容，可直接填写模型名称", "服务未返回可用模型名称，可直接填写", "查询AI模型失败，请检查服务和网络", "服务不支持模型查询或认证失败，可直接填写模型名称", "读取AI模型目录失败", "AI模型目录超过大小限制");
    safe.push("模型名称格式无效；Gemini只接受单个模型标识", "模型响应包含未授权工具");
    safe.push("每个服务最多配置20个模型", "请使用已配置的模型ID", "请先将所选模型设为默认并完成图像测试", "AI配置不存在，请刷新设置");
    safe.push("此服务尚未保存密钥", "AI配置标识无效");
    return safe.includes(rawMessage) ? rawMessage : "AI操作失败，请检查配置或继续手动操作";
  }
  if (code === "database-restore") {
    // 只放行人工写定的恢复原因，其余报错一律回落为通用提示。
    return DATABASE_RESTORE_REASONS.includes(rawMessage) ? rawMessage : DATABASE_RESTORE_FALLBACK;
  }
  const text = String(rawMessage ?? "")
    .replace(OTP_URI, "[OTP 地址已隐藏]")
    .replace(CREDENTIAL_SHAPE, "$1$2[已隐藏]")
    .replace(BEARER_CREDENTIAL, "$1[已隐藏]")
    .trim();
  if (/^(failed to fetch|network request failed)$/i.test(text)) return "本地服务未连接，请启动移动端调试服务后重试";
  return text.slice(0, MAX_ERROR_LENGTH) || EMPTY_MESSAGE_FALLBACK[code] || "操作失败：后端未返回具体原因";
}

export class PlatformError extends Error {
  readonly kind = "platform-error" as const;
  constructor(
    message: string,
    readonly code: PlatformErrorCode = "unknown",
    readonly retryable = false,
  ) {
    super(publicPlatformMessage(code, message));
    this.name = "PlatformError";
  }
}

function classifyPlatformError(message: string): { code: PlatformErrorCode; retryable: boolean } {
  if (/仅在桌面端|仅在浏览器预览|仅支持 CloudHub 原生客户端|unsupported-in-preview|transformCallback|__TAURI_INTERNALS__/i.test(message)) return { code: "unsupported-in-preview", retryable: false };
  if (message.includes("所选账号已有实例或服务运行")) return { code: "codex-account-busy", retryable: false };
  if (message.includes("本地 API 端口被占用") || message.includes("无法监听")) return { code: "codex-gateway-port-conflict", retryable: false };
  if (/取消|cancelled|canceled/i.test(message)) return { code: "cancelled", retryable: false };
  if (/不存在|not found|未找到/i.test(message)) return { code: "not-found", retryable: false };
  if (/冲突|已存在|conflict|duplicate/i.test(message)) return { code: "conflict", retryable: false };
  if (/权限|无权|forbidden|unauthorized|notauthorized|accessdenied|permission/i.test(message)) return { code: "permission", retryable: false };
  if (/密钥|凭据|认证|签名|access key|authentication|invalid token/i.test(message)) return { code: "authentication", retryable: false };
  if (/参数|格式|不能为空|无效|invalid|must be|不能超过/i.test(message)) return { code: "validation", retryable: false };
  if (/超时|网络|连接|请求失败|timeout|network|connection|fetch failed/i.test(message)) return { code: "network", retryable: true };
  return { code: "unknown", retryable: false };
}

export function normalizePlatformError(reason: unknown): PlatformError {
  if (reason instanceof PlatformError) return reason;
  if (typeof reason === "object" && reason !== null && "kind" in reason && reason.kind === "unsupported-in-preview") {
    const unsupported = reason as UnsupportedInPreviewError;
    return new PlatformError(unsupported.message, "unsupported-in-preview", false);
  }
  if (typeof reason === "object" && reason !== null && "code" in reason && "message" in reason) {
    const structured = reason as { code?: PlatformErrorCode; message?: string; retryable?: boolean };
    const code = structured.code && ["codex-config", "codex-launch", "codex-login", "codex-import", "claude-workbench", "oss-cname", "local-plugin", "ai", "unknown", "unsupported-in-preview", "validation", "authentication", "permission", "network", "not-found", "conflict", "frp-port-conflict", "codex-account-busy", "codex-gateway-port-conflict", "codex-model-catalog", "codex-provider", "codex-proxy", "cancelled", "certificate", "esa-query", "authenticator-error", "authenticator-locked", "hardware-info", "wsl-dashboard", "browser", "notes", "panel-probe", "database-restore"].includes(structured.code)
      ? structured.code : "unknown";
    return new PlatformError(String(structured.message), code, structured.retryable === true);
  }
  const message = reason instanceof Error ? reason.message : String(reason);
  const classified = classifyPlatformError(message);
  return new PlatformError(message, classified.code, classified.retryable);
}

export function platformErrorMessage(reason: unknown, fallback = "操作失败"): string {
  const error = normalizePlatformError(reason);
  return error.message || fallback;
}

function webApiPort(value: string | undefined): number {
  const port = Number(value || "1430");
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 1430;
}

const localWebApiPort = webApiPort(
  import.meta.env.VITE_CLOUDHUB_TOOLS_WEB_API_PORT
    || import.meta.env.VITE_ALIYUN_TOOLS_WEB_API_PORT,
);
const localWebApiBaseUrl = `http://127.0.0.1:${localWebApiPort}`;

export async function webApiDownload(path: string): Promise<Blob> {
  try {
    const response = await fetch(`${localWebApiBaseUrl}${path}`, { method: "POST" });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `Web API ${response.status}`);
    }
    return await response.blob();
  } catch (reason) { throw normalizePlatformError(reason); }
}

interface UnsupportedInPreviewError extends Error {
  kind: "unsupported-in-preview";
  feature?: string;
  hint?: string;
}

function buildUnsupported(payload: { error?: string; code?: string; details?: { feature?: string; hint?: string } }): UnsupportedInPreviewError {
  const error = new Error(payload.error || "Web API 调用未实现") as UnsupportedInPreviewError;
  error.kind = "unsupported-in-preview";
  if (payload.details?.feature) error.feature = payload.details.feature;
  if (payload.details?.hint) error.hint = payload.details.hint;
  return error;
}

export async function webApi<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    const response = await fetch(`${localWebApiBaseUrl}${path}`, init);
    const payload = await response.json().catch(() => ({}));
    if (response.status === 501 && payload?.code === "unsupported-in-preview") {
      throw buildUnsupported(payload);
    }
    if (!response.ok) {
      if (["authenticator-error", "authenticator-locked", "ai", "notes"].includes(payload?.code)) throw new PlatformError(payload.error || "操作失败", payload.code);
      if (payload?.code === "member") {
        const memberDiagnostics: Record<string, string> = {
          "token-not-string": "会员服务未返回文本 token",
          "token-length-invalid": "会员服务 token 长度异常",
          "token-contains-unsafe-characters": "会员服务 token 含空白或控制字符",
          "upstream-network-error": "无法连接会员上游服务",
          "upstream-invalid-response": "会员上游返回了无效响应",
          "upstream-api-error": "会员上游接口返回失败",
        };
        const diagnostic = typeof payload.details?.diagnostic === "string"
          ? memberDiagnostics[payload.details.diagnostic]
          : undefined;
        const upstreamStatus = Number.isInteger(payload.details?.upstream_status) ? payload.details.upstream_status : null;
        const actionLabels: Record<string, string> = {
          "auth.send_code": "发送验证码",
          "auth.login": "登录",
          "auth.logout": "退出登录",
          "member.me": "读取会员资料",
          "member.avatar": "更新头像",
          "member.nickname": "更新昵称",
          "member.login_logs": "读取登录记录",
        };
        const action = typeof payload.details?.action === "string" ? actionLabels[payload.details.action] : undefined;
        if (diagnostic || upstreamStatus !== null) {
          const details = [action, upstreamStatus !== null ? `上游 HTTP ${upstreamStatus}` : diagnostic].filter(Boolean).join(" · ");
          throw new Error(`${payload.error || "会员请求失败"}${details ? `（${details}）` : ""}`);
        }
      }
      throw new Error(payload.error || `Web API ${response.status}`);
    }
    return payload as T;
  } catch (reason) {
    throw normalizePlatformError(reason);
  }
}
