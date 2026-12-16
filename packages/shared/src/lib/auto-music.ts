import type { AudioLink, AudioScene, AudioTrack } from "../schemas/audio.js";
import type { LiveMoment, LiveScene } from "../schemas/live.js";
import { pickAudio } from "./audio-pick.js";

export type AutoMusicState = {
  scene: AudioScene | null;
  pending: AudioScene | null;
  lastSwitchAt: number | null;
  manual: boolean;
  manualTrack: string | null;
  // Кто был в сцене при прошлом анализе и когда для карточки включали её тему.
  documents: string[];
  themes: Record<string, number>;
};

type Input = {
  state?: AutoMusicState;
  now: number;
  scene: LiveScene;
  moment?: LiveMoment | null;
  player: { trackId: string | null; playing: boolean; startedBy: "manual" | "auto" | null };
  tracks: AudioTrack[];
  links?: AudioLink[];
  history?: string[];
};

export type AutoMusicDecision = { state: AutoMusicState; reason: string } & (
  | { action: "keep" }
  // documentId — карточка, чья тема включается.
  | { action: "switch"; trackId: string; documentId?: string }
);

const SWITCH_PAUSE = 90_000;
// Персонаж может выходить и возвращаться: каждый раз заново его тему не включаем.
const THEME_PAUSE = 600_000;

// Вызывать один раз на завершённый анализ. now и lastSwitchAt — миллисекунды.
// Состояние возвращаем и при отказе от смены, чтобы не потерять подтверждение сцены.
export function autoMusic({ state: previous, now, scene, moment, player, tracks, links = [], history }: Input): AutoMusicDecision {
  const state: AutoMusicState = previous ? { ...previous } : {
    scene: null, pending: null, lastSwitchAt: null, manual: false, manualTrack: null, documents: [], themes: {},
  };
  const keep = (reason: string): AutoMusicDecision => ({ action: "keep", state, reason });
  const from = state.scene;
  const next = scene.scene;
  // Вид сцены подтверждает второй анализ подряд или явный поворот: бой, его конец, новая сцена.
  const turned = moment === "scene_change" || (next !== from && (moment === "combat_start" || moment === "combat_end"));
  const confirmed = next !== null && (turned || (next !== from && next === state.pending));
  if (confirmed) state.scene = next;
  state.pending = next === state.scene ? null : next;

  // В бою звучит боевая музыка: спокойную тему персонажа оставляем на потом.
  const fits = ({ kind, tags }: AudioTrack) => kind === "music" &&
    (next !== "combat" || !tags.scenes.length || tags.scenes.includes("combat"));
  const themeOf = (trackId: string, ids: string[]) => links.find((l) =>
    l.relation === "pinned" && l.trackId === trackId && l.documentId !== null && ids.includes(l.documentId))?.documentId ?? undefined;
  const arrived = scene.documents.filter((id) => !state.documents.includes(id) && now - (state.themes[id] ?? -Infinity) >= THEME_PAUSE);
  const entrance = tracks.filter((track) => fits(track) && themeOf(track.id, arrived));
  state.documents = scene.documents;

  // Ручной выбор действует до перемены: новой сцены или появления карточки со своей темой.
  if (from !== null && (confirmed || entrance.length)) state.manual = false;
  // startedBy остаётся manual и после смены сцены до следующего запуска плеера.
  const manualTrack = player.startedBy === "manual" ? player.trackId : null;
  if (manualTrack && manualTrack !== state.manualTrack) {
    state.manual = true;
    state.lastSwitchAt = now;
  }
  state.manualTrack = manualTrack;
  // Тишину мастер тоже выбирает сам: ждём, пока он снова включит музыку.
  if (manualTrack && !player.playing) return keep("Мастер поставил музыку на паузу");
  if (state.manual) return keep("Мастер выбрал музыку до смены сцены");
  if (!entrance.length) {
    if (!next) return keep("Сцена не определена");
    if (state.pending) return keep("Ждём подтверждения сцены");
  }

  // Штраф за недавнее воспроизведение влияет на выбор замены, но сам по себе
  // не повод останавливать музыку. Одной близкой энергии для подбора мало.
  const candidates = entrance.length ? entrance : tracks.filter((track) => fits(track) && (
    themeOf(track.id, scene.documents) || track.tags.scenes.includes(next!) ||
    (!track.tags.scenes.length && track.tags.moods.some((m) => scene.moods.includes(m)))
  ));
  const picks = pickAudio({
    scene: next ?? undefined, moods: scene.moods, energy: scene.energy ?? undefined, documents: scene.documents,
  }, candidates, links, history);
  if (!picks.length) return keep("Нет подходящей музыки");
  const suits = picks.some(({ track }) => track.id === player.trackId);
  const best = picks[0].track.id;
  if (player.playing && (best === player.trackId || (suits && (!confirmed || entrance.length)))) return keep("Трек подходит к сцене");
  const fight = confirmed && next === "combat" && from !== "combat";
  if (!fight && !entrance.length && state.lastSwitchAt !== null && now - state.lastSwitchAt < SWITCH_PAUSE) {
    return keep("С прошлой смены прошло меньше 90 секунд");
  }
  state.lastSwitchAt = now;
  const documentId = themeOf(best, scene.documents);
  if (entrance.length) state.themes = { ...state.themes, ...Object.fromEntries(arrived.map((id) => [id, now])) };
  return { action: "switch", trackId: best, reason: picks[0].reason, state, documentId };
}
