const presets: Array<{ match: string; models: string[]; path?: string }> = [
  { match: "minimax", models: ["asr-1.0"], path: "/v1/speech_to_text" },
  { match: "siliconflow", models: ["FunAudioLLM/SenseVoiceSmall"] },
  { match: "api.openai.com", models: ["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"] },
];

export function petAsrPreset(baseUrl?: string) {
  const address = baseUrl?.toLowerCase() ?? "";
  return presets.find(preset => address.includes(preset.match));
}
