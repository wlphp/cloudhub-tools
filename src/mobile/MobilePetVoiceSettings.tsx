import { useEffect, useState } from "react";
import { petAsrPreset } from "../features/desktop-pet/petAsrPreset";
import { platformErrorMessage } from "../platform/api";
import { aiClient, type AiProfile } from "../platform/clients/ai";
import type { PetChatService } from "../platform/clients/desktopPet";
import type { MobilePetVoiceSettings as VoiceSettings } from "../platform/clients/mobilePet";

export function MobilePetVoiceSettings({ value, ready, preview, loadServices, onSave, onPreview }: {
  value: VoiceSettings;
  ready: boolean;
  preview: boolean;
  loadServices: () => Promise<PetChatService[]>;
  onSave: (settings: VoiceSettings) => Promise<void>;
  onPreview: (preset: VoiceSettings["ttsVoice"]) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [services, setServices] = useState<PetChatService[]>([]);
  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => { setDraft(value); }, [value]);
  useEffect(() => {
    let active = true;
    void Promise.all([loadServices(), preview ? Promise.resolve([]) : aiClient.list()]).then(([items, availableProfiles]) => {
      if (active) { setServices(items); setProfiles(availableProfiles); }
    })
      .catch(reason => { if (active) setError(platformErrorMessage(reason)); });
    return () => { active = false; };
  }, [loadServices, preview]);

  const update = <K extends keyof VoiceSettings>(field: K, next: VoiceSettings[K]) => {
    setDraft(old => ({ ...old, [field]: next }));
    setSaved(false);
  };
  const presetFor = (id: string) => petAsrPreset(profiles.find(profile => profile.id === id)?.baseUrl);
  const modelOptions = presetFor(draft.asrProfileId)?.models;
  function selectAsrProfile(id: string) {
    const preset = presetFor(id);
    setDraft(old => ({ ...old, asrProfileId: id, asrModel: preset?.models[0] ?? "whisper-1", asrPath: preset?.path ?? "" }));
    setSaved(false);
  }
  async function save() {
    setSaving(true);
    setError("");
    try {
      await onSave({ ...draft, asrModel: draft.asrModel.trim(), asrPath: draft.asrPath.trim() });
      setSaved(true);
    } catch (reason) { setError(platformErrorMessage(reason)); }
    finally { setSaving(false); }
  }

  const channelOptions = (items: PetChatService[], selected: string) => <>
    <option value="">请选择渠道</option>
    {selected && !items.some(item => item.id === selected) && <option value={selected} disabled>此渠道已停用或不可用</option>}
    {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
  </>;

  return <section className="pet-chat-settings-section">
    <h2>语音输入与播报</h2>
    <fieldset className="pet-chat-settings-group mobile-pet-voice-settings" disabled={!ready || saving}>
      <p>{preview ? "H5 调试使用示例转写和浏览器语音。"
        : "主动录音会发送到所选转写渠道。开启自动播报后，回复文本会发送到所选 MiMo 渠道。"}</p>
      <label>识别渠道<select value={draft.asrProfileId} onChange={event => selectAsrProfile(event.target.value)}>
        {channelOptions(services, draft.asrProfileId)}
      </select></label>
      <label>识别模型<input value={draft.asrModel} maxLength={80} list={modelOptions ? "mobile-pet-asr-models" : undefined} onChange={event => update("asrModel", event.target.value)} /></label>
      {modelOptions && <datalist id="mobile-pet-asr-models">{modelOptions.map(model => <option key={model} value={model} />)}</datalist>}
      <details>
        <summary>高级设置</summary>
        <label>接口路径<input value={draft.asrPath} maxLength={250} placeholder="默认 /audio/transcriptions" onChange={event => update("asrPath", event.target.value)} /></label>
        <p>自定义路径沿用所选渠道的 HTTPS 域名。</p>
      </details>
      <label className="pet-chat-setting-toggle"><span>识别后自动发送</span><input type="checkbox" role="switch" checked={draft.autoSend} onChange={event => update("autoSend", event.target.checked)} /></label>
      <label>播报渠道<select value={draft.ttsProfileId} onChange={event => update("ttsProfileId", event.target.value)}>
        {channelOptions(services.filter(item => item.supportsMimoSpeech), draft.ttsProfileId)}
      </select></label>
      <label>MiMo 音色<select value={draft.ttsVoice} onChange={event => update("ttsVoice", event.target.value as VoiceSettings["ttsVoice"])}>
        <option>冰糖</option><option>茉莉</option>
      </select></label>
      <label className="pet-chat-setting-toggle"><span>自动播报回复</span><input type="checkbox" role="switch" checked={draft.speak} onChange={event => update("speak", event.target.checked)} /></label>
      {error && <p className="pet-chat-error" role="alert">{error}</p>}
      {saved && <p role="status">已保存语音设置</p>}
      <div className="mobile-pet-voice-actions">
        <button type="button" className="pet-chat-pill" disabled={!preview && (!value.ttsProfileId || draft.ttsProfileId !== value.ttsProfileId)}
          onClick={() => { setError(""); void onPreview(draft.ttsVoice).catch(reason => setError(platformErrorMessage(reason))); }}>试听音色</button>
        <button type="button" className="pet-chat-pill" onClick={() => void save()}>保存语音设置</button>
      </div>
    </fieldset>
  </section>;
}
