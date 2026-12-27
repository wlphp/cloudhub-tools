import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Bell, Box, ChevronRight, History, Info, LayoutGrid, MessageCircle, Mic, Paperclip, RefreshCw, ShieldCheck, Terminal, AudioLines } from "lucide-react";
import { version } from "../../../package.json";
import { platformErrorMessage } from "../../platform/api";
import { desktopPetClient as client, type PetSettings, type PetSpeechPreset } from "../../platform/clients/desktopPet";
import { petAppearances } from "./appearances";
import { PetPortrait } from "./PetPortrait";
import { PetSpeechPresets } from "./PetSpeechPresets";
import { PetChatCalls } from "./PetChatCalls";
import { PetActivityHistory } from "./PetActivityHistory";

export type PetChatPage = "chat" | "settings" | "general" | "alerts" | "records" | "calls" | "operations" | "voiceHistory" | "ttsHistory" | "skills" | "about";

export function petChatParentPage(page: PetChatPage): PetChatPage {
  if (["calls", "operations", "voiceHistory", "ttsHistory"].includes(page)) return "records";
  return page === "settings" ? "chat" : "settings";
}

export const petChatPageTitles = {
  settings: "设置",
  general: "通用设置",
  alerts: "查看提醒",
  records: "调用记录",
  calls: "模型调用记录",
  operations: "本地操作记录",
  voiceHistory: "语音识别记录",
  ttsHistory: "语音合成记录",
  skills: "本机技能",
  about: "关于桌宠",
};

