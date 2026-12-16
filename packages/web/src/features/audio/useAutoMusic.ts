import { useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  autoMusic, type AudioLink, type AudioScene, type AudioTrack, type AutoMusicSource, type AutoMusicState,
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
  switchTrack(track: AudioTrack, reason: string, documentId?: string): void;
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

  function apply(next: LiveScene, moment?: LiveMoment | null, source?: AutoMusicSource) {
    const { tracks, links, history, locations, player, switchTrack, stop } = latest.current;
    const before = auto.current?.scene;
    const decision = autoMusic({ state: auto.current, now: Date.now(), scene: next, moment, source,
      tracks, links, history, locations, player: player() });
    const state = decision.state;
    auto.current = state;
    if (state.scene === "combat" && before !== "combat") previous.current = confirmed.current;
    if (!state.scene) confirmed.current = undefined;
    if (state.scene && state.scene === next.scene) confirmed.current = next;
    setScene(state.scene);
    clearTimeout(switchTimer.current);
    setDelayed(!!decision.retryAt);
    if (decision.retryAt) {
      // В игре без голоса второго анализа может не быть. Повторно проверяем локально.
      switchTimer.current = setTimeout(() => apply(next), Math.max(0, decision.retryAt - Date.now()));
    }
    if (decision.action === "stop") stop();
    if (decision.action === "switch") {
      const track = tracks.find((t) => t.id === decision.trackId);
      if (track) switchTrack(track, decision.reason, decision.documentId);
    }
    if (decision.action === "switch") setMessage("");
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
    if (source !== "end") nextRequest.current = now + 20_000;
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
    const disconnect = musicScene.connect((next, moment) => {
      const settings = latest.current.music;
      if (settings !== undefined && !settings?.enabled) return;
      version.current++;
      if (latest.current.combat) apply({ ...next, scene: "combat" }, null, "voice");
      else apply(next, moment, "voice");
    });
    return () => { disconnect(); cancel(); };
  }, []);

  const fighting = useRef(false);
  useEffect(() => {
    cancel();
    if (!enabled) {
      fighting.current = false;
      setMessage("");
      return;
    }
    if (combat) {
      fighting.current = true;
      apply(emptyScene("combat"), "combat_start", "tracker");
    } else if (fighting.current) {
      fighting.current = false;
      if (previous.current) apply(previous.current, "combat_end", "tracker");
      else void ask("end");
    } else void ask("start");
  }, [enabled, combat]);

  const lastEvent = useRef(eventId);
  useEffect(() => {
    const fresh = eventId && lastEvent.current !== eventId;
    lastEvent.current = eventId;
    if (voice && chatRequest.current === version.current) version.current++;
    if (fresh || voice) clearTimeout(chatTimer.current);
    if (fresh && enabled && !voice && !combat) void ask("chat");
  }, [eventId, enabled, voice, combat]);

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
    scene, delayed, message, cancel,
    toggle() { cancel(); music?.toggle(); },
    choose(value: AudioScene) {
      cancel();
      apply(emptyScene(value), "scene_change", "manual");
    },
  };
}
