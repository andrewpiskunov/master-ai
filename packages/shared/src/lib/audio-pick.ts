import {
  AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES,
  type AudioLink, type AudioSceneRequest, type AudioTrack,
} from "../schemas/audio.js";

export type AudioPick = { track: AudioTrack; score: number; reason: string };
export type AudioSuggestion = { scene: AudioSceneRequest; tracks: AudioPick[] };

// Связи относятся к одной кампании. Первым в истории идёт текущий трек.
export function pickAudio(
  // documents — карточки, которые сейчас в сцене. Без них не знаем, чья тема уместна.
  query: Partial<AudioSceneRequest> & { documents?: string[] },
  tracks: AudioTrack[],
  links: AudioLink[] = [],
  history: string[] = [],
): AudioPick[] {
  const excluded = new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId));
  const pinned = new Map<string, AudioLink>();
  for (const link of links) {
    if (link.relation !== "pinned") continue;
    if (link.documentId && query.documents && !query.documents.includes(link.documentId)) continue;
    // Присутствие в сцене важнее закрепления за всей кампанией, а оно — связи с неизвестно чьей карточкой.
    const current = pinned.get(link.trackId);
    if (!current || (query.documents ? !current.documentId : !link.documentId)) pinned.set(link.trackId, link);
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
      score += link.documentId && query.documents ? 12 : 4;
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
  return result.sort((a, b) => b.score - a.score || a.track.id.localeCompare(b.track.id, "en"));
}
