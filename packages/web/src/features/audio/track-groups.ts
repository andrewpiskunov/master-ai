import { AUDIO_MOODS, AUDIO_SCENES, type AudioScene, type AudioTrack } from "@master-ai/shared";

export const sources = { file: "Мои", bundle: "Комплект", youtube: "YouTube" } as const;
export type Source = keyof typeof sources;

export const byTitle = (a: AudioTrack, b: AudioTrack) =>
  a.title.localeCompare(b.title, "ru", { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id, "en");

// Полный список меток остаётся в подсказке. В строке хватает того, чем трек
// отличается от соседей по группе.
export function shortTags({ tags }: AudioTrack, scene?: AudioScene) {
  return [
    ...tags.moods.slice(0, 2).map((mood) => AUDIO_MOODS[mood]),
    ...tags.scenes.filter((s) => s !== scene).slice(0, 1).map((s) => "ещё " + AUDIO_SCENES[s].toLowerCase()),
    tags.vocals && "вокал",
  ].filter(Boolean).join(" · ") || (tags.scenes.length ? "" : "Без меток");
}

export type TrackGroup = { key: string; title: string; scene?: AudioScene; tracks: AudioTrack[] };

// Каждый трек стоит в одной группе, по своей первой сцене. Повтор в
// нескольких группах снова превратил бы список в сплошную ленту.
export function sceneGroups(tracks: AudioTrack[], first: TrackGroup[] = []): TrackGroup[] {
  const used = new Set(first.flatMap((group) => group.tracks.map((t) => t.id)));
  const rest = tracks.filter((t) => !used.has(t.id)).sort(byTitle);
  const groups = (Object.keys(AUDIO_SCENES) as AudioScene[]).map((scene) => ({
    key: scene, title: AUDIO_SCENES[scene], scene, tracks: rest.filter((t) => t.tags.scenes[0] === scene),
  }));
  return [...first, ...groups, { key: "none", title: "Без сцены", tracks: rest.filter((t) => !t.tags.scenes.length) }]
    .filter((group) => group.tracks.length);
}

export function cutGroups(groups: TrackGroup[], limit: number): TrackGroup[] {
  let left = limit;
  return groups.flatMap((group) => {
    const tracks = group.tracks.slice(0, Math.max(0, left));
    left -= tracks.length;
    return tracks.length ? [{ ...group, tracks }] : [];
  });
}
