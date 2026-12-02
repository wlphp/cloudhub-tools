import { ArrowLeft, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { PetChat, type PetChatModelChoice, type PetChatPage } from "../features/desktop-pet/PetChat";
import { PetPortrait } from "../features/desktop-pet/PetPortrait";
import { platformErrorMessage, runningInTauri } from "../platform/api";
import { certificatesClient } from "../platform/clients/certificates";
import { defaultPetSettings, desktopPetClient, type PetChatSession, type PetChatTurn, type PetSettings } from "../platform/clients/desktopPet";
import { mobilePetClient, type MobilePetChatSettings } from "../platform/clients/mobilePet";
import { certificateHealth } from "./certificate-health";
import "../features/desktop-pet/desktop-pet.css";
import "./mobile-pet-chat.css";

let previewSettings: MobilePetChatSettings = { chatPrompt: "", harnessTraceEnabled: false };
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
    return [{ id: "preview", name: "H5 调试", model: "预览模型", models: ["预览模型", "预览模型 2"], revision: 0, supportsImages: true, supportsMimoSpeech: false }];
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
  async clearChatHistory(id = "default") { previewHistory.delete(id); },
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

const mobileApi = runningInTauri ? { ...desktopPetClient, open: manageAi } : previewApi;

function toPetSettings(chat: MobilePetChatSettings): PetSettings {
  return {
    ...defaultPetSettings,
    ...chat,
    voice: { ...defaultPetSettings.voice, enabled: false, speak: false },
  };
}

export default function MobilePetChat({ onBack }: { onBack: () => void }) {
  const [page, setPage] = useState<PetChatPage>("chat");
  const [settings, setSettings] = useState(() => toPetSettings(previewSettings));
  const [settingsReady, setSettingsReady] = useState(!runningInTauri);
  const [settingsError, setSettingsError] = useState("");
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
      if (active) { setSettings(toPetSettings(value)); setSettingsReady(true); }
    }).catch(reason => { if (active) setSettingsError(platformErrorMessage(reason, "无法读取聊天设置")); });
    return () => { active = false; };
  }, []);

  async function saveSettings(next: PetSettings) {
    const input = { chatPrompt: next.chatPrompt ?? "", harnessTraceEnabled: !!next.harnessTraceEnabled };
    if (runningInTauri) await mobilePetClient.saveSettings(input);
    else previewSettings = input;
    setSettings(toPetSettings(input));
  }

  return <section className="mobile-pet-chat pet-stage" aria-label="小小驼" style={viewportHeight ? { maxHeight: `calc(${viewportHeight}px - env(safe-area-inset-top, 0px))` } : undefined}>
    <div className="pet-floating-card pet-chat-card">
      <header className="pet-panel-titlebar">
        <button type="button" aria-label="返回我的" onClick={onBack}><ArrowLeft size={20} aria-hidden="true" /></button>
        <h1><PetPortrait appearance="alpaca" /><span>小小驼</span></h1>
        {page === "chat" && <button type="button" aria-label="聊天设置" onClick={() => setPage("settings")}><Settings size={20} aria-hidden="true" /></button>}
      </header>
      {!runningInTauri && <p className="mobile-pet-preview">H5 调试 · 模型回复为模拟结果</p>}
      {settingsError && <p className="pet-chat-error" role="alert">{settingsError}</p>}
      <PetChat mobile initialModelChoice={lastModelChoice} onModelChoice={choice => { lastModelChoice = choice; }} preview={!runningInTauri} client={mobileApi} page={page} onPageChange={setPage} visible settings={settings} settingsReady={settingsReady} onSettingsSave={saveSettings}
        skillsActions={null} alerts={{ count: 0, page: null }} historyVersion={0} clearingHistory={false}
        pendingVoice={undefined} voiceActivity={voiceActivity} onVoiceConsumed={ignore} onVoiceTranscript={ignore}
        voiceDraftText="" onVoiceDraftSend={ignore} onVoiceDraftCancel={ignore}
        onPrepareSentence={async () => {}} onSpeakSentence={(_text, done) => done()} onInterruptSpeech={ignore}
        onVoiceReplyDone={ignore} onVoiceError={ignore} onReplay={(_text, done) => done()} onVoicePreview={async () => {}}
        onComputerCommand={async () => "手机端可提供操作说明。"} />
    </div>
  </section>;
}
