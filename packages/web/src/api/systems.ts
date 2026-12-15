import type { GameSystemSummary } from "@master-ai/shared";
import { request } from "./client.js";

export const systemsApi = {
  list: () => request<GameSystemSummary[]>("/api/systems"),
};
