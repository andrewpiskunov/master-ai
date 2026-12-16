import type { AudioLink, AudioScene, AudioTrack } from "../schemas/audio.js";
import type { LiveMoment, LiveScene } from "../schemas/live.js";
import { pickAudio } from "./audio-pick.js";

export type AutoMusicState = {
  scene: AudioScene | null;
  pending: AudioScene | null;
  lastSwitchAt: number | null;
  manual: boolean;
  places: string;
  pendingPlaces: string;
  waiting: boolean;
  documents: string[];
  themes: Record<string, number>;
};

export type AutoMusicSource = "tracker" | "voice" | "suggest" | "manual";

type Input = {
  state?: AutoMusicState;
  now: number;
  scene: LiveScene;
  source?: AutoMusicSource;
  moment?: LiveMoment | null;
  locations?: string[];
  player: { trackId: string | null; playing: boolean; paused: boolean };
  tracks: AudioTrack[];
  links?: AudioLink[];
  history?: string[];
};

export type AutoMusicDecision = { state: AutoMusicState; reason: string; retryAt?: number } & (
  | { action: "keep" | "stop" }
  | { action: "switch"; trackId: string; documentId?: string }
);

const SWITCH_PAUSE = 90_000;
const THEME_PAUSE = 600_000;

function initial(): AutoMusicState {
  return {
    scene: null, pending: null, lastSwitchAt: null, manual: false, places: "", pendingPlaces: "",
    waiting: false, documents: [], themes: {},
  };
}

// Выбор мастера и переход после конца трека происходят между анализами.
export function musicStarted(previous: AutoMusicState | undefined, now: number, trackId: string,
  links: AudioLink[], source: "manual" | "auto" | "repeat"): AutoMusicState {
  const state = previous ?? initial();
  const themes = { ...state.themes };
  for (const link of links) {
    if (link.trackId === trackId && link.relation === "pinned" && link.documentId) themes[link.documentId] = now;
  }
  // Повтор короткой записи не должен отодвигать ожидающую смену сцены ещё на 90 секунд.
  if (source === "repeat") return { ...state, themes };
  return { ...state, themes, lastSwitchAt: now, manual: source === "manual" || state.manual, waiting: false };
}

// Одни и те же ограничения действуют при анализе, окончании трека и ошибке плеера.
export function automaticTracks(tracks: AudioTrack[], links: AudioLink[], state: AutoMusicState | undefined, now: number) {
  const blocked = new Set<string>();
  for (const link of links) {
    const last = link.documentId ? state?.themes[link.documentId] : undefined;
    if (link.relation === "excluded" || (last !== undefined && now - last < THEME_PAUSE)) {
      blocked.add(link.trackId);
    }
  }
  return tracks.filter((t) => t.kind === "music" && !blocked.has(t.id) &&
    (state?.scene !== "combat" || t.tags.scenes.includes("combat")));
}

export function autoMusic({ state: previous, now, scene, source, moment, locations = [], player, tracks, links = [], history }: Input): AutoMusicDecision {
  const state = previous ? { ...previous } : initial();
  const keep = (reason: string): AutoMusicDecision => ({ action: "keep", state, reason });
  const from = state.scene;
  const next = moment === "combat_start" ? "combat" : scene.scene;
  if (from === "combat" && moment === "combat_end" && !next) {
    return { action: player.paused ? "keep" : "stop", state: { ...initial(), themes: state.themes },
      reason: "Бой завершён. Жду следующую сцену." };
  }
  const leftCombat = from === "combat" && next !== null && next !== "combat";
  // В речи одиночная смена места может описывать сам бой. У чата второго ответа может не быть.
  const sceneChange = moment === "scene_change" && !(leftCombat && source === "voice");
  const turned = sceneChange || (leftCombat && source === "suggest") ||
    (next !== from && (moment === "combat_start" || moment === "combat_end"));
  const confirmed = next !== null && (turned || (next !== from && next === state.pending));
  if (confirmed) state.scene = next;
  state.pending = next === state.scene ? null : next;

  // Перестановка карточек и пропущенное в ответе место сами по себе не означают перехода.
  const places = scene.documents.filter((id) => locations.includes(id)).sort().join(",");
  const moved = !!places && !!state.places && places !== state.places && (confirmed || places === state.pendingPlaces);
  if (places && (!state.places || moved)) state.places = places;
  state.pendingPlaces = places === state.places ? "" : places;

  const fight = confirmed && next === "combat" && from !== "combat";
  const allowed = automaticTracks(tracks, links, state, now);
  const themeOf = (trackId: string, ids: string[]) => links.find((l) =>
    l.relation === "pinned" && l.trackId === trackId && l.documentId !== null && ids.includes(l.documentId))?.documentId ?? undefined;
  const arrived = scene.documents.filter((id) => !state.documents.includes(id));
  const entrance = allowed.filter((track) => themeOf(track.id, arrived) && (next !== "combat" || track.tags.scenes.includes("combat")));
  state.documents = scene.documents;

  const changed = turned || moved || fight || (confirmed && from !== null);
  if (changed || (from !== null && entrance.length)) state.manual = false;
  // Первое подтверждение описывает уже идущую сцену, в ней могла заиграть тема.
  if (changed) state.waiting = true;
  if (player.paused) return keep("Мастер поставил музыку на паузу");
  if (state.manual) return keep("Мастер выбрал музыку до смены сцены");
  if (!entrance.length) {
    if (!next) return keep("Сцена не определена");
    if (state.pending) return keep("Ждём подтверждения сцены");
  }

  const fits = (track: AudioTrack) => themeOf(track.id, scene.documents) || (next && track.tags.scenes.includes(next)) ||
    (!track.tags.scenes.length && track.tags.moods.some((m) => scene.moods.includes(m)));
  const current = player.playing && tracks.find((t) => t.id === player.trackId);
  const inCombat = state.scene === "combat";
  // Запрет повторного запуска темы не должен обрывать уже играющую.
  if (current && !state.waiting && !entrance.length && fits(current) &&
    (!inCombat || current.tags.scenes.includes("combat")) &&
    !links.some((l) => l.trackId === current.id && l.relation === "excluded")) return keep("Трек подходит к сцене");

  const candidates = entrance.length ? entrance : allowed.filter(fits);
  const [best] = pickAudio({
    scene: next ?? undefined, moods: scene.moods, energy: scene.energy ?? undefined, documents: scene.documents,
  }, candidates, links, history);
  if (!best) {
    if (current && inCombat && !current.tags.scenes.includes("combat")) {
      return { action: "stop", state, reason: "Нет музыки с меткой «Бой»" };
    }
    if (current && leftCombat && confirmed && current.tags.scenes.includes("combat") && !fits(current)) {
      return { action: "stop", state, reason: "Бой завершён. Нет музыки для новой сцены." };
    }
    return keep("Нет подходящей музыки");
  }
  if (current && (best.track.id === current.id || entrance.some((t) => t.id === current.id))) {
    state.waiting = false;
    return keep("Трек подходит к сцене");
  }
  const immediate = source === "manual" || fight || (source === "tracker" && moment === "combat_end") || entrance.length > 0;
  if (!immediate && state.lastSwitchAt !== null && now - state.lastSwitchAt < SWITCH_PAUSE) {
    return { ...keep("С прошлой смены прошло меньше 90 секунд"), retryAt: state.lastSwitchAt + SWITCH_PAUSE };
  }
  const trackId = best.track.id;
  return { action: "switch", trackId, reason: best.reason, state: musicStarted(state, now, trackId, links, source === "manual" ? "manual" : "auto"),
    documentId: themeOf(trackId, scene.documents) };
}
