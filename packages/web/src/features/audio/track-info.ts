import { AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES, type AudioTrack } from "@master-ai/shared";

export const kindNames = { music: "Музыка", ambient: "Фон", effect: "Эффект" };

export function matchesSearch(track: AudioTrack, text: string) {
  return [track.title, track.artist, track.album].some((s) => s?.toLowerCase().includes(text.trim().toLowerCase()));
}

export function tagsText({ tags }: AudioTrack) {
  return [
    ...tags.scenes.map((s) => AUDIO_SCENES[s]),
    ...tags.moods.map((s) => AUDIO_MOODS[s]),
    ...tags.genres.map((s) => AUDIO_GENRES[s]),
    tags.energy && `Энергия ${tags.energy}/5`,
    tags.vocals === null ? null : tags.vocals ? "Вокал" : "Без вокала",
  ].filter(Boolean).join(" · ") || "Без меток";
}

export function clockTime(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function audioError(error: unknown) {
  return error instanceof Error && error.name === "ApiError" ? error.message : "Нет связи с фонотекой. Проверьте сервер и повторите попытку.";
}
