import type { LocalModel, SpeechModel, SpeechSettingsView, SpeechUpdate } from "@master-ai/shared";
import { request } from "./client.js";

const path = "/api/speech";
const local = "/api/local-speech";
const change = (url: string, method: string, data?: object, signal?: AbortSignal) =>
  request<SpeechSettingsView>(url, { method, body: JSON.stringify(data), signal });

export const speechApi = {
  get: () => request<SpeechSettingsView>(path),
  save: (input: SpeechUpdate, signal: AbortSignal) => change(path, "PUT", input, signal),
  select: (model: SpeechModel) => change(path, "PATCH", { model }),
  language: (language: string) => change(path, "PATCH", { language }),
  download: (model: LocalModel) => change(local + "/install", "POST", { model }),
  cancel: () => change(local + "/cancel", "POST"),
  remove: (model: LocalModel) => change(local + "/models/" + model, "DELETE"),
  prepare: (fingerprint: string, signal: AbortSignal) => request<unknown>(path + "/prepare", {
    method: "POST", body: JSON.stringify({ fingerprint }), signal,
  }),
};
