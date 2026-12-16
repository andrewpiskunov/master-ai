import type {
  BookDetails, GameSystem, GameSystemDetails, GameSystemSummary, RuleHit, SystemDraft, SystemRule,
} from "@master-ai/shared";
import { ApiError, request } from "./client.js";

const path = (id: string) => `/api/systems/${encodeURIComponent(id)}`;
const bookPath = (id: string, bookId: string) => `${path(id)}/books/${encodeURIComponent(bookId)}`;

export const systemsApi = {
  list: () => request<GameSystemSummary[]>("/api/systems"),
  get: (id: string) => request<GameSystemDetails>(path(id)),
  definition: (id: string) => request<GameSystem>(`${path(id)}/definition`),
  create: (name: string, edition: string) =>
    request<GameSystemDetails>("/api/systems", { method: "POST", body: JSON.stringify({ name, edition }) }),
  update: (id: string, definition: GameSystem) =>
    request<GameSystemDetails>(path(id), { method: "PUT", body: JSON.stringify(definition) }),
  copy: (id: string) => request<GameSystemDetails>(path(id) + "/copy", { method: "POST" }),
  async draft(id: string, campaignId: string | undefined, signal: AbortSignal, onSelected: () => void): Promise<SystemDraft> {
    const response = await fetch(path(id) + "/draft", {
      method: "POST", signal, body: JSON.stringify({ campaignId }),
      headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    });
    if (!response.ok) throw new ApiError(response.status, (await response.json()).error);
    onSelected();
    const result = JSON.parse((await response.text()).trim().split("\n").at(-1)!);
    if (result.error) throw new ApiError(502, result.error);
    return result;
  },
  delete: (id: string) => request<{ deleted: boolean }>(path(id), { method: "DELETE" }),
  upload: (id: string, file: File, signal: AbortSignal) =>
    request<BookDetails>(`${path(id)}/books?name=${encodeURIComponent(file.name)}`, {
      method: "POST", body: file, signal, headers: { "content-type": "application/octet-stream" },
    }),
  book: (id: string, bookId: string) => request<BookDetails>(bookPath(id, bookId)),
  saveBook: (id: string, bookId: string, title: string, excluded: string[]) =>
    request<BookDetails>(bookPath(id, bookId), { method: "PUT", body: JSON.stringify({ title, excluded }) }),
  deleteBook: (id: string, bookId: string) =>
    request<{ deleted: boolean }>(bookPath(id, bookId), { method: "DELETE" }),
  search: (id: string, q: string) => request<RuleHit[]>(`${path(id)}/rules?q=${encodeURIComponent(q)}`),
  rule: (id: string, ruleId: string) => request<SystemRule>(`${path(id)}/rules/${encodeURIComponent(ruleId)}`),
};
