import type { SpeechSettingsView, SpeechUpdate } from "@master-ai/shared";
import { request } from "./client.js";

const path = "/api/speech";

export const speechApi = {
  get: () => request<SpeechSettingsView>(path),
  save: (input: SpeechUpdate) => request<SpeechSettingsView>(path, { method: "PUT", body: JSON.stringify(input) }),
  test: () => request<{ ok: boolean; ms: number; message: string }>(path + "/test", { method: "POST" }),
};
