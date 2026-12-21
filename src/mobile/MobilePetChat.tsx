import { ArrowLeft, Bell, Info, LayoutGrid, MoreHorizontal, Settings } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { PetChat, type PetChatModelChoice, type PetChatPage, type PetVoiceTurn } from "../features/desktop-pet/PetChat";
import { petChatPageTitles, petChatParentPage } from "../features/desktop-pet/PetChatSettings";
import { petChatCopyTarget, petChatMenuItems } from "../features/desktop-pet/petChatMenu";
import { platformErrorMessage, runningInTauri } from "../platform/api";
import { certificatesClient } from "../platform/clients/certificates";
import { defaultPetSettings, desktopPetClient, type PetChatSession, type PetChatTurn, type PetSettings } from "../platform/clients/desktopPet";
import { mobilePetClient, type MobilePetChatSettings, type MobilePetVoiceSettings as VoiceSettings } from "../platform/clients/mobilePet";
import { ConfirmDialog } from "../shared/ConfirmDialog";
import { ContextMenu } from "../shared/ContextMenu";
import { certificateHealth } from "./certificate-health";
import { MobilePetVoiceSettings } from "./MobilePetVoiceSettings";
import { useMobilePetPlayback } from "./useMobilePetPlayback";
import "../features/desktop-pet/desktop-pet.css";
import "./mobile-pet-chat.css";

let previewSettings: MobilePetChatSettings = { chatPrompt: "", harnessTraceEnabled: false };
const defaultMobileVoice: VoiceSettings = {
  asrProfileId: "", asrModel: "whisper-1", asrPath: "", ttsProfileId: "", ttsVoice: "冰糖", speak: false, autoSend: false,
};
const previewSessions: PetChatSession[] = [{ id: "default", title: "默认对话", workspacePath: "", updatedAt: 0 }];
const previewHistory = new Map<string, PetChatTurn[]>();
const previewRequests = new Map<string, () => void>();
let previewId = 0;
let lastModelChoice: PetChatModelChoice | undefined;
const ignore = () => {};
const voiceActivity = { listening: false, listeningError: "", recognizing: false, processing: false, playing: false };

function manageAi(section: string) {
  if (section === "aiSettings") window.dispatchEvent(new Event("cloudhub-ai-settings"));
  return Promise.resolve();
}

const previewApi: typeof desktopPetClient = {
  ...desktopPetClient,
  open: manageAi,
  async chatServices() {
    return [{ id: "preview", name: "H5 调试", model: "预览模型", models: ["预览模型", "预览模型 2"], visionModels: ["预览模型"], revision: 0, supportsImages: true, supportsMimoSpeech: true }];
  },
  async chatSessions() { return [...previewSessions]; },
  async createChatSession(title) {
    const session = { id: `preview-${++previewId}`, title: title || "新对话", workspacePath: "", updatedAt: Date.now() };
    previewSessions.unshift(session);
    return session;
  },
  async deleteChatSession(id) {
    const index = previewSessions.findIndex(session => session.id === id && session.id !== "default");
    if (index < 0) return;
    previewSessions.splice(index, 1);
    previewHistory.delete(id);
  },
  async chatHistory(before, id = "default") {
    const all = (previewHistory.get(id) ?? []).filter(turn => before === undefined || Number(turn.id) < before);
    return { turns: all.slice(-9), hasOlder: all.length > 9 };
  },
  async clearChatHistory(id) { if (id) previewHistory.delete(id); else previewHistory.clear(); },
  async chatLookup(message, hasImage) {
    if (hasImage || !/^(?:请|帮我)?(?:查|查看|查询)(?:一下)?(?:云枢)?即将到期的证书[。？?！!]*$/.test(message.trim())) return null;
    const now = Date.now();
    const expiring = (await certificatesClient.summaries())
      .filter(item => certificateHealth(item, now).key === "expiring")
      .sort((first, second) => (first.notAfter ?? 0) - (second.notAfter ?? 0));
    const lines = expiring.slice(0, 8).map(item => `· ${item.primaryDomain}，${certificateHealth(item, now).days} 天后到期`);
    return `【H5 调试 · 证书缓存】\n未来 30 天内到期的证书共 ${expiring.length} 张。\n${lines.join("\n")}`;
  },
  async chatStream(id, service, message, onDelta, image, model, _compactContext, _limitResponse, attachment, sessionId = "default") {
    const step = { id: 1, tool: "model", title: "模拟模型请求", state: "running" } as const;
    onDelta({ text: "", status: "正在模拟回复…", step });
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(resolve, 900);
      previewRequests.set(id, () => { window.clearTimeout(timer); reject(new Error("聊天已停止")); });
    }).finally(() => { previewRequests.delete(id); });
    const attachmentStatus = image ? "已收到图片。" : attachment ? "已收到附件。" : "已收到消息。";
    const reply = `H5 调试回复 · ${model || service.model}\n${attachmentStatus}可继续测试切换会话、模型和查看步骤。`;
    const turn = { id: ++previewId, user: message, reply, image: image?.dataUrl, attachment };
    const existing = previewHistory.get(sessionId) ?? [];
    previewHistory.set(sessionId, [...existing.slice(-99), turn]);
    onDelta({ text: "", step: { ...step, state: "completed" } });
    return turn;
  },
  async cancelChat(id) { previewRequests.get(id)?.(); },
};

