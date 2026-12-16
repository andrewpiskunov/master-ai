import type { GameSystem, GameSystemDetails, GameSystemSummary, RuleHit, SystemRule } from "@master-ai/shared";
import { request } from "./client.js";

const path = (id: string) => `/api/systems/${encodeURIComponent(id)}`;

export const systemsApi = {
  list: () => request<GameSystemSummary[]>("/api/systems"),
  get: (id: string) => request<GameSystemDetails>(path(id)),
  definition: (id: string) => request<GameSystem>(`${path(id)}/definition`),
  search: (id: string, q: string) => request<RuleHit[]>(`${path(id)}/rules?q=${encodeURIComponent(q)}`),
  rule: (id: string, ruleId: string) => request<SystemRule>(`${path(id)}/rules/${encodeURIComponent(ruleId)}`),
};
