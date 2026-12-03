import { useEffect, useRef, useState } from "react";
import { runningInTauri } from "../platform/api";
import { mobilePetClient, type MobilePetVoiceSettings } from "../platform/clients/mobilePet";

export function useMobilePetPlayback() {
  const [playing, setPlaying] = useState(false);
  const context = useRef<AudioContext | null>(null);
  const source = useRef<AudioBufferSourceNode | null>(null);
  const generation = useRef(0);

  function interrupt() {
    generation.current++;
    if (!runningInTauri) window.speechSynthesis?.cancel();
    source.current?.stop();
    source.current = null;
    setPlaying(false);
  }

  useEffect(() => () => {
    generation.current++;
    if (!runningInTauri) window.speechSynthesis?.cancel();
    void context.current?.close();
  }, []);

  function preparePlayback() {
    if (!runningInTauri || typeof AudioContext === "undefined") return;
    try {
      context.current ??= new AudioContext();
      if (context.current.state === "suspended") void context.current.resume().catch(() => {});
    } catch { /* 播放失败由 speak 显示，可继续文字聊天。 */ }
  }

  async function speak(text: string, preset?: MobilePetVoiceSettings["ttsVoice"]) {
    const plain = text.replace(/\x60{3}[\s\S]*?\x60{3}/g, "代码片段。").trim();
    if (!plain) return;
    const epoch = ++generation.current;
    setPlaying(true);
    try {
      if (!runningInTauri) {
        if (!window.speechSynthesis) throw new Error("此浏览器没有可用的语音播报");
        await new Promise<void>((resolve, reject) => {
          const utterance = new SpeechSynthesisUtterance(plain);
          utterance.lang = "zh-CN";
          utterance.onend = () => resolve();
          utterance.onerror = () => {
            if (epoch !== generation.current) resolve();
            else reject(new Error("H5 语音播报失败"));
          };
          window.speechSynthesis.speak(utterance);
        });
        return;
      }
      if (!context.current) throw new Error("请点击朗读以启用手机播放");
      const audioContext = context.current;
      const chunks = Array.from(plain);
      for (let offset = 0; offset < chunks.length && epoch === generation.current; offset += 480) {
        const wave = await mobilePetClient.synthesize(chunks.slice(offset, offset + 480).join(""), preset);
        if (epoch !== generation.current) return;
        const bytes = Uint8Array.from(atob(wave), value => value.charCodeAt(0));
        const buffer = await audioContext.decodeAudioData(bytes.buffer);
        if (epoch !== generation.current) return;
        await new Promise<void>(resolve => {
          const playback = audioContext.createBufferSource();
          playback.buffer = buffer;
          playback.connect(audioContext.destination);
          playback.onended = () => {
            playback.disconnect();
            if (source.current === playback) source.current = null;
            resolve();
          };
          source.current = playback;
          playback.start();
        });
      }
    } finally {
      if (epoch === generation.current) setPlaying(false);
    }
  }
  return { playing, interrupt, preparePlayback, speak };
}
