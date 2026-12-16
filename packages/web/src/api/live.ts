import {
  LiveAnalysisSchema, LiveSettingsSchema, LiveStateSchema, UtteranceResultSchema, UtteranceSchema,
  type LiveSettings, type SpeechSource,
} from "@master-ai/shared";
import { request } from "./client.js";

const path = (sessionId: string) => `/api/documents/${encodeURIComponent(sessionId)}/live`;
const utterances = (id: string) => `${path(id)}/utterances`;
const event = (id: string, eventId: string) => `${path(id)}/events/${encodeURIComponent(eventId)}`;

const change = (url: string, method: "DELETE" | "PATCH" | "PUT", data?: unknown) =>
  request<unknown>(url, { method, ...(data !== undefined && { body: JSON.stringify(data) }) });

export const liveApi = {
  state: async (id: string) => LiveStateSchema.parse(await request(path(id))),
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
  renameEvent: (id: string, eventId: string, title: string) => change(event(id, eventId), "PATCH", { title }),
  deleteEvent: (id: string, eventId: string) => change(event(id, eventId), "DELETE"),
};
