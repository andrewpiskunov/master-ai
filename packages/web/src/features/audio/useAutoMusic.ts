import { useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  automaticTracks, autoMusic, tableCues, type AudioLink, type AudioScene, type AudioTrack, type AutoMusicSource, type AutoMusicState,
  type LiveMoment, type LiveScene,
} from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { musicScene, type MusicControl } from "./music-scene.js";

export type SceneSources = {
  music?: MusicControl | null;
  combat?: boolean;
  eventId?: string;
  shownCard?: string;
};

type Input = SceneSources & {
  campaignId: string; sessionId: string; ready: boolean;
  auto: MutableRefObject<AutoMusicState | undefined>;
  tracks: AudioTrack[]; links: AudioLink[]; history: string[];
  locations: string[];
  player(): { trackId: string | null; playing: boolean; paused: boolean };
  switchTrack(track: AudioTrack, reason: string, documentId?: string, fast?: boolean): () => void;
  stop(): void;
};

function emptyScene(scene: AudioScene | null, documents: string[] = []): LiveScene {
  return { scene, documents, moods: [], energy: null, summary: "" };
}

export function useAutoMusic(input: Input) {
  const { auto, music, ready, combat, eventId, shownCard, links } = input;
  const enabled = !!music?.enabled && ready;
  const voice = !!music?.voiceActive;
  const [scene, setScene] = useState<AudioScene | null>(null);
  const [context, setContext] = useState<LiveScene>();
  const endedAtTable = useRef(false);
  const pendingTable = useRef<{ scene: LiveScene; moment?: LiveMoment | null }>();
  const [delayed, setDelayed] = useState(false);
  const [message, setMessage] = useState("");
  const previous = useRef<LiveScene>();
  const confirmed = useRef<LiveScene>();
  const version = useRef(0);
  const chatRequest = useRef<number>();
  const nextRequest = useRef(0);
  const retryAfterError = useRef(0);
  const chatTimer = useRef<ReturnType<typeof setTimeout>>();
  const switchTimer = useRef<ReturnType<typeof setTimeout>>();
  const latest = useRef(input);
  latest.current = input;

  function cancel() {
    version.current++;
    musicScene.invalidate();
    clearTimeout(chatTimer.current);
    clearTimeout(switchTimer.current);
    setDelayed(false);
  }

  function apply(next: LiveScene, moment?: LiveMoment | null, source?: AutoMusicSource, preview = false) {
    const { tracks, links, history, locations, player, switchTrack, stop } = latest.current;
    const before = auto.current?.scene;
    const decision = autoMusic({ state: auto.current, now: Date.now(), scene: next, moment, source,
      tracks, links, history, locations, player: player() });
    const track = decision.action === "switch" && tracks.find((t) => t.id === decision.trackId);
    if (preview && (!track || track.source === "youtube")) return;
    const state = decision.state;
    auto.current = state;
    if (state.scene === "combat" && before !== "combat") previous.current = confirmed.current;
    if (!state.scene) confirmed.current = undefined;
    if (state.scene && state.scene === next.scene) confirmed.current = next;
    if (source === "table" || decision.action !== "keep") setContext(next);
    setScene(state.scene);
    clearTimeout(switchTimer.current);
    setDelayed(!!decision.retryAt);
    if (decision.retryAt) {
      // В игре без голоса второго анализа может не быть. Повторно проверяем локально.
      switchTimer.current = setTimeout(() => apply(next), Math.max(0, decision.retryAt - Date.now()));
    }
    if (decision.action === "stop") stop();
    if (decision.action === "switch" && track) {
      setMessage("");
      return switchTrack(track, decision.reason, decision.documentId, source === "table" || source === "tracker");
    }
    else if (source === "manual" || decision.action === "stop") setMessage(decision.reason);
  }

  async function ask(source: "start" | "chat" | "end") {
    const { campaignId, sessionId, history, player } = latest.current;
    if (player().paused || !latest.current.music?.enabled || latest.current.combat) return;
    if (source === "chat" && latest.current.music.voiceActive) return;
    const now = Date.now();
    const wait = Math.max(retryAfterError.current, source === "chat" ? nextRequest.current : 0) - now;
    if (wait > 0) {
      clearTimeout(chatTimer.current);
      chatTimer.current = setTimeout(() => void ask(source), wait);
      return;
    }
    // Старые сообщения без разбора на сервере могут прийти вместе при опросе.
    // Задержка объединяет только эти запросы. Для событий стола она не нужна.
    if (source !== "end") nextRequest.current = now + 120;
    const key = ++version.current;
    if (source === "chat") chatRequest.current = key;
    const prior = auto.current?.scene ?? null;
    try {
      const { scene: result } = await audioApi.suggest(campaignId, sessionId, history, prior, latest.current.combat);
      if (version.current !== key || latest.current.player().paused || !latest.current.music?.enabled || latest.current.combat) return;
      if (source === "chat" && latest.current.music.voiceActive) return;
      // Трекер уже закрыл бой. Старые записи не должны продлевать его до следующего запроса.
      if (source === "end" && result.scene === "combat") {
        apply(emptyScene(null), "combat_end", "tracker");
        return;
      }
      const moment = source === "end" ? "combat_end" : !prior ? "scene_change" : result.moment;
      setMessage("");
      apply({ ...result, summary: result.reason, documents: result.documents ?? [] }, moment, source === "end" ? "tracker" : "suggest");
    } catch {
      if (version.current !== key) return;
      if (source === "end") apply(emptyScene(null), "combat_end", "tracker");
      retryAfterError.current = Date.now() + 120_000;
      setMessage("Не удалось определить сцену. Можно выбрать её вручную.");
    }
  }

  useEffect(() => {
    const disconnect = musicScene.connect((next, moment, source) => {
      if (source === "manual") {
        cancel();
        apply(next, moment, source);
        return;
      }
      const settings = latest.current.music;
      if (settings !== undefined && !settings?.enabled) return;
      version.current++;
      clearTimeout(chatTimer.current);
      if (source === "table" && !latest.current.ready) {
        pendingTable.current = { scene: next, moment };
        return;
      }
      if (source === "table" && moment === "combat_end") endedAtTable.current = !!latest.current.combat;
      if (moment === "combat_start") endedAtTable.current = false;
      if (latest.current.combat && !endedAtTable.current && moment !== "combat_start") {
        apply({ ...next, scene: "combat" }, null, "voice");
      } else if (source === "table") apply(next, moment, source);
      else apply(next, moment, "voice");
    }, (next, moment) => {
      // Устойчивое начало фразы может запустить обратимый переход между
      // файлами. Прогноз не прерывает ручной выбор, паузу или текущий бой.
      const { ready, music, combat, player, tracks } = latest.current;
      const current = player();
      if (!ready || !music?.enabled || combat || auto.current?.manual || !current.playing || current.paused ||
        moment === "combat_end" || !tracks.some((t) => t.id === current.trackId && t.source !== "youtube")) return;
      const saved = { state: auto.current, previous: previous.current, confirmed: confirmed.current };
      const revert = apply(next, moment, "table", true);
      if (!revert) return;
      const key = ++version.current;
      const predicted = auto.current;
      return () => {
        if (key !== version.current || auto.current !== predicted || latest.current.player().paused) return;
        version.current++;
        auto.current = saved.state;
        previous.current = saved.previous;
        confirmed.current = saved.confirmed;
        setScene(saved.state?.scene ?? null);
        setContext(saved.confirmed);
        revert();
      };
    });
    return () => { disconnect(); cancel(); };
  }, []);

  const fighting = useRef(false);
  const listening = useRef(false);
  // Мастер включил подбор сам. При простом открытии сессии музыка не начинается, пока за столом ничего не происходит.
  const chosen = useRef(false);
  const off = !!music && !music.enabled;
  useEffect(() => { if (off) chosen.current = true; }, [off]);
  useEffect(() => {
    cancel();
    const opening = !listening.current;
    listening.current = enabled;
    if (!enabled) {
      if (!music?.enabled) pendingTable.current = undefined;
      fighting.current = false;
      endedAtTable.current = false;
      setContext(undefined);
      setMessage("");
      return;
    }
    if (pendingTable.current) {
      const { scene, moment } = pendingTable.current;
      pendingTable.current = undefined;
      fighting.current = !!combat;
      musicScene.send(scene, moment, "table");
      return;
    }
    if (combat) {
      fighting.current = true;
      const saved = opening && music?.resume;
      if (saved && tableCues.some((cue) => cue.key === saved.lastSignal?.key && cue.moment === "combat_end")) {
        endedAtTable.current = true;
        apply(saved, "combat_end", "table");
      } else if (saved && saved.scene === "combat") apply(saved, "combat_start", "table");
      else if (opening || auto.current?.scene !== "combat") apply(emptyScene("combat"), "combat_start", "tracker");
    } else if (fighting.current) {
      fighting.current = false;
      if (endedAtTable.current) { endedAtTable.current = false; return; }
      if (previous.current) apply(previous.current, "combat_end", "tracker");
      else void ask("end");
    } else if (chosen.current) void ask("start");
    // Эту сцену мастер уже видел, подтверждать её второй раз не нужно.
    else if (opening && music?.last) apply(music.last, "scene_change", "table");
  }, [enabled, combat]);

  const lastEvent = useRef(eventId);
  useEffect(() => {
    const fresh = eventId && lastEvent.current !== eventId;
    lastEvent.current = eventId;
    if (voice && chatRequest.current === version.current) version.current++;
    if (fresh || voice) clearTimeout(chatTimer.current);
    if (fresh && enabled && !voice && !combat) void ask("chat");
  }, [eventId, enabled, voice, combat]);

  const arrival = music?.arrival;
  const seen = useRef<string>();
  useEffect(() => {
    if (!enabled || !arrival || seen.current === arrival.id) return;
    seen.current = arrival.id;
    const state = auto.current;
    if (state?.manual || latest.current.player().paused) return;
    const ids = arrival.documents.filter((id) => !state?.documents.includes(id));
    if (!ids.length) return;
    const themes = new Set(links.filter((l) => l.relation === "pinned" && l.documentId && ids.includes(l.documentId))
      .map((l) => l.trackId));
    if (!themes.size || !automaticTracks(latest.current.tracks, links, state, Date.now()).some((t) => themes.has(t.id))) return;
    version.current++;
    // Вошедший персонаж меняет состав, но сохраняет место и настроение сцены.
    const base = confirmed.current ?? emptyScene(state?.scene ?? null);
    apply({ ...base, documents: [...ids, ...(state?.documents ?? [])].slice(0, 20) }, null, "table");
  }, [enabled, arrival, links]);

  const card = useRef<string>();
  const theme = !!shownCard && links.some((l) => l.documentId === shownCard && l.relation === "pinned" &&
    !links.some((other) => other.trackId === l.trackId && other.relation === "excluded"));
  useEffect(() => {
    const id = enabled && theme ? shownCard : undefined;
    if (card.current === id) return;
    const old = card.current;
    card.current = id;
    if (old && auto.current) auto.current = { ...auto.current, documents: auto.current.documents.filter((v) => v !== old) };
    if (!id) return;
    version.current++;
    const present = auto.current?.documents ?? [];
    apply(emptyScene(auto.current?.scene ?? null, [...new Set([...present, id])]));
  }, [enabled, shownCard, theme]);

  return {
    scene, context, delayed, message, cancel,
    surroundings: scene === "combat" ? previous.current?.scene : undefined,
    toggle() { cancel(); music?.toggle(); },
    choose(value: AudioScene) {
      cancel();
      apply(emptyScene(value), "scene_change", "manual");
    },
  };
}
