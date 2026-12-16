import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { LiveEvent, LiveHint, LiveSettings, SpeechSource, Utterance } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { ApiError } from "../../api/client.js";
import { musicScene } from "../audio/music-scene.js";
import { Analysis } from "./analysis.js";
import { useSpeechSettings } from "./SpeechSettingsForm.js";
import { Microphones, type Devices, type InputStatus } from "./capture/microphones.js";
import { SpeechQueue, type QueueStatus } from "./capture/queue.js";

export type UpdateEvents = Dispatch<SetStateAction<LiveEvent[]>>;
type Phase = "off" | "checking" | "preview" | "starting" | "live" | "paused";
type Status = Record<SpeechSource, QueueStatus>;
type Capture = { mic: Microphones; queues: Record<SpeechSource, SpeechQueue>; unlock?: () => void };
const changed = "Получатель звука изменился. Запись остановлена. Проверьте адрес и включите голос заново.";

// На изменения уровня подписаны только шкалы.
class Levels {
  private listeners = new Set<() => void>();
  values = { gm: 0, table: 0 };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  set = (source: SpeechSource, value: number) => {
    this.values[source] = value;
    for (const listener of this.listeners) listener();
  };
}

function acquire(sessionId: string) {
  return new Promise<(() => void) | null>((resolve, reject) => {
    navigator.locks.request("master-ai:voice:" + sessionId, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(null); return; }
      return new Promise<void>((release) => resolve(release));
    }).catch(reject);
  });
}

