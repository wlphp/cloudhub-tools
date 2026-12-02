import { nativeOnly } from "./base";

export type MobilePetChatSettings = { chatPrompt: string; harnessTraceEnabled: boolean };

export const mobilePetClient = {
  settings: () => nativeOnly<MobilePetChatSettings>("pet_mobile_chat_settings"),
  saveSettings: (input: MobilePetChatSettings) => nativeOnly<void>("pet_mobile_chat_save_settings", { input }),
};
