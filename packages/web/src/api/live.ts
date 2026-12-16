import type { LiveState } from "@master-ai/shared";
import { request } from "./client.js";

const path = (sessionId: string) => `/api/documents/${encodeURIComponent(sessionId)}/live`;

export const liveApi = {
  state: (sessionId: string) => request<LiveState>(path(sessionId)),
};
