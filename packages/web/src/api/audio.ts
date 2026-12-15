import type { AudioTrack } from "@master-ai/shared";
import { request } from "./client.js";

export const audioApi = {
  list: () => request<AudioTrack[]>("/api/audio/tracks"),
};
