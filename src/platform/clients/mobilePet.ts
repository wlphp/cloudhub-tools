import { nativeOnly } from "./base";
import type { PetSettings } from "./desktopPet";

export type MobilePetVoiceSettings = {
  asrProfileId: string; asrModel: string; asrPath: string; ttsProfileId: string;
  ttsVoice: "冰糖" | "茉莉"; speak: boolean; autoSend: boolean;
};
export type MobilePetChatSettings = { chatPrompt: string; harnessTraceEnabled: boolean; appearance?: PetSettings["appearance"] | null; voice?: MobilePetVoiceSettings };

export const mobilePetClient = {
  settings: () => nativeOnly<MobilePetChatSettings>("pet_mobile_chat_settings"),
  saveSettings: (input: MobilePetChatSettings) => nativeOnly<void>("pet_mobile_chat_save_settings", { input }),
  transcribe: (audio: string) => nativeOnly<string | null>("pet_mobile_voice_transcribe", { audio }),
  synthesize: (text: string, preset?: MobilePetVoiceSettings["ttsVoice"]) => nativeOnly<string>("pet_mobile_voice_synthesize", { text, preset }),
};
