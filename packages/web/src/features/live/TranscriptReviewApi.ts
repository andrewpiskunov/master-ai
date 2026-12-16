import type { LiveEvent, Proposal, SessionLogEntry, Utterance } from "@master-ai/shared";
import { ApiError, request } from "../../api/client.js";

export type JournalEntry = Omit<SessionLogEntry, "source"> & { source: "live" | "chat" | "manual" };
export type Page = { lines: Utterance[]; speakers: string[]; earlier: boolean; later: boolean };
export type Filters = { q?: string; speaker?: string; relevance?: string; around?: string };
export type Cursor = { direction: "before" | "after"; at: string; cursorId: string };
export type Preview = { system: string; text: string; signature: string };
type Selection = { eventIds: string[]; utteranceIds: string[] };
const path = (id: string) => `/api/documents/${encodeURIComponent(id)}`;

export function reviewError(error: unknown) {
  return error instanceof ApiError ? error.message : "Нет связи с сервером. Повторите попытку.";
}

export const reviewApi = {
  journal: (id: string, signal: AbortSignal) =>
    request<JournalEntry[]>(path(id) + "/live/journal", { signal }),
  page: (id: string, filters: Filters, cursor: Cursor | undefined, signal: AbortSignal) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    if (cursor) {
      query.delete("around");
      for (const [key, value] of Object.entries(cursor)) query.set(key, value);
    } else if (filters.around) query.set("limit", "12");
    return request<Page>(path(id) + "/live/utterances?" + query, { signal });
  },
  record: (id: string, utteranceId: string, title: string, important: boolean) =>
    request<LiveEvent>(path(id) + "/live/events", {
      method: "POST", body: JSON.stringify({ utteranceId, title, important }),
    }),
  preview: (id: string, selection: Selection, signal: AbortSignal) =>
    request<Preview>(path(id) + "/card-review", { method: "POST", body: JSON.stringify(selection), signal }),
  suggest: (id: string, selection: Selection, signature: string, signal: AbortSignal) =>
    request<{ proposals: Proposal[]; skipped: number }>(path(id) + "/card-review", {
      method: "POST", body: JSON.stringify({ ...selection, signature }), signal,
    }),
};
