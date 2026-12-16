import type { AudioBatch, AudioLink, AudioPatch, AudioScene, AudioSearchHit, AudioSuggestion, AudioTrack } from "@master-ai/shared";
import { request } from "./client.js";

const tracks = "/api/audio/tracks";
const campaignAudio = (campaignId: string) => `/api/campaigns/${campaignId}/audio`;

type UploadInfo = { kind: AudioTrack["kind"]; energy: number | null; loudness: number | null };
export type TrackLink = AudioLink & { title: string | null; type: string | null };

function upload(file: File, { kind, energy, loudness }: UploadInfo, progress: (percent: number) => void) {
  return new Promise<AudioTrack>((resolve, reject) => {
    const params = new URLSearchParams({ name: file.name, kind });
    if (energy !== null) params.set("energy", String(energy));
    if (loudness !== null) params.set("loudness", loudness.toFixed(1));
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${tracks}?${params}`);
    xhr.responseType = "json";
    xhr.setRequestHeader("Content-Type", file.type.startsWith("audio/") ? file.type : "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) progress(Math.floor((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status === 201 && xhr.response?.id) resolve(xhr.response);
      else reject(new Error(xhr.response?.error || "Не удалось загрузить файл. Повторите попытку."));
    };
    xhr.onerror = xhr.onabort = () => reject(new Error("Загрузка прервалась. Проверьте соединение и повторите попытку."));
    xhr.send(file);
  });
}

export const audioApi = {
  collection: (videoIds: string[]) => request<{ tracks: AudioTrack[]; added: number }>(
    tracks + "/collection", { method: "POST", body: JSON.stringify({ videoIds }) }),
  list: () => request<AudioTrack[]>(tracks),
  hidden: () => request<{ count: number }>(tracks + "/hidden"),
  restore: () => request<AudioTrack[]>(tracks + "/restore", { method: "POST" }),
  youtube: (url: string) => request<{ track: AudioTrack; created: boolean; needsTitle?: boolean }>(
    tracks + "/youtube", { method: "POST", body: JSON.stringify({ url }) }),
  file: (id: string) => `${tracks}/${id}/file`,
  upload,
  patch: (id: string, patch: AudioPatch) =>
    request<AudioTrack>(`${tracks}/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  batch: (patch: AudioBatch) =>
    request<AudioTrack[]>(tracks, { method: "PATCH", body: JSON.stringify(patch) }),
  delete: (id: string) => request<{ deleted: boolean }>(`${tracks}/${id}`, { method: "DELETE" }),
  tags: (ids: string[], campaignId?: string) =>
    request<AudioTrack[]>(`${tracks}/suggest-tags`, { method: "POST", body: JSON.stringify({ ids, campaignId }) }),
  search: (text: string, campaignId?: string, ids?: string[]) =>
    request<AudioSearchHit[]>("/api/audio/search", { method: "POST", body: JSON.stringify({ text, campaignId, ids }) }),
  suggest: (campaignId: string, sessionId: string, history: string[], previousScene?: AudioScene | null, combat?: boolean, mode: "local" | "assistant" = "local") =>
    request<AudioSuggestion>(`${campaignAudio(campaignId)}/suggest`, {
      method: "POST", body: JSON.stringify({ sessionId, history, previousScene, combat, local: mode === "local" }),
    }),
  links: (campaignId: string) => request<AudioLink[]>(`${campaignAudio(campaignId)}/links`),
  trackLinks: (id: string) => request<TrackLink[]>(`${tracks}/${id}/links`),
  link: (campaignId: string, trackId: string, relation: AudioLink["relation"], documentId: string | null = null) =>
    request<AudioLink>(`${campaignAudio(campaignId)}/links`, { method: "POST", body: JSON.stringify({ trackId, relation, documentId }) }),
  unlink: (campaignId: string, id: string) =>
    request<{ deleted: boolean }>(`${campaignAudio(campaignId)}/links/${id}`, { method: "DELETE" }),
};
