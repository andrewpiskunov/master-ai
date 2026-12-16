import type {
  BookDetails, GameSystem, GameSystemDetails, GameSystemSummary, RuleHit, SystemRule,
} from "@master-ai/shared";
import { request } from "./client.js";

const path = (id: string) => `/api/systems/${encodeURIComponent(id)}`;
const bookPath = (id: string, bookId: string) => `${path(id)}/books/${encodeURIComponent(bookId)}`;

export const systemsApi = {
  list: () => request<GameSystemSummary[]>("/api/systems"),
  get: (id: string) => request<GameSystemDetails>(path(id)),
  definition: (id: string) => request<GameSystem>(`${path(id)}/definition`),
  create: (name: string, edition: string) =>
    request<GameSystemDetails>("/api/systems", { method: "POST", body: JSON.stringify({ name, edition }) }),
  update: (id: string, name: string, edition: string, core: string) =>
    request<GameSystemDetails>(path(id), { method: "PUT", body: JSON.stringify({ name, edition, core }) }),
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