export function PetChatSettings({ page, onPageChange, settings, ready, serviceControls, skillsActions, alerts, supportsImages, canTry, canTryLocal, onSave, onTry, onVoicePreview, mobile = false, preview = false, onManageAi, onOpenAbout, mobileVoiceSettings }: {
  onOpenAbout?: () => void;
  mobileVoiceSettings?: ReactNode;
  mobile?: boolean;
  preview?: boolean;
  onManageAi: () => void;
  page: Exclude<PetChatPage, "chat">;
  onPageChange: (page: PetChatPage) => void;
  settings: PetSettings;
  ready: boolean;
  serviceControls: ReactNode;
  skillsActions: ReactNode;
  alerts: { count: number; page: ReactNode };
  supportsImages: boolean;
  canTry: boolean;
  canTryLocal: boolean;
  onSave: (settings: PetSettings) => Promise<void>;
  onTry: (prompt: string) => void;
  onVoicePreview: (preset: PetSpeechPreset) => Promise<void>;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [promptDraft, setPromptDraft] = useState<string | null>(null);
  const name = petAppearances[settings.appearance].label;

  useEffect(() => { title.current?.focus(); }, [page]);

  async function save(next: PetSettings) {
    setSaving(true);
    setError("");
    try { await onSave(next); return true; }
    catch (e) { setError(platformErrorMessage(e)); return false; }
    finally { setSaving(false); }
  }

  function open(section: string) {
    setError("");
    void client.open(section).catch(e => setError(platformErrorMessage(e)));
  }

  return <div className={`pet-chat-settings${page === "alerts" ? " pet-chat-alerts-page" : ""}`}>
    {!mobile && <div className="pet-chat-page-head">
      <button type="button" aria-label={petChatParentPage(page) === "records" ? "返回记录" : page === "settings" ? "返回聊天" : "返回设置"} onClick={() => onPageChange(petChatParentPage(page))}><ArrowLeft size={20} aria-hidden="true" /></button>
      <h1 ref={title} tabIndex={-1}>{petChatPageTitles[page]}</h1>
    </div>}
    {error && <p className="pet-chat-error" role="alert">{error}</p>}
    {page === "settings" && <div className="pet-settings-home">
      <div className="pet-chat-settings-hero">
        <span className="pet-chat-settings-avatar">
          <PetPortrait appearance={settings.appearance} pose="happy" />
        </span>
        <div className="pet-chat-settings-hero-copy">
          <div className="pet-chat-settings-hero-title">
            <strong>{name}</strong>
            <span className="pet-chat-settings-ver">v{version}</span>
          </div>
          <span>{mobile ? "云枢智能助手 · 本地与多云陪伴" : "云枢桌面陪伴 · 本地与多云智能助手"}</span>
        </div>
      </div>

      <nav className="pet-chat-settings-group pet-settings-menu-card" aria-label="核心设置">
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("general")}>
          <span className="pet-settings-icon is-orange"><LayoutGrid size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>通用设置</strong>
            <small>形象外观、提示词、语音与聊天模型</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("alerts")}>
          <span className="pet-settings-icon is-amber"><Bell size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>查看提醒</strong>
            <small>证书到期、服务器与运维面板告警</small>
          </span>
          {alerts.count > 0 && <span className="pet-chat-alert-badge">{alerts.count} 项待处理</span>}
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("skills")}>
          <span className="pet-settings-icon is-teal"><Box size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>{mobile ? "云枢技能" : "本机技能"}</strong>
            <small>验证码速查、域名检测、安全组与资产查询</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
      </nav>

      <nav className="pet-chat-settings-group pet-settings-menu-card" aria-label="记录与关于">
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("records")}>
          <span className="pet-settings-icon is-blue"><History size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>调用记录</strong>
            <small>模型调用、本机操作与语音交互历史</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("about")}>
          <span className="pet-settings-icon is-slate"><Info size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>{mobile ? "关于小小驼" : "关于桌宠"}</strong>
            <small>版本信息、使用说明与隐私保护</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
      </nav>

      <p className="pet-settings-footer">云枢工具箱 · v{version}</p>
    </div>}
    {page === "records" && <div className="pet-records-home">
      <nav className="pet-chat-settings-group pet-settings-menu-card" aria-label="桌宠记录">
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("calls")}>
          <span className="pet-settings-icon is-blue"><History size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>模型调用记录</strong>
            <small>最近 100 次对话请求、耗时与响应摘要</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("operations")}>
          <span className="pet-settings-icon is-teal"><Terminal size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>本地操作记录</strong>
            <small>录屏、截图、安全组与本机指令执行历史</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("voiceHistory")}>
          <span className="pet-settings-icon is-orange"><Mic size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>语音识别记录</strong>
            <small>唤醒监听与语音转文字识别历史</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="pet-settings-row" onClick={() => onPageChange("ttsHistory")}>
          <span className="pet-settings-icon is-amber"><AudioLines size={17} aria-hidden="true" /></span>
          <span className="pet-settings-copy">
            <strong>语音合成记录</strong>
            <small>云端音色与系统播报合成日志</small>
          </span>
          <ChevronRight size={16} className="pet-settings-chevron" aria-hidden="true" />
        </button>
      </nav>
      <p className="pet-settings-footer">所有调用与交互记录均仅加密保存在本机</p>
    </div>}
    {page === "calls" && <PetChatCalls preview={preview} />}
    {page === "operations" && <PetActivityHistory key="operation" kind="operation" preview={preview} />}
    {page === "voiceHistory" && <PetActivityHistory key="voice" kind="voice" mobile={mobile} preview={preview} />}
    {page === "ttsHistory" && <PetActivityHistory key="tts" kind="tts" preview={preview} />}
    {page === "general" && <div className="pet-general-view">
      {mobileVoiceSettings}
      <section className="pet-chat-settings-section">
        <h2>{mobile ? "助手形象" : "桌宠形象"}</h2>
        <div className="pet-chat-settings-group pet-appearances-card">
          <div className="pet-chat-appearances" role="group" aria-label={mobile ? "助手形象" : "桌宠形象"}>
            {(Object.keys(petAppearances) as PetSettings["appearance"][]).map(appearance => {
              const active = settings.appearance === appearance;
              return <button key={appearance} type="button" data-appearance={appearance}
                aria-pressed={active} disabled={!ready || saving}
                onClick={() => { if (!active) void save({ ...settings, appearance }); }}>
                <span className="pet-appearance-thumb"><PetPortrait appearance={appearance} pose="happy" /></span>
                <span className="pet-appearance-label">{petAppearances[appearance].label}</span>
              </button>;
            })}
          </div>
        </div>
      </section>
      <section className="pet-chat-settings-section">
        <h2>聊天提示词</h2>
        <div className="pet-chat-prompt pet-chat-settings-group">
          <div className="pet-prompt-head">
            <label htmlFor="pet-chat-prompt">角色、语气和回复偏好</label>
            <span className="pet-prompt-count">{(promptDraft ?? settings.chatPrompt ?? "").length} / 2000</span>
          </div>
          <textarea id="pet-chat-prompt" rows={3} maxLength={2000} disabled={!ready || saving}
            placeholder="例如：你是云枢小助手，温和、自然、简洁地与用户用中文聊天。"
            value={promptDraft ?? settings.chatPrompt ?? ""} onChange={event => setPromptDraft(event.target.value)} />
          <div className="pet-chat-prompt-actions">
            <button type="button" className="pet-prompt-reset" disabled={!ready || saving}
              onClick={() => void save({ ...settings, chatPrompt: "" }).then(saved => { if (saved) setPromptDraft(null); })}>恢复默认</button>
            <button type="button" className="pet-prompt-save" disabled={!ready || saving || promptDraft === null}
              onClick={() => void save({ ...settings, chatPrompt: promptDraft ?? "" }).then(saved => { if (saved) setPromptDraft(null); })}>保存提示词</button>
          </div>
        </div>
      </section>
      {!mobile && <>
      <PetSpeechPresets value={settings.voice.speechPreset ?? "system"} profileId={settings.voice.speechMimoProfileId ?? ""} disabled={!ready || saving} quiet={settings.quiet}
        onChange={speechPreset => void save({ ...settings, voice: { ...settings.voice, speechPreset } })}
        onProfileChange={speechMimoProfileId => void save({ ...settings, voice: { ...settings.voice, speechMimoProfileId } })}
        onManageAi={() => open("aiSettings")} onPreview={onVoicePreview} />
      <section className="pet-chat-settings-section">
        <h2>语音设置</h2>
        <div className="pet-chat-settings-group">
          <label className="pet-chat-setting-toggle">
            <span><strong>语音唤醒</strong><small>说“{settings.voice.wakeWord}”唤醒桌宠</small></span>
            <input type="checkbox" role="switch" aria-label="语音唤醒" checked={settings.voice.wakeEnabled} disabled={!ready || saving || !settings.voice.enabled || settings.quiet}
              onChange={e => void save({ ...settings, voice: { ...settings.voice, wakeEnabled: e.target.checked } })} />
          </label>
          {settings.voice.cloudAsrEnabled && <p className="pet-chat-setting-note">常驻监听开启后，命中唤醒词前的录音片段也会发送至所选识别服务。</p>}
          {(!settings.voice.enabled || settings.quiet) && <p className="pet-chat-setting-note">{settings.quiet ? "免打扰期间已暂停语音唤醒。" : "请在高级设置中启用语音对话。"}</p>}
          <button type="button" onClick={() => open("petSettings")}>高级设置<ChevronRight size={16} aria-hidden="true" /></button>
        </div>
      </section>
      </>}
      <section className="pet-chat-settings-section">
        <h2>聊天服务</h2>
        <div className="pet-chat-settings-group">
          {serviceControls}
          <button type="button" onClick={onManageAi}>管理 AI 服务<ChevronRight size={16} aria-hidden="true" /></button>
        </div>
      </section>
    </div>}
    {page === "alerts" && alerts.page}
    {page === "skills" && <div className="pet-chat-skills">
      {skillsActions}
      <p className="pet-agent-intro">{mobile ? "通过聊天查询云枢中的资产、证书、备忘录和多云账号。" : "通过聊天调用本机能力；涉及电脑操作时会先请求确认。当前可查本地备忘录、身份验证器和多云账号，也支持调整屏幕亮度、创建桌面文件夹及少量电脑操作。更多文件与目录工具尚未接入。"}</p>
      <article className="pet-chat-settings-group">
        <h2><Box size={18} aria-hidden="true" />{mobile ? "云枢查询" : "本机指令"}</h2>
        {(mobile ? ["查云枢即将到期的证书", "查备忘录", "查多云账号", "查云服务器", "查余额"] : ["查备忘录", "查身份验证器", "查多云账号", "屏幕亮度调到 30%", "在桌面创建两个空文件夹", "在桌面新建一个 HTML 网页"]).map(prompt => <div key={prompt} className="pet-chat-skill-row">
          <span>{prompt}</span><button type="button" className="pet-chat-pill" disabled={!canTryLocal} aria-label={`试试${prompt}`} onClick={() => onTry(prompt)}>试试</button>
        </div>)}
      </article>
      {!mobile && <article className="pet-chat-settings-group">
        <h2><Terminal size={18} aria-hidden="true" />电脑操作</h2>
        {["锁定电脑", "打开文件资源管理器", "打开任务管理器"].map(prompt => <div key={prompt} className="pet-chat-skill-row">
          <span>{prompt}</span><button type="button" className="pet-chat-pill" disabled={!canTryLocal} aria-label={`试试${prompt}`} onClick={() => onTry(prompt)}>试试</button>
        </div>)}
        <small>关机与重启只在 Windows 桌面客户端提供，并会显示确认步骤。</small>
      </article>}
      {mobile && <article className="pet-chat-settings-group">
        <h2><Mic size={18} aria-hidden="true" />语音输入与播报</h2>
        <div className="pet-chat-skill-row"><span>配置第三方语音渠道和音色</span><button type="button" className="pet-chat-pill" onClick={() => onPageChange("general")}>设置</button></div>
      </article>}
      <article className="pet-chat-settings-group">
        <h2><MessageCircle size={18} aria-hidden="true" />聊天问答</h2>
        {["你会做什么？", "分享一个有趣的知识", "帮我整理今天的待办"].map(prompt => <div key={prompt} className="pet-chat-skill-row">
          <span>{prompt}</span><button type="button" className="pet-chat-pill" disabled={!canTry} onClick={() => onTry(prompt)}>试试</button>
        </div>)}
      </article>
      <article className="pet-chat-settings-group">
        <h2><Paperclip size={18} aria-hidden="true" />图片聊天</h2>
        <div className="pet-chat-skill-row"><span>{supportsImages ? "在聊天中选择、粘贴或拖入图片" : "在模型供应商中为当前模型开启视觉能力"}</span>
          <button type="button" className="pet-chat-pill" onClick={() => supportsImages ? onPageChange("chat") : mobile ? onManageAi() : open("settings")}>{supportsImages ? "去聊天" : "去设置"}</button>
        </div>
      </article>
      {!mobile && <>
      <article className="pet-chat-settings-group">
        <h2><Mic size={18} aria-hidden="true" />语音陪伴</h2>
        <div className="pet-chat-skill-row"><span>配置语音输入、播报和唤醒</span><button type="button" className="pet-chat-pill" onClick={() => onPageChange("general")}>设置</button></div>
      </article>
      <article className="pet-chat-settings-group">
        <h2><Bell size={18} aria-hidden="true" />桌面提醒</h2>
        <div className="pet-chat-skill-row"><span>配置生活提醒和桌宠互动</span><button type="button" className="pet-chat-pill" onClick={() => open("petSettings")}>设置</button></div>
      </article>
      </>}
    </div>}
    {page === "about" && <div className="pet-chat-about">
      <section className="pet-chat-about-hero" aria-label="桌宠信息">
        <div className="pet-chat-about-avatar">
          <PetPortrait appearance={settings.appearance} pose="happy" />
        </div>
        <div className="pet-chat-about-title">
          <strong>{name}</strong>
          <span className="pet-chat-about-badge">v{version}</span>
        </div>
        <p className="pet-chat-about-sub">云枢工具箱 · {mobile ? "移动端助手" : "桌面陪伴"}</p>
        <div className="pet-chat-about-actions">
          <button type="button" className="pet-chat-about-primary" onClick={onOpenAbout ?? (() => open("about"))}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>查看更新</span>
          </button>
          <button type="button" className="pet-chat-about-secondary" onClick={() => onPageChange("skills")}>
            <Box size={13} aria-hidden="true" />
            <span>{mobile ? "云枢技能" : "本机技能"}</span>
          </button>
        </div>
      </section>

      <section className="pet-chat-settings-section">
        <h2>版本与运行</h2>
        <div className="pet-chat-settings-group pet-chat-about-meta">
          <div className="pet-chat-about-row"><span>当前版本</span><strong>v{version}</strong></div>
          <div className="pet-chat-about-row"><span>当前形象</span><strong>{name}</strong></div>
          <div className="pet-chat-about-row"><span>所属产品</span><strong>云枢工具箱</strong></div>
          <div className="pet-chat-about-row"><span>运行环境</span><strong>{mobile ? (preview ? "H5 调试预览" : "移动端客户端") : "桌面客户端"}</strong></div>
        </div>
      </section>

      <section className="pet-chat-settings-section">
        <h2>核心能力</h2>
        <div className="pet-chat-about-grid">
          <button type="button" className="pet-chat-about-tile" onClick={() => onPageChange("chat")}>
            <span className="pet-chat-about-icon is-orange"><MessageCircle size={15} aria-hidden="true" /></span>
            <strong>对话问答</strong>
            <small>多轮会话与流式回复</small>
          </button>
          <button type="button" className="pet-chat-about-tile" onClick={() => onPageChange("skills")}>
            <span className="pet-chat-about-icon is-teal"><Box size={15} aria-hidden="true" /></span>
            <strong>{mobile ? "云枢技能" : "本机技能"}</strong>
            <small>资产查询与快捷指令</small>
          </button>
          <button type="button" className="pet-chat-about-tile" onClick={() => onPageChange("alerts")}>
            <span className="pet-chat-about-icon is-amber"><Bell size={15} aria-hidden="true" /></span>
            <strong>提醒监控</strong>
            <small>{alerts.count > 0 ? `${alerts.count} 项待处理` : "状态与异常提醒"}</small>
          </button>
          <button type="button" className="pet-chat-about-tile" onClick={() => onPageChange("general")}>
            <span className="pet-chat-about-icon is-blue"><Mic size={15} aria-hidden="true" /></span>
            <strong>语音陪伴</strong>
            <small>唤醒、识别与播报</small>
          </button>
        </div>
      </section>

      <section className="pet-chat-settings-section">
        <h2>快捷入口</h2>
        <div className="pet-chat-settings-group pet-settings-menu-card">
          <button type="button" className="pet-settings-row" onClick={() => onPageChange("records")}>
            <span className="pet-settings-icon is-blue"><History size={16} aria-hidden="true" /></span>
            <span className="pet-settings-copy"><strong>调用记录</strong><small>模型、本机操作与语音日志</small></span>
            <ChevronRight size={15} className="pet-settings-chevron" aria-hidden="true" />
          </button>
          <button type="button" className="pet-settings-row" onClick={() => onPageChange("general")}>
            <span className="pet-settings-icon is-orange"><LayoutGrid size={16} aria-hidden="true" /></span>
            <span className="pet-settings-copy"><strong>通用设置</strong><small>形象、提示词与语音服务</small></span>
            <ChevronRight size={15} className="pet-settings-chevron" aria-hidden="true" />
          </button>
          {!mobile && <button type="button" className="pet-settings-row" onClick={() => open("petSettings")}>
            <span className="pet-settings-icon is-slate"><Terminal size={16} aria-hidden="true" /></span>
            <span className="pet-settings-copy"><strong>高级设置</strong><small>桌宠行为、桌面提醒与交互偏好</small></span>
            <ChevronRight size={15} className="pet-settings-chevron" aria-hidden="true" />
          </button>}
        </div>
      </section>

      <details className="pet-chat-about-details">
        <summary><ShieldCheck size={14} aria-hidden="true" /><span>数据与隐私说明</span><ChevronRight size={14} aria-hidden="true" /></summary>
        <p>聊天记录与偏好保存在本机隔离存储中；调用第三方模型或云端语音服务时，仅发送本次对话所需内容。涉及关机、重启等敏感操作前均会请求确认。</p>
      </details>

      <p className="pet-chat-about-caption">云枢工具箱 · CloudHub Tools</p>
    </div>}
  </div>;
}
