import {
  AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES,
  type AudioLink, type AudioSceneRequest, type AudioTrack,
} from "../schemas/audio.js";
import { collectedVideos } from "./music-collections.js";
import { tableCue } from "./table-scene.js";

const sourceOrder = { file: 0, bundle: 1, youtube: 2 } as const;

export type AudioPick = { track: AudioTrack; score: number; reason: string };
export type AudioSuggestion = {
  scene: AudioSceneRequest & { situation?: string; documents?: string[]; moment?: "combat_start" | "combat_end" | "scene_change" | null };
  tracks: AudioPick[];
};

// Подборка описывает конкретную запись. Если мастер сменил её метки,
// его разметка важнее первоначального назначения.
export function intendedFor(track: AudioTrack, situation?: string) {
  if (!situation || track.source !== "youtube" || !track.externalId) return false;
  const entry = collectedVideos.get(track.externalId);
  if (!entry || entry.album !== track.album || !entry.situations.includes(situation)) return false;
  return entry.tags.energy === track.tags.energy &&
    (["scenes", "moods", "genres"] as const).every((key) => entry.tags[key].join() === track.tags[key].join());
}

// Связи относятся к одной кампании. Первым в истории идёт текущий трек.
export function pickAudio(
  // documents — карточки, которые сейчас в сцене. Без них не знаем, чья тема уместна.
  query: Partial<AudioSceneRequest> & { documents?: string[]; situation?: string },
  tracks: AudioTrack[],
  links: AudioLink[] = [],
  history: string[] = [],
): AudioPick[] {
  const excluded = new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId));
  const pinned = new Map<string, AudioLink>();
  for (const link of links) {
    if (link.relation !== "pinned") continue;
    if (link.documentId && !query.documents?.includes(link.documentId)) continue;
    const current = pinned.get(link.trackId);
    if (!current?.documentId) pinned.set(link.trackId, link);
  }
  const wantedMoods = new Set(query.moods);
  const wantedGenres = new Set(query.genres);
  const result: AudioPick[] = [];
  for (const track of tracks) {
    if (track.kind !== "music" || excluded.has(track.id)) continue;
    const { scenes, moods, genres, energy, vocals } = track.tags;
    let score = 0;
    const matches: string[] = [];
    const notes: string[] = [];
    if (intendedFor(track, query.situation)) {
      matches.push(tableCue(query.situation)?.title ?? "по ситуации");
      score += 9;
    }
    if (query.scene === "combat" && query.situation === "boss" && scenes.includes("finale")) score += 6;
    if (query.scene && scenes.includes(query.scene)) {
      matches.push(AUDIO_SCENES[query.scene]);
      score += 8;
    }
    for (const mood of wantedMoods) {
      if (!moods.includes(mood)) continue;
      matches.push(AUDIO_MOODS[mood]);
      score += 3;
    }
    for (const genre of wantedGenres) {
      if (!genres.includes(genre)) continue;
      matches.push(AUDIO_GENRES[genre]);
      score += 2;
    }
    if (query.energy != null && energy != null) {
      score += 2 - Math.abs(query.energy - energy);
      matches.push(`энергия ${energy}/5`);
    }
    if (matches.length) notes.push(matches.join(", ").toLowerCase());
    const link = pinned.get(track.id);
    if (link) {
      notes.push(link.documentId ? "закреплён за карточкой" : "закреплён за кампанией");
      score += link.documentId ? 12 : 4;
    }
    const last = history.indexOf(track.id);
    if (last >= 0 && last < 5) {
      notes.push("недавно играл");
      score -= 2 * (5 - last);
    }
    if (vocals) {
      notes.push("есть вокал");
      score--;
    }
    result.push({ track, score, reason: notes.join("; ") || "без совпадений" });
  }
  // При равной оценке сначала свои файлы, затем комплект. YouTube требует сети и открытого плеера.
  return result.sort((a, b) => b.score - a.score || sourceOrder[a.track.source] - sourceOrder[b.track.source] ||
    a.track.title.localeCompare(b.track.title, "ru", { numeric: true }) || a.track.id.localeCompare(b.track.id, "en"));
}