export function useVoice(sessionId: string, onEvents?: UpdateEvents) {
  const speech = useSpeechSettings();
  const [lines, setLines] = useState<Utterance[]>([]);
  const firstId = useRef<string>();
  const [hints, setHints] = useState<LiveHint[]>([]);
  const [settings, setSettings] = useState<LiveSettings>();
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [phase, setPhase] = useState<Phase>("off");
  const [levels] = useState(() => new Levels());
  const [inputs, setInputs] = useState<Partial<Record<SpeechSource, InputStatus>>>({});
  const [recognition, setRecognition] = useState<Status>({ gm: "idle", table: "idle" });
  const [retryReason, setRetryReason] = useState("");
  const [lost, setLost] = useState(0);
  const [lastLost, setLastLost] = useState<{ source: SpeechSource; at: number }>();
  const [analysis, setAnalysis] = useState({ busy: false, error: "" });
  const [lastAnswer, setLastAnswer] = useState<{ at: number; delay?: number }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const options = useRef<LiveSettings>();
  const epoch = useRef(0);
  const channel = useRef<BroadcastChannel>();
  const capture = useRef<Capture>();
  const [loop] = useState(() => new Analysis(
    20,
    (force, signal) => liveApi.analyze(sessionId, force, signal),
    (result) => {
      if (result.utterances.length) {
        const changes = new Map(result.utterances.map((u) => [u.id, u]));
        setLines((prev) => prev.map((line) => changes.get(line.id) ?? line));
      }
      if (result.status !== "done") return;
      const at = Date.now();
      const last = Math.max(...result.utterances.filter((u) => !u.missed).map((u) => Date.parse(u.endedAt)));
      setLastAnswer({ at, delay: Number.isFinite(last) ? Math.max(0, Math.round((at - last) / 1000)) : undefined });
      if (options.current?.hints && result.hints.length) setHints((prev) => {
        const ids = new Set(result.hints.map((h) => h.id));
        return [...result.hints, ...prev.filter((h) => !ids.has(h.id))].slice(0, 30);
      });
      if (result.events.length) onEvents?.((prev) => [...prev, ...result.events.filter((e) => !prev.some((p) => p.id === e.id))]);
      if (options.current?.music && result.sceneChecked) musicScene.send(result.scene, result.moment);
    },
    (busy, error) => setAnalysis({ busy, error }),
  ));

  useEffect(() => {
    let current = true;
    setLoadError(false);
    liveApi.state(sessionId).then((state) => {
      if (!current) return;
      epoch.current = state.epoch;
      setLines(state.utterances.slice(-200));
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
    current?.unlock?.();
    loop.stop();
    musicScene.speech(false);
    setInputs({});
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

  const clearedElsewhere = useCallback(() => {
    stop();
    setLines([]);
    setHints([]);
    setLastAnswer(undefined);
    setSettings(undefined);
    setRevision((n) => n + 1);
    setError("Расшифровку удалили в другом окне. Чтобы записывать дальше, включите голос заново.");
  }, [stop]);

  useEffect(() => {
    // Уведомляем даже в тишине. Если канала нет, поколение проверит сервер при отправке.
    if (typeof BroadcastChannel === "undefined") return;
    const updates = new BroadcastChannel("master-ai:voice-clear:" + sessionId);
    channel.current = updates;
    updates.onmessage = ({ data }) => {
      if (Number.isSafeInteger(data) && data > epoch.current) clearedElsewhere();
    };
    return () => { updates.close(); channel.current = undefined; };
  }, [sessionId, clearedElsewhere]);

  function queue(source: SpeechSource, fingerprint: string, generation: number) {
    return new SpeechQueue(
      (packet, signal) => liveApi.recognize(sessionId, source, packet.startedAt, packet.endedAt, packet.body, signal,
        { fragmentId: packet.fragmentId, epoch: generation, fingerprint }),
      ({ utterance, replacedIds }) => {
        if (!utterance) return;
        if (!firstId.current || replacedIds.includes(firstId.current)) firstId.current = utterance.id;
        // Речь мастера вытесняет свои же копии, попавшие в общий микрофон.
        setLines((prev) => [...prev.filter((line) => line.id !== utterance.id && !replacedIds.includes(line.id)), utterance]
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt)).slice(-200));
        if (utterance.relevant === null && !utterance.missed) loop.received(Date.parse(utterance.endedAt));
      },
      (status, count, reason, lostAt) => {
        if (status === "retry") setRetryReason(reason instanceof ApiError ? reason.message : "Нет связи с приложением.");
        if (count && reason instanceof ApiError) setError(reason.message);
        setRecognition((prev) => ({ ...prev, [source]: status }));
        if (count) setLost((prev) => prev + count);
        if (lostAt != null) setLastLost((prev) => prev && prev.at > lostAt ? prev : { source, at: lostAt });
      },
      (reason) => {
        if (reason === "recipient") {
          stop();
          speech.reload();
          setError(changed);
        } else clearedElsewhere();
      },
    );
  }

  const ready = !!settings && !loadError && !clearing && speech.ready;

  async function start(devices: Devices, preview = false) {
    if (!preview && !ready) return;
    stop();
    setError("");
    firstId.current = undefined;
    setPhase(preview ? "checking" : "starting");
    const mic = new Microphones(
      devices, levels.set,
      (source, active) => {
        const before = loop.isSpeaking;
        loop.speech(source, active);
        if (before !== loop.isSpeaking) musicScene.speech(loop.isSpeaking);
      },
      (source, status) => setInputs((prev) => ({ ...prev, [source]: status })),
      preview,
    );
    const fingerprint = speech.view?.fingerprint ?? "";
    const queues = { gm: queue("gm", fingerprint, epoch.current), table: queue("table", fingerprint, epoch.current) };
    const current: Capture = { mic, queues };
    capture.current = current;
    try {
      if (!preview) {
        if (navigator.locks) {
          const release = await acquire(sessionId);
          if (capture.current !== current) { release?.(); return; }
          if (!release) { stop(); setError("Запись уже идёт в другом окне"); return; }
          current.unlock = release;
        }
        const saved = await speechApi.get();
        if (capture.current !== current) return;
        if (saved.fingerprint !== fingerprint) {
          stop();
          speech.reload();
          setError(changed);
          return;
        }
        // Модель загружается до минуты. Ждём её до включения микрофонов, чтобы не потерять первые фразы.
        if (saved.managed) await speechApi.startLocal();
        if (capture.current !== current) return;
      }
      await mic.start((fragment) => queues[fragment.source].enqueue(fragment));
      if (capture.current !== current) return;
      setPhase(preview ? "preview" : "live");
      if (!preview) {
        const pending = lines.filter((u) => u.relevant === null && !u.missed);
        if (pending.length) loop.received(Math.max(...pending.map((u) => Date.parse(u.endedAt))));
      }
    } catch (reason) {
      if (capture.current !== current) return;
      stop();
      setError(reason instanceof ApiError ? reason.message : "Не удалось проверить получателя звука и начать запись. Повторите попытку.");
    }
  }

  const clear = useCallback(async (scene: boolean) => {
    stop();
    setClearing(true);
    try {
      epoch.current = (await liveApi.clear(sessionId, scene)).epoch;
      setLines([]);
      setHints([]);
      setLastAnswer(undefined);
      channel.current?.postMessage(epoch.current);
    } finally { setClearing(false); }
  }, [sessionId, stop]);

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
    analysis, lastAnswer, lost, lastLost, force, settings, save, saving, speech, ready, clear, inputs,
    firstPhrase: lines.find((line) => line.id === firstId.current)?.text,
    reconnect: (source: SpeechSource) => capture.current?.mic.reconnect(source),
    retrying: Object.values(recognition).includes("retry") && retryReason,
    sending: Object.values(recognition).includes("sending"),
  };
}

export type Voice = ReturnType<typeof useVoice>;
