import type { AudioLink, AudioScene, AudioTrack } from "../schemas/audio.js";
import type { LiveScene } from "../schemas/live.js";
import { pickAudio } from "./audio-pick.js";

export type AutoMusicState = {
  scene: AudioScene | null;
  pending: AudioScene | null;
  lastSwitchAt: number | null;
  manual: boolean;
  manualTrack: string | null;
};

type Input = {
  state?: AutoMusicState;
  now: number;
  scene: LiveScene;
  player: { trackId: string | null; playing: boolean; startedBy: "manual" | "auto" | null };
  tracks: AudioTrack[];
  links?: AudioLink[];
  history?: string[];
};

export type AutoMusicDecision = { state: AutoMusicState; reason: string } & (
  | { action: "keep" }
  | { action: "switch"; trackId: string }
);

// Вызывать один раз на завершённый анализ. now и lastSwitchAt — миллисекунды.
// Состояние возвращаем и при отказе от смены, чтобы не потерять подтверждение сцены.
export function autoMusic({ state: previous, now, scene, player, tracks, links, history }: Input): AutoMusicDecision {
  const state: AutoMusicState = previous ? { ...previous } : {
    scene: null, pending: null, lastSwitchAt: null, manual: false, manualTrack: null,
  };
  const keep = (reason: string): AutoMusicDecision => ({ action: "keep", state, reason });
  const next = scene.scene;
  const confirmed = next !== null && next !== state.scene && next === state.pending;
  if (confirmed) {
    if (state.scene !== null) state.manual = false;
    state.scene = next;
  }
  state.pending = next === state.scene ? null : next;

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
  if (!next) return keep("Сцена не определена");
  if (state.pending) return keep("Ждём подтверждения сцены");

  // Штраф за недавнее воспроизведение влияет на выбор замены, но сам по себе
  // не повод останавливать музыку. Одной близкой энергии для подбора мало.
  const candidates = tracks.filter(({ kind, tags }) => kind === "music" && (
    tags.scenes.includes(next) || (!tags.scenes.length && tags.moods.some((m) => scene.moods.includes(m)))
  ));
  const picks = pickAudio({ scene: next, moods: scene.moods, energy: scene.energy ?? undefined }, candidates, links, history);
  if (!picks.length) return keep("Нет подходящей музыки");
  if (player.playing && (picks[0].track.id === player.trackId ||
    (!confirmed && picks.some(({ track }) => track.id === player.trackId)))) return keep("Трек подходит к сцене");
  if (!(confirmed && next === "combat") && state.lastSwitchAt !== null && now - state.lastSwitchAt < 90_000) {
    return keep("С прошлой смены прошло меньше 90 секунд");
  }
  state.lastSwitchAt = now;
  return { action: "switch", trackId: picks[0].track.id, reason: picks[0].reason, state };
}
