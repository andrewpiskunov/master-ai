import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { LiveEvent, LiveHint, LiveSettings, SpeechSource, Utterance } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { ApiError } from "../../api/client.js";
import { musicScene } from "../audio/music-scene.js";
import { Analysis } from "./analysis.js";
import { microphoneError, Microphones, type Devices } from "./capture/microphones.js";
import { SpeechQueue, type QueueStatus } from "./capture/queue.js";
import { prepareLocalSpeech } from "./LocalSpeech.js";

export type UpdateEvents = Dispatch<SetStateAction<LiveEvent[]>>;
type Phase = "off" | "checking" | "preview" | "starting" | "live" | "paused";
type Status = Record<SpeechSource, QueueStatus>;
const silent = { gm: 0, table: 0 };

export function useVoice(sessionId: string, onEvents?: UpdateEvents) {
  const [lines, setLines] = useState<Utterance[]>([]);
  const [hints, setHints] = useState<LiveHint[]>([]);
  const [settings, setSettings] = useState<LiveSettings>();
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [phase, setPhase] = useState<Phase>("off");
  const [levels, setLevels] = useState(silent);
  const [recognition, setRecognition] = useState<Status>({ gm: "idle", table: "idle" });
  const [retryReason, setRetryReason] = useState("");
  const [lost, setLost] = useState(0);
  const [analysis, setAnalysis] = useState({ busy: false, error: "" });
  const [lastAnswer, setLastAnswer] = useState<number>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const options = useRef<LiveSettings>();
  const capture = useRef<{ mic: Microphones; queues: Record<SpeechSource, SpeechQueue> }>();
  const [loop] = useState(() => new Analysis(
    20,
    (force, signal) => liveApi.analyze(sessionId, force, signal),
    (result) => {
      setLastAnswer(Date.now());
      if (result.utterances.length) {
        const changes = new Map(result.utterances.map((u) => [u.id, u]));
        setLines((prev) => prev.map((line) => changes.get(line.id) ?? line));
      }
      if (options.current?.hints && result.hints.length) setHints((prev) => [...result.hints, ...prev].slice(0, 30));
      if (result.events.length) onEvents?.((prev) => [...prev, ...result.events.filter((e) => !prev.some((p) => p.id === e.id))]);
      if (options.current?.music) musicScene.send(result.scene, result.moment);
    },
    (busy, error) => setAnalysis({ busy, error }),
  ));

  useEffect(() => {
    let current = true;
    setLoadError(false);
    liveApi.state(sessionId).then((state) => {
      if (!current) return;
      setLines(state.utterances);
      onEvents?.(state.events);
      setSettings(state.settings);
      options.current = state.settings;
      loop.interval(state.settings.intervalSec);
    }).catch(() => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [sessionId, loop, onEvents, revision]);

  const stop = useCallback((next: "off" | "paused" = "off") => {
    const current = capture.current;
    capture.current = undefined;
    current?.mic.stop();
    current?.queues.gm.stop();
    current?.queues.table.stop();
    loop.stop();
    setLevels(silent);
    setPhase(next);
  }, [loop]);

  useEffect(() => {
    const leave = () => stop();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [stop]);

  function queue(source: SpeechSource) {
    return new SpeechQueue(
      (packet, signal) => liveApi.recognize(sessionId, source, packet.startedAt, packet.endedAt, packet.body, signal),
      ({ utterance, replacedIds }) => {
        // Речь мастера вытесняет свои же копии, попавшие в общий микрофон.
        setLines((prev) => [...prev.filter((line) => !replacedIds.includes(line.id)), utterance!].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).slice(-200));
        loop.received();
      },
      (status, count, reason) => {
        if (status === "retry") setRetryReason(reason instanceof ApiError ? reason.message : "Нет связи с приложением.");
        setRecognition((prev) => ({ ...prev, [source]: status }));
        if (count) setLost((prev) => prev + count);
      },
    );
  }

  async function start(devices: Devices, preview = false) {
    stop();
    setError("");
    setPhase(preview ? "checking" : "starting");
    const mic = new Microphones(
      devices,
      (source, level) => setLevels((prev) => ({ ...prev, [source]: level })),
      (source, active) => loop.speech(source, active),
      (message) => { stop(); setError(message); },
      preview,
    );
    const queues = { gm: queue("gm"), table: queue("table") };
    capture.current = { mic, queues };
    try {
      if (!preview) await prepareLocalSpeech();
      if (capture.current?.mic !== mic) return;
      await mic.start((fragment) => queues[fragment.source].enqueue(fragment));
      if (capture.current?.mic === mic) setPhase(preview ? "preview" : "live");
    } catch (reason) {
      if (capture.current?.mic !== mic) return;
      stop();
      setError(reason instanceof ApiError ? reason.message : microphoneError(reason));
    }
  }

  async function save(next: LiveSettings) {
    setSaving(true);
    setError("");
    try {
      await liveApi.settings(sessionId, next);
      setSettings(next);
      loop.interval(next.intervalSec);
      options.current = next;
      if (!next.hints) setHints([]);
    } catch {
      setError("Не удалось сохранить настройки. Повторите попытку.");
    } finally {
      setSaving(false);
    }
  }

  const force = useCallback(() => loop.run(true), [loop]);
  return {
    phase, levels, start, stop, error, loadError, retry: () => setRevision((n) => n + 1),
    lines, setLines, hints, hide: (id: string) => setHints((prev) => prev.filter((h) => h.id !== id)),
    analysis, lastAnswer, lost, force, settings, save, saving,
    retrying: Object.values(recognition).includes("retry") && retryReason,
    sending: Object.values(recognition).includes("sending"),
  };
}

export type Voice = ReturnType<typeof useVoice>;