const mobileApi = runningInTauri ? { ...desktopPetClient, open: manageAi, voiceTranscribe: mobilePetClient.transcribe } : previewApi;

function toPetSettings(chat: MobilePetChatSettings): PetSettings {
  return {
    ...defaultPetSettings,
    chatPrompt: chat.chatPrompt,
    harnessTraceEnabled: chat.harnessTraceEnabled,
    appearance: chat.appearance ?? "alpaca",
    voice: { ...defaultPetSettings.voice, enabled: true, speak: !!chat.voice?.speak, autoSend: !!chat.voice?.autoSend },
  };
}

export default function MobilePetChat({ onBack, onOpenAbout, alerts, toolLink }: {
  onBack: () => void; onOpenAbout: () => void; alerts: { count: number; page: ReactNode };
  toolLink: (scope: string) => { label: string; open: () => void } | undefined;
}) {
  const [page, setPage] = useState<PetChatPage>("chat");
  const [sessionTriggerSlot, setSessionTriggerSlot] = useState<HTMLDivElement | null>(null);
  const [sessionNewSlot, setSessionNewSlot] = useState<HTMLSpanElement | null>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const title = page === "chat" ? "小小驼" : page === "about" ? "关于小小驼" : page === "skills" ? "云枢技能" : petChatPageTitles[page];
  const parentPage = petChatParentPage(page);
  const backLabel = page === "chat" ? "返回我的" : parentPage === "chat" ? "返回聊天" : parentPage === "records" ? "返回记录" : "返回设置";
  useEffect(() => { if (page !== "chat") pageHeading.current?.focus({ preventScroll: true }); }, [page]);
  const [settings, setSettings] = useState(() => toPetSettings(previewSettings));
  const [voiceSettings, setVoiceSettings] = useState(() => previewSettings.voice ?? defaultMobileVoice);
  const [pendingVoice, setPendingVoice] = useState<PetVoiceTurn>();
  const playback = useMobilePetPlayback();
  const [settingsReady, setSettingsReady] = useState(!runningInTauri);
  const [settingsError, setSettingsError] = useState("");
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; copyText?: string; more?: boolean } | null>(null);
  const press = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState("");
  const [historyVersion, setHistoryVersion] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(() => window.visualViewport?.height);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setViewportHeight(viewport.height);
    viewport.addEventListener("resize", update);
    return () => viewport.removeEventListener("resize", update);
  }, []);

  useEffect(() => {
    if (!runningInTauri) return;
    let active = true;
    void mobilePetClient.settings().then(value => {
      if (active) {
        setSettings(toPetSettings(value));
        setVoiceSettings(value.voice ?? defaultMobileVoice);
        setSettingsReady(true);
      }
    }).catch(reason => { if (active) setSettingsError(platformErrorMessage(reason, "无法读取聊天设置")); });
    return () => { active = false; };
  }, []);

  async function saveSettings(next: PetSettings, voices = voiceSettings) {
    const input = { chatPrompt: next.chatPrompt ?? "", harnessTraceEnabled: !!next.harnessTraceEnabled, appearance: next.appearance, voice: voices };
    if (runningInTauri) await mobilePetClient.saveSettings(input);
    else previewSettings = input;
    setSettings(toPetSettings(input));
    setVoiceSettings(voices);
  }

  const canSpeak = !runningInTauri || !!voiceSettings.ttsProfileId;
  function speak(text: string, done: () => void, manual = false) {
    if (!canSpeak || (!manual && !voiceSettings.speak)) { done(); return; }
    if (manual) {
      if (playback.playing) { playback.interrupt(); done(); return; }
      playback.preparePlayback();
    }
    void playback.speak(text).catch(reason => setNotice(platformErrorMessage(reason))).finally(done);
  }

  function previewVoice(preset: VoiceSettings["ttsVoice"]) {
    playback.interrupt();
    playback.preparePlayback();
    return playback.speak("你好，我是小小驼。很高兴为你查询云枢资产。", preset);
  }

  function cancelPress() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  }

  useEffect(() => cancelPress, []);

  function startPress(event: PointerEvent<HTMLElement>) {
    cancelPress();
    const { target, pointerType, pointerId, clientX, clientY } = event;
    if (pointerType !== "touch" || !event.isPrimary || !(target instanceof Element)
      || target.closest("button, a, input, select, textarea, label, summary, .pet-panel-titlebar, .pet-chat-composer")
      || page !== "chat") return;
    press.current = {
      id: pointerId, x: clientX, y: clientY,
      timer: window.setTimeout(() => {
        press.current = null;
        setMenu({ x: clientX, y: clientY, copyText: petChatCopyTarget(target) });
      }, 500),
    };
  }

  async function clearHistory() {
    setClearing(true);
    setClearError("");
    try {
      await mobileApi.clearChatHistory();
      setHistoryVersion(current => current + 1);
      setClearOpen(false);
    } catch (reason) { setClearError(platformErrorMessage(reason)); }
    finally { setClearing(false); }
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setNotice("已复制到剪贴板"); }
    catch { setNotice("复制失败，请选中文字后手动复制。"); }
  }

  return <section className="mobile-pet-chat pet-stage" aria-label="小小驼" style={viewportHeight ? { maxHeight: `calc(${viewportHeight}px - env(safe-area-inset-top, 0px))` } : undefined}>
    <div className="pet-floating-card pet-chat-card" data-page={page} onPointerDown={startPress}
      onPointerMove={event => { const start = press.current; if (start && event.pointerId === start.id && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancelPress(); }}
      onPointerUp={cancelPress} onPointerCancel={cancelPress} onPointerLeave={cancelPress}
      onContextMenu={event => {
        const target = event.target;
        if (!(target instanceof Element) || target.closest("input, textarea, select")) return;
        if (target.closest(".pet-panel-titlebar, .pet-chat-composer")) {
          event.preventDefault();
          cancelPress();
          return;
        }
        if (page !== "chat") return;
        event.preventDefault();
        cancelPress();
        setMenu({ x: event.clientX, y: event.clientY, copyText: petChatCopyTarget(target) });
      }}>
      <header className="pet-panel-titlebar">
        <button type="button" aria-label={backLabel} onClick={page === "chat" ? onBack : () => setPage(parentPage)}><ArrowLeft size={20} aria-hidden="true" /></button>
        <div className="mobile-pet-title-stack">
          <h1 ref={pageHeading} tabIndex={-1}><span>{title}</span></h1>
          {page === "chat" && <div className="mobile-pet-session-slot" ref={setSessionTriggerSlot} />}
        </div>
        {page === "chat" && <div className="mobile-pet-header-actions">
          <span className="mobile-pet-new-slot" ref={setSessionNewSlot} />
          <button type="button" aria-label="聊天操作" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.left, y: rect.bottom });
          }}><MoreHorizontal size={20} aria-hidden="true" /></button>
          <button type="button" aria-label="聊天设置" onClick={() => setPage("settings")}><Settings size={20} aria-hidden="true" /></button>
        </div>}
      </header>
      {settingsError && <p className="pet-chat-error" role="alert">{settingsError}</p>}
      {notice && <p className="mobile-pet-preview" role="status">{notice}</p>}
      <PetChat mobile initialModelChoice={lastModelChoice} onModelChoice={choice => { lastModelChoice = choice; }} preview={!runningInTauri} client={mobileApi} page={page} onPageChange={setPage} visible settings={settings} settingsReady={settingsReady} onSettingsSave={saveSettings} onOpenAbout={onOpenAbout} toolLink={toolLink}
        mobileSessionSlots={{ trigger: sessionTriggerSlot, newAction: sessionNewSlot }}
        mobileVoice={{
          ready: !runningInTauri || !!voiceSettings.asrProfileId, canSpeak, preparePlayback: playback.preparePlayback,
          settings: <MobilePetVoiceSettings value={voiceSettings} ready={settingsReady} preview={!runningInTauri} loadServices={mobileApi.chatServices}
            onSave={value => saveSettings(settings, value)} onPreview={previewVoice} />,
        }}
        skillsActions={null} alerts={alerts} historyVersion={historyVersion} clearingHistory={clearOpen}
        pendingVoice={pendingVoice} voiceActivity={{ ...voiceActivity, playing: playback.playing }} onVoiceConsumed={() => setPendingVoice(undefined)}
        onVoiceTranscript={text => setPendingVoice({ text, autoSend: voiceSettings.autoSend })}
        voiceDraftText="" onVoiceDraftSend={ignore} onVoiceDraftCancel={ignore}
        onPrepareSentence={async () => {}} onSpeakSentence={(text, done) => speak(text, done)} onInterruptSpeech={playback.interrupt}
        onVoiceReplyDone={ignore} onVoiceError={setNotice} onReplay={(text, done) => speak(text, done, true)} onVoicePreview={async () => {}}
        onComputerCommand={async () => "手机端可提供操作说明。"} />
    </div>
    {menu && <ContextMenu key={menu.more ? "more" : "main"} className="mobile-pet-context-menu" x={menu.x} y={menu.y} label={menu.more ? "小小驼更多操作" : "小小驼聊天窗口操作"} onClose={() => setMenu(null)}
      items={menu.more ? [
        { id: "general", label: "通用设置", icon: <LayoutGrid size={16} aria-hidden="true" />, onSelect: () => setPage("general") },
        { id: "alerts", label: "查看提醒", icon: <Bell size={16} aria-hidden="true" />, onSelect: () => setPage("alerts") },
        { id: "about", label: "关于小小驼", icon: <Info size={16} aria-hidden="true" />, onSelect: () => setPage("about") },
      ] : petChatMenuItems({
        page, copyText: menu.copyText, onCopy: text => void copy(text), onPage: setPage, onClose: onBack,
        onMore: () => setMenu({ ...menu, more: true }),
        onClear: () => { setClearError(""); setClearOpen(true); },
      })} />}
    {clearOpen && <ConfirmDialog title="清空聊天记录" message="确定永久删除小小驼所有会话的消息和已发送图片？" tone="danger" confirmLabel="清空聊天记录" busy={clearing} error={clearError} onResolve={confirmed => { if (confirmed) void clearHistory(); else setClearOpen(false); }} />}
  </section>;
}
