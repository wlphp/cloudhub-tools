import { officialPlugins } from "../../features/plugins/registry";
import { nativeOnly } from "./base";
import { Channel } from "@tauri-apps/api/core";
import type { AiImage } from "./ai";
import { monitorSeverityLabel, sortMonitorAlerts, type MonitorAlert, type MonitorSnapshot } from "./monitorAlerts";
export type PetAlert = MonitorAlert;
export type PetSnapshot = MonitorSnapshot;
export type PetComputerAction = "shutdown" | "restart" | "taskManager" | "lock" | "explorer" | "restartExplorer";
export type PetMonitor = { index: number; name: string; supported: boolean; current: number | null };
export type PetActivityKind = "operation" | "voice" | "tts";
export interface PetActivityEntry {
  id: string;
  time: number;
  durationMs: number;
  title: string;
  status: string;
  detail: string | null;
  endpoint?: string | null;
  requestBody?: unknown;
  responseBody?: unknown;
}

export interface PetSettings {
  chatPrompt?: string;
  agentAccessMode?: "ask" | "full";
  agentWorkspacePath?: string;
  harnessTraceEnabled?: boolean;
  life: PetLifeSettings;
  appearance: "alpaca" | "dog" | "penguin" | "fish" | "human";
  enabled: boolean; monitoring: boolean; panels: boolean; panelDisk: boolean; panelServices: boolean; panelAccess: boolean; certificates: boolean; servers: boolean;
  lightServers: boolean; domains: boolean; databases: boolean; redis: boolean;
  excludedAssetAlerts: string[];
  size: number; roam: "edge" | "free" | "still"; activity: number; sound: boolean; reducedMotion: boolean;
  quiet: boolean; intervalSeconds: number; expiryDays: number; cpuThreshold: number; diskThreshold: number; keepInTray: boolean;
  voice: PetVoiceSettings;
}
export type PetSpeechPreset = "system" | "warm" | "clear" | "bright" | "steady" | "mimoBingtang" | "mimoMoli";
export const isMimoSpeechPreset = (preset: PetSpeechPreset | undefined): preset is "mimoBingtang" | "mimoMoli" => preset === "mimoBingtang" || preset === "mimoMoli";

