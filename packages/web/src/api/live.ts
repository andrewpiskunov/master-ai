import {
  LiveAnalysisSchema, LiveSettingsSchema, LiveStateSchema, SpeechSettingsSchema, UtteranceResultSchema, UtteranceSchema,
  type LiveSettings, type SpeechSettingsView, type SpeechSource,
} from "@master-ai/shared";
import { request } from "./client.js";

const path = (sessionId: string) => `/api/documents/${encodeURIComponent(sessionId)}/live`;
const utterances = (id: string) => `${path(id)}/utterances`;
const event = (id: string, eventId: string) => `${path(id)}/events/${encodeURIComponent(eventId)}`;

// DELETE может вернуть 204 без JSON.
async function change(url: string, method: "DELETE" | "PATCH" | "PUT", data?: unknown) {
  const res = await fetch(url, {
    method,
    ...(data !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(data) }),
  });
  if (!res.ok) throw new Error("Не удалось сохранить изменения. Повторите попытку.");
}

export const liveApi = {
  state: async (id: string) => LiveStateSchema.parse(await request(path(id))),
  speech: async () => {
    const view = await request<SpeechSettingsView>("/api/speech");
    return { ...view, settings: SpeechSettingsSchema.nullable().parse(view.settings) };
  },
  testSpeech: () => request<{ ok?: boolean; message?: string }>("/api/speech/test", { method: "POST" }),
  settings: (id: string, settings: LiveSettings) =>
    change(`${path(id)}/settings`, "PUT", LiveSettingsSchema.parse(settings)),
  recognize: async (id: string, source: SpeechSource, startedAt: number, endedAt: number, body: ArrayBuffer, signal: AbortSignal) => {
    const query = new URLSearchParams({ source, startedAt: new Date(startedAt).toISOString(), endedAt: new Date(endedAt).toISOString() });
    return UtteranceResultSchema.parse(await request(`${utterances(id)}?${query}`, {
      method: "POST", headers: { "content-type": "audio/wav" }, body, signal,
    }));
  },
  analyze: async (id: string, force: boolean, signal: AbortSignal) =>
    LiveAnalysisSchema.parse(await request(`${path(id)}/analyze`, { method: "POST", body: JSON.stringify({ force }), signal })),
  speaker: (id: string, uid: string, speaker: string | null) =>
    change(`${utterances(id)}/${encodeURIComponent(uid)}`, "PATCH", UtteranceSchema.pick({ speaker: true }).parse({ speaker })),
  remove: (id: string, uid: string) => change(`${utterances(id)}/${encodeURIComponent(uid)}`, "DELETE"),
  clear: (id: string) => change(utterances(id), "DELETE"),
  important: (id: string, eventId: string, important: boolean) => change(event(id, eventId), "PATCH", { important }),
  deleteEvent: (id: string, eventId: string) => change(event(id, eventId), "DELETE"),
};