export interface PetVoiceSettings {
  enabled: boolean; wakeEnabled: boolean; wakeWord: string; modelFile: string; language: string; autoSend: boolean; speak: boolean; device: string; cloudAsrEnabled: boolean;
  speechPreset: PetSpeechPreset;
  speechMimoProfileId: string;
  /** 云端识别服务商："openai" 复用 AI 配置的 OpenAI 兼容接口，"xfyun" 为讯飞语音听写（独立加密凭据）。 */
  cloudProvider: "openai" | "xfyun"; cloudProfileId: string; cloudEndpoint: string; cloudModel: string; maxSeconds: number;
  /** 电脑指令：开启后 AI 可提议单条 CMD 命令，弹窗确认后才执行。 */
  shellEnabled: boolean;
}
export const defaultPetVoice: PetVoiceSettings = { enabled: true, wakeEnabled: false, wakeWord: "小小驼", modelFile: "", language: "zh", autoSend: true, speak: true, speechPreset: "system", speechMimoProfileId: "", device: "", cloudAsrEnabled: false, cloudProvider: "openai", cloudProfileId: "", cloudEndpoint: "", cloudModel: "", maxSeconds: 60, shellEnabled: false };
/** 讯飞语音听写凭据：随设置保存一次性传给后端加密落库，不回读。 */
export interface PetVoiceXfyunCredentials { appId: string; apiKey: string; apiSecret: string }
export interface PetVoiceModel { name: string; sizeBytes: number }
export interface PetVoiceStatus { modelsDir: string; models: PetVoiceModel[]; catalog: PetVoiceModel[]; selected: string | null; ready: boolean; listening: boolean; device: string; devices: string[]; activeDevice: string; listeningError: string | null; lastResult: "transcribing" | "unclear" | "unmatched" | "awakened" | "command" | "failed" | null; segments: number; matched: number; xfyunConfigured: boolean }
export interface PetVoiceDownloadProgress { stage: "connecting" | "downloading" | "done"; source: string; downloadedBytes: number; totalBytes: number | null; bytesPerSecond: number }
export interface PetVoiceIntent { action: string; text: string; summary: string; command: string | null }
export interface PetShellResult { output: string; exitCode: number; timedOut: boolean; durationMs: number }
export interface PetLifeSettings {
  enabled: boolean; province: string; city: string; weather: boolean; schedule: boolean;
  workStart: string; lunchStart: string; lunchEnd: string; workEnd: string; leaveBefore: number;
  ignoreHolidays: boolean; restDates: string[]; workDates: string[];
  water: boolean; waterMinutes: number; waterRoam: boolean; stretch: boolean; stretchMinutes: number;
}
export interface PetLifeNotice {
  id: string; kind: string; title: string; detail: string; createdAt: number; dueAt: number;
  expiresAt: number; acknowledged: boolean; level: number; url: string | null;
}
export interface PetLifeState {
  notices: PetLifeNotice[]; weatherCheckedAt: number; weatherAttemptAt: number; weatherError: string | null;
  region: string; calendarYear: number; calendarSupported: boolean;
}
export const defaultPetLife: PetLifeSettings = {
  enabled: false, province: "", city: "", weather: false, schedule: true,
  workStart: "09:00", lunchStart: "12:00", lunchEnd: "13:30", workEnd: "18:00", leaveBefore: 10,
  ignoreHolidays: true, restDates: [], workDates: [], water: true, waterMinutes: 60, waterRoam: true, stretch: false, stretchMinutes: 90,
};
export const emptyPetLifeState: PetLifeState = { notices: [], weatherCheckedAt: 0, weatherAttemptAt: 0, weatherError: null, region: "", calendarYear: 0, calendarSupported: false };
export interface PetChatService { id: string; name: string; model: string; models?: string[]; visionModels?: string[]; revision: number; supportsImages: boolean; supportsMimoSpeech: boolean }
export interface PetChatAttachment { name: string; text: string }
export interface PetChatMessage { role: "user" | "assistant"; text: string; image?: string; attachment?: PetChatAttachment }
export interface PetChatSession {
  id: string;
  title: string;
  workspacePath: string;
  updatedAt: number;
}
export interface PetChatTurn { id: number | string; user: string; reply: string; image?: string; attachment?: PetChatAttachment; artifacts?: string[]; toolSummary?: string; local?: boolean; failed?: boolean }
export interface PetAgentApprovalRequest {
  approvalId: string;
  tool: string;
  title: string;
  summary: string;
  preview: string;
}
export interface PetChatTraceStep { id: number; tool: string; title: string; state: "running" | "completed" | "failed"; detail?: string; output?: string; scope?: string }
export interface PetChatStreamEvent { text: string; status?: string; step?: PetChatTraceStep; approval?: PetAgentApprovalRequest }
export interface PetChatHistoryPage { turns: PetChatTurn[]; hasOlder: boolean }
export type PetChatResizeEdge = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
export const petSeverityLabel = monitorSeverityLabel;
export const sortPetAlerts = sortMonitorAlerts;
export const defaultPetSettings: PetSettings = {
  agentAccessMode: "ask",
  agentWorkspacePath: "",
  harnessTraceEnabled: false,
  life: defaultPetLife,
  appearance: "alpaca",
  enabled: false, monitoring: false, panels: false, panelDisk: false, panelServices: false, panelAccess: true, certificates: true, servers: true,
  lightServers: true, domains: true, databases: true, redis: true, excludedAssetAlerts: [],
  size: 80, roam: "edge", activity: 1, sound: false, reducedMotion: false, quiet: false,
  intervalSeconds: 300, expiryDays: 30, cpuThreshold: 90, diskThreshold: 90, keepInTray: false,
  voice: defaultPetVoice,
};
export const desktopPetClient = {
  lifeState: () => nativeOnly<PetLifeState>("pet_life_state"),
  lifeAction: (id: string, action: "ack" | "snooze" | "testWater" | "openWeather") => nativeOnly<PetLifeState>("pet_life_action", { id, action }),
  lifeWeather: () => nativeOnly<PetLifeState>("pet_life_weather"),
  voiceStatus: () => nativeOnly<PetVoiceStatus>("pet_voice_status"),
  /// 回显本机已加密保存的讯飞凭据；仅在用户主动点小眼睛时调用，未保存时后端返回提示。
  voiceRevealXfyun: () => nativeOnly<PetVoiceXfyunCredentials>("pet_voice_reveal_xfyun"),
  voiceSpeak: (text: string | null, interrupt = false, previewPreset?: PetSpeechPreset, preparedId?: string) => nativeOnly<void>("pet_voice_speak", { text, interrupt, previewPreset: previewPreset ?? null, preparedId }),
  voicePrepare: (text: string, prepareId: string) => nativeOnly<void>("pet_voice_speak", { text, interrupt: false, prepareId }),
  voiceContinue: (commandId: number) => nativeOnly<void>("pet_voice_continue", { commandId }),
  voiceTranscribe: (audio: string) => nativeOnly<string | null>("pet_voice_transcribe", { audio }),
  voiceIntent: (requestId: string, service: PetChatService, text: string, shellEnabled = false) => nativeOnly<PetVoiceIntent>("pet_voice_intent", { requestId, profileId: service.id, revision: service.revision, text, shellEnabled }),
  shellCommand: (command: string) => nativeOnly<PetShellResult>("pet_shell_command", { command }),
  openVoiceModelsDir: () => nativeOnly<void>("pet_voice_open_models_dir"),
  voiceDownloadModel: (name: string, onProgress: (progress: PetVoiceDownloadProgress) => void) => nativeOnly<PetVoiceStatus>("pet_voice_download_model", { name, onProgress: new Channel<PetVoiceDownloadProgress>(onProgress) }),
  voiceCancelModelDownload: () => nativeOnly<void>("pet_voice_cancel_model_download"),
  chatServices: () => nativeOnly<PetChatService[]>("pet_chat_services"),
  chatLookup: async (message: string, hasImage = false, directOnly = false) => {
    const reply = await nativeOnly<string | null>("pet_chat_lookup", { message, hasImage, directOnly });
    if (reply !== null || hasImage || directOnly) return reply;

    const request = message.trim().replace(/[。？?！!]+$/, "")
      .replace(/^小小驼[，,\s]*/, "").replace(/^(?:请|帮我)+/, "").trim();
    const match = /^(?:查一下|查询|查看|列出|查|找)\s*(?:云枢(?:里的?|的)?\s*)?(.+)$/.exec(request);
    if (!match) return null;
    const topic = match[1].trim();
    const catalog = /^(?:模块|功能|应用)(?:[\s:：]+(.*))?$/.exec(topic);
    const term = (catalog ? (catalog[1] ?? "") : topic).trim().toLowerCase();
    const plugins = officialPlugins.filter(({ name, description }) => {
      const title = name.toLowerCase();
      return catalog
        ? title.includes(term) || description.toLowerCase().includes(term)
        : title === term || term.startsWith(title + " ");
    });
    if (!catalog && plugins.length === 0) return null;
    const result = plugins.length
      ? plugins.map(({ name }) => `· ${name}`).join("\n")
      : "应用目录里没有匹配的模块。";
    return `【云枢本地来源 · 应用目录】\n${result}\n\n可在云枢的应用列表中打开对应模块。本次仅查询应用名称。`;
  },
  /** 流式聊天：增量文本经 onDelta 回调透出（服务商不支持流式时不触发），完整回复以返回值为准。 */
  chatSessions: () => nativeOnly<PetChatSession[]>("pet_chat_sessions"),
  createChatSession: (title?: string, workspacePath?: string) => nativeOnly<PetChatSession>("pet_chat_create_session", { title: title ?? null, workspacePath: workspacePath ?? null }),
  deleteChatSession: (sessionId: string) => nativeOnly<void>("pet_chat_delete_session", { sessionId }),
  chatStream: (requestId: string, service: PetChatService, message: string, onDelta: (event: PetChatStreamEvent) => void, image?: AiImage, model?: string, compactContext = false, limitResponse = false, attachment?: PetChatAttachment, sessionId?: string) => nativeOnly<PetChatTurn>("pet_chat_stream", { requestId, sessionId: sessionId ?? null, profileId: service.id, revision: service.revision, model, message, image: image ?? null, attachment: attachment ?? null, compactContext, limitResponse, onDelta: new Channel<PetChatStreamEvent>(onDelta) }),
  chatHistory: (before?: number, sessionId?: string) => nativeOnly<PetChatHistoryPage>("pet_chat_history", { sessionId: sessionId ?? null, before: before ?? null }),
  chatCalls: () => nativeOnly<PetChatCall[]>("pet_chat_calls"),
  activityHistory: (kind: PetActivityKind) => nativeOnly<PetActivityEntry[]>("pet_activity_history", { kind }),
  clearChatHistory: (sessionId?: string) => nativeOnly<void>("pet_chat_clear_history", { sessionId: sessionId ?? null }),
  readChatImage: (sourcePath: string) => nativeOnly<string>("pet_chat_read_image", { sourcePath }),
  readChatDocument: (sourcePath: string) => nativeOnly<PetChatAttachment>("pet_chat_read_document", { sourcePath }),
  readChatDocumentBytes: (name: string, contentBase64: string) => nativeOnly<PetChatAttachment>("pet_chat_read_document_bytes", { name, contentBase64 }),
  cancelChat: (requestId: string) => nativeOnly<void>("pet_chat_cancel", { requestId }),
  approveAgentTool: (approvalId: string, decision: "allow_once" | "allow_session" | "deny", reason?: string) => nativeOnly<void>("pet_agent_approve", { approvalId, decision, reason: reason ?? null }),
  openAgentPath: (path: string, reveal = false) => nativeOnly<void>("pet_agent_open_path", { path, reveal }),
  settings: () => nativeOnly<PetSettings>("pet_settings"),
  snapshot: () => nativeOnly<PetSnapshot>("pet_snapshot"),
  notice: () => nativeOnly<PetAlert | null>("pet_notice"), dismiss: () => nativeOnly<void>("pet_dismiss"),
  save: (settings: PetSettings, xfyunCredentials?: PetVoiceXfyunCredentials) => nativeOnly<void>("pet_save_settings", { settings, xfyunCredentials: xfyunCredentials ?? null }),
  show: () => nativeOnly<void>("pet_show"), hide: () => nativeOnly<void>("pet_hide"),
  check: () => nativeOnly<void>("pet_check"),
  layout: (expanded: boolean, enlarged = false, chat = false, pinned = true, trace = false) => nativeOnly<void>("pet_layout", { expanded, enlarged, chat, pinned, trace }),
  resizeChat: (edge: PetChatResizeEdge, dx: number, dy: number, start: boolean) => nativeOnly<void>("pet_resize_chat", { edge, dx, dy, start }),
  sprite: (column: number, row: number, flipped: boolean, appearance: PetSettings["appearance"] = "alpaca") => nativeOnly<void>("pet_sprite", { column, row, flipped, appearance }),
  regions: (regions: number[][]) => nativeOnly<void>("pet_regions", { regions }),
  move: (dx: number, dy: number, reset = false, remember = false, dock = false) => nativeOnly<void>("pet_move", { dx, dy, reset, remember, dock }),
  reveal: () => nativeOnly<void>("pet_move", { dx: 0, dy: 0, reset: false, remember: false, reveal: true }),
  open: (section: string, key?: string) => nativeOnly<void>("pet_open", { section, key: key ?? null }),
  computerAction: (action: PetComputerAction) => nativeOnly<void>("pet_computer_action", { action }),
  openCaptureOverlay: (mode: "screenshot" | "record") => nativeOnly<void>("pet_capture_open", { mode }),
  resizeCaptureBar: (x: number, y: number, width: number, height: number) => nativeOnly<void>("pet_capture_bar", { x, y, width, height }),
  closeCaptureOverlay: () => nativeOnly<void>("pet_capture_close"),
  takeScreenshot: (region?: PetCaptureRegion, copyOnly = false) => nativeOnly<PetScreenshotResult>("pet_take_screenshot", { region: region ?? null, copyOnly }),
  startScreenRecording: (region?: PetCaptureRegion) => nativeOnly<PetScreenRecordStatus>("pet_screen_record_start", { region: region ?? null }),
  stopScreenRecording: () => nativeOnly<PetScreenRecordResult>("pet_screen_record_stop"),
  screenRecordStatus: () => nativeOnly<PetScreenRecordStatus>("pet_screen_record_status"),
  createDesktopFolders: (count: number) => nativeOnly<{ created: string[]; error: string | null }>("pet_create_desktop_folders", { count }),
  createDesktopHtml: (content: string) => nativeOnly<string>("pet_create_desktop_html", { content }),
  createDesktopWorkbook: () => nativeOnly<string>("pet_create_desktop_workbook"),
  monitors: () => nativeOnly<PetMonitor[]>("windows_toolbox_monitor_brightness"),
  setBrightness: (index: number, percent: number) => nativeOnly<PetMonitor>("windows_toolbox_set_monitor_brightness", { index, percent }),
  snooze: (key: string, minutes = 60) => nativeOnly<void>("pet_snooze", { key, minutes }),
  ignore: (keys: string[], ignored = true) => nativeOnly<PetSnapshot>("pet_ignore", { keys, ignored }),
  clearSelected: (keys: string[]) => nativeOnly<PetSnapshot>("pet_clear_selected", { keys }),
};
export interface PetCaptureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface PetScreenshotResult {
  path: string;
  fileName: string;
  width: number;
  height: number;
  copied: boolean;
}
export interface PetScreenRecordStatus {
  recording: boolean;
  fileName?: string | null;
  elapsedMs?: number | null;
  backend?: string | null;
}
export interface PetScreenRecordResult {
  path: string;
  fileName: string;
  durationMs: number;
  backend: string;
}
export interface PetChatCall {
  id: string;
  startedAt: number;
  durationMs: number;
  outcome: "success" | "failed" | "cancelled";
  trace: {
    request: (Record<string, unknown> & { model: string }) | null;
    endpoint?: string | null;
    requestBody?: unknown;
    responseBody?: unknown;
    httpStatus: number | null;
    eventStream: boolean | null;
    receivedBytes: number;
    inputTokens: number | null;
    outputTokens: number | null;
  };
}
