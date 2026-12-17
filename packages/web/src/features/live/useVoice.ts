import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import {
  tableCues, tableScene, type ActiveSystem, type LiveEvent, type LiveScene, type LiveSettings,
  type TableCue, type TableObservation, type TablePlan, type Utterance,
} from "@master-ai/shared";
import { speechCue, type SpeechCue } from "../play/speech-cue.js";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { ApiError } from "../../api/client.js";
import { musicScene } from "../audio/music-scene.js";
import { Analysis } from "./analysis.js";
import { EarlyMusic } from "./early-music.js";
import { useSpeechSettings } from "./useSpeechSettings.js";
import { CallCapture } from "./capture/call.js";
import { isPlayer, sources, type Devices, type InputId } from "./capture/devices.js";
import { Microphones, type InputStatus } from "./capture/microphones.js";
import { SpeechQueue, type QueueStatus } from "./capture/queue.js";

export type UpdateEvents = (next: SetStateAction<LiveEvent[]>, correction?: { text: string; table: TableObservation }) => void;
export type TableInput = { id: string; text: string; at: string; documents?: string[]; details?: LiveScene["details"];
  cue?: TableCue; correction?: boolean; characterId?: string | null;
  // Запись, которую мастер сам добавил в журнал. Её разбирают и без микрофона.
  note?: boolean };
type Spoken = { source: InputId; endedAt: string };
type Turn = TableInput & { cue: TableCue; spoken?: Spoken };
type Offer = { id: string; plan: TablePlan; lineId?: string; dismissed?: boolean };

function appendOffer(old: Offer[], item: Offer) {
  const { plan, lineId } = item;
  const current = old.filter((o) => o.plan.version === plan.version);
  // Тот же ответ модели не открывает отвергнутую карточку заново.
  if (current.some((o) => JSON.stringify(o.plan.actions) === JSON.stringify(plan.actions))) return old;
  if (lineId) {
    // Названные итоги нескольких участников проверяем и записываем
    // за один раз. Уточнение по той же шкале заменяет прежнее число.
    const group = current.find((o) => o.lineId && !o.dismissed);
    const change = plan.actions[0];
    if (group && change.kind === "track") {
      const others = group.plan.actions.filter((a) => a.kind !== "track" || a.target !== change.target || a.track !== change.track);
      const updated = { ...item, plan: { ...plan, actions: [...others, change] } };
      return [...current.filter((o) => o !== group), updated];
    }
  } else {
    const direct = current.flatMap((o) => o.lineId ? o.plan.actions : []);
    const actions = plan.actions.filter((a) => !direct.some((b) => JSON.stringify(a) === JSON.stringify(b)));
    if (!actions.length) return old;
    item = { ...item, plan: { ...plan, actions } };
  }
  return [...current, item].slice(-3);
}

// Длинное описание может поступить несколькими частями. В один кадр попадает
// только непрерывная речь с того же входа до следующего перехода.
function continueScene(last: Turn | undefined, text: string, at: string, part: Spoken) {
  if (!last?.cue.illustrate || last.spoken?.source !== part.source) return;
  const gap = Date.parse(at) - Date.parse(last.spoken.endedAt);
  if (gap < 0 || gap > 900 || Date.parse(at) - Date.parse(last.at) > 10_000) return;
  return { ...last, text: (last.text + " " + text).slice(0, 1000), spoken: part };
}
type Phase = "off" | "checking" | "preview" | "starting" | "live" | "paused";
type Status = Partial<Record<InputId, QueueStatus>>;
export type FinishProgress = { step: "phrase" | "recognition" | "analysis"; remaining: number };
export type FinishResult = {
  processed: number; skipped: number; analyzed: number; missed: number;
  reason: "done" | "timeout" | "skip" | "failed";
};
type Capture = {
  fingerprint?: string; prepare?: AbortController;
  early?: EarlyMusic;
  mic: Microphones; queues: Map<InputId, SpeechQueue>; unlock?: () => void;
  pending: number; final?: FinishResult; progress?: () => void;
};
const changed = "Получатель звука изменился. Запись остановлена. Проверьте адрес и включите голос заново.";

// На изменения уровня подписаны только шкалы.
class Levels {
  private listeners = new Set<() => void>();
  values: Partial<Record<InputId, number>> = {};
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  set = (source: InputId, value: number) => {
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

// version — состояние боя, к которому относятся предложенные изменения трекера.
export function useVoice(sessionId: string, onEvents?: UpdateEvents, system?: ActiveSystem, version?: string, onSuggested?: () => void) {
  const speech = useSpeechSettings();
  const [lines, setLines] = useState<Utterance[]>([]);
  const firstId = useRef<string>();
  const heard = useRef<TableObservation & { id: string; at: string }>();
  const suggested = useRef(onSuggested);
  suggested.current = onSuggested;
  const quiet = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const [recent, setRecent] = useState<{ line: Utterance; cue: SpeechCue; expires: number }>();
  const [combatStart, setCombatStart] = useState<string[]>();
  const [proposals, setOffers] = useState<Offer[]>([]);
  const activeVersion = useRef(version);
  activeVersion.current = version;
  const offers = proposals.filter((item) => !item.dismissed && (!version || item.plan.version === version));
  const propose = useCallback((plan?: TablePlan, lineId?: string) => {
    if (!plan) { setOffers([]); return; }
    if (activeVersion.current && plan.version !== activeVersion.current) return;
    const item = { id: crypto.randomUUID(), plan, lineId };
    setOffers((old) => appendOffer(old, item));
  }, []);
  const [turn, setTurn] = useState<Turn>();
  const present = useRef<string[]>([]);
  const resume = useRef<LiveScene>();
  const definition = useRef(system?.definition);
  definition.current = system?.definition;
  const [settings, setSettings] = useState<LiveSettings>();
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [phase, setPhase] = useState<Phase>("off");
  const [levels] = useState(() => new Levels());
  const [call] = useState(() => new CallCapture());
  const [inputs, setInputs] = useState<Partial<Record<InputId, InputStatus>>>({});
  const [recognition, setRecognition] = useState<Status>({});
  const [retryReason, setRetryReason] = useState("");
  const [lost, setLost] = useState(0);
  const [lastLost, setLastLost] = useState<{ source: InputId; at: number }>();
  const [analysis, setAnalysis] = useState({ busy: false, error: "" });
  const [lastAnswer, setLastAnswer] = useState<{ at: number; delay?: number; suggested: number }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const options = useRef<LiveSettings>();
  const epoch = useRef(0);
  const channel = useRef<BroadcastChannel>();
  const capture = useRef<Capture>();
  const musicRevision = useRef(0);
  const react = useCallback((cue: TableCue, id: string, text: string, at: string, ids: string[] = [], play = true,
    spoken?: Spoken, details?: LiveScene["details"]) => {
    musicScene.invalidate();
    present.current = [...new Set([...ids, ...(cue.moment === "scene_change" ? [] : present.current)])].slice(0, 20);
    // Новое напоминание об инициативе не сбрасывает уже названные результаты.
    setTurn((last) => {
      if (cue.moment === "combat_start" && last?.cue.moment === "combat_start") return last;
      const continued = spoken && cue.key === last?.cue.key && continueScene(last, text, at, spoken);
      return continued || { id, text, cue, at, spoken, details, documents: ids };
    });
    setCombatStart(cue.moment === "combat_start" ? present.current : undefined);
    resume.current = { ...tableScene(cue, present.current), details, lastSignal: { key: cue.key, id, at } };
    if (play && options.current?.music) musicScene.send(resume.current, cue.moment, "table");
  }, []);
  const [loop] = useState(() => new Analysis(
    20,
    (force, signal) => {
      musicRevision.current = musicScene.revision;
      const lull = quiet.current;
      quiet.current = false;
      return lull ? liveApi.analyze(sessionId, force, signal, true) : liveApi.analyze(sessionId, force, signal);
    },
    (result) => {
      if (capture.current) capture.current.pending = result.pending;
      const final = capture.current?.final;
      if (final) {
        for (const u of result.utterances) {
          if (u.missed) final.missed++;
          else final.analyzed++;
        }
      }
      if (result.utterances.length) {
        const changes = new Map(result.utterances.map((u) => [u.id, u]));
        setLines((prev) => prev.map((line) => changes.get(line.id) ?? line));
      }
      if (result.status !== "done") return;
      const current = musicRevision.current === musicScene.revision;
      const signal = result.scene.lastSignal;
      // Переход меняет музыку и тогда, когда запись о нём в журнал ещё ждёт решения мастера.
      const event = result.sceneChecked && signal && (result.events.find((e) => e.id === signal.id) ?? result.turn);
      const cue = signal && tableCues.find((entry) => entry.key === signal.key);
      if (!final) {
        if (result.sceneChecked) present.current = result.scene.documents;
        if (cue && event) react(cue, event.id, event.title, event.at, result.scene.documents, current, undefined, result.scene.details);
        else if (result.moment === "combat_start") setCombatStart(result.scene.documents);
        else if (result.moment === "combat_end" || result.moment === "scene_change") {
          setCombatStart(undefined);
          setTurn(undefined);
        }
      }
      suggested.current?.();
      const at = Date.now();
      const last = Math.max(...result.utterances.filter((u) => !u.missed).map((u) => Date.parse(u.endedAt)));
      setLastAnswer({ at, suggested: result.suggested, delay: Number.isFinite(last) ? Math.max(0, Math.round((at - last) / 1000)) : undefined });
      if (result.events.length) onEvents?.((prev) => [...prev, ...result.events.filter((e) => !prev.some((p) => p.id === e.id))]);
    },
    (busy, error) => setAnalysis({ busy, error }),
    setWaiting,
  ));

  useEffect(() => {
    let current = true;
    setLoadError(false);
    liveApi.state(sessionId).then((state) => {
      if (!current) return;
      epoch.current = state.epoch;
      present.current = state.scene.documents;
      resume.current = state.scene;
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
    current?.prepare?.abort();
    current?.early?.reset();
    current?.mic.stop();
    current?.queues.forEach((q) => q.stop());
    current?.unlock?.();
    loop.stop();
    setRecent(undefined);
    musicScene.speech(false);
    setInputs({});
    setPhase(next);
  }, [loop]);

  useEffect(() => {
    const current = capture.current;
    if (current?.fingerprint && speech.view && current.fingerprint !== speech.view.fingerprint) {
      stop();
      setError(changed);
    }
  }, [speech.view, stop]);

  const finish = useCallback(async (report: (progress: FinishProgress) => void, skip: AbortSignal) => {
    const current = capture.current;
    if (!current || current.final) return;
    const final: FinishResult = { processed: 0, skipped: 0, analyzed: 0, missed: 0, reason: "done" };
    current.final = final;
    current.early?.reset();
    const queues = [...current.queues.values()];
    const cancel = (reason: "timeout" | "skip") => {
      if (current !== capture.current) return;
      final.reason = reason;
      final.skipped += current.mic.speakingCount;
      stop();
    };
    const interrupt = () => cancel("skip");
    const deadline = setTimeout(() => cancel("timeout"), 45_000);
    skip.addEventListener("abort", interrupt, { once: true });
    try {
      loop.hold();
      report({ step: "phrase", remaining: current.mic.speakingCount });
      if (skip.aborted) interrupt();
      await current.mic.finishAfterPhrase();
      if (current === capture.current) {
        current.mic.stop();
        setInputs({});
        current.progress = () => report({ step: "recognition", remaining: queues.reduce((n, q) => n + q.count, 0) });
        current.progress();
        await Promise.all(queues.map((q) => q.drain()));
        current.progress = undefined;
      }
      if (current === capture.current) {
        report({ step: "analysis", remaining: current.pending });
        const done = await loop.finish(current.pending > 0);
        if (!done && current === capture.current) final.reason = "failed";
      }
      final.missed += current.pending;
      // Пауза, выход или удаление расшифровки отменяют и сам переход.
      if (current === capture.current || final.reason === "skip" || final.reason === "timeout") return final;
    } finally {
      clearTimeout(deadline);
      skip.removeEventListener("abort", interrupt);
      if (current === capture.current) stop();
    }
  }, [loop, stop]);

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
    setCombatStart(undefined);
    setTurn(undefined);
    setOffers([]);
    setLines([]);
    setLastAnswer(undefined);
    setSettings(undefined);
    suggested.current?.();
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

  function queue(current: Capture, source: InputId, fingerprint: string, generation: number, characterId?: string) {
    return new SpeechQueue(
      async (packet, signal) => {
        let result: Awaited<ReturnType<typeof liveApi.recognize>> | undefined;
        try {
          result = await liveApi.recognize(sessionId, source === "gm" ? "gm" : "table",
            packet.startedAt, packet.endedAt, packet.body, signal,
            { fragmentId: packet.fragmentId, epoch: generation, fingerprint, ...(characterId && { characterId, level: packet.level }) });
          return result;
        } finally {
          if (source === "gm") current.early?.resolve(packet.startedAt, result);
        }
      },
      ({ utterance, replacedIds, signal, event, documents, details, suggested: fresh }) => {
        if (!utterance) return;
        if (fresh) suggested.current?.();
        if (!heard.current || heard.current.at <= utterance.startedAt) {
          heard.current = { id: utterance.id, at: utterance.startedAt, documents, signal, details };
        }
        if (current.final) current.final.processed++;
        if (event) onEvents?.((prev) => prev.some((item) => item.id === event.id) ? prev : [...prev, event]);
        const transition = tableCues.find((entry) => entry.key === signal);
        const part = { source, endedAt: utterance.endedAt };
        if (!current.final && transition) react(transition, utterance.id, utterance.text, utterance.startedAt, documents, true, part, details);
        else {
          if (details && resume.current) resume.current = { ...resume.current, details };
          if (documents?.length) present.current = [...new Set([...documents, ...present.current])].slice(0, 20);
          if (!current.final && !utterance.missed && utterance.relevant !== false) {
            setTurn((last) => continueScene(last, utterance.text, utterance.startedAt, part) ?? last);
          }
        }
        if (!firstId.current || replacedIds.includes(firstId.current)) firstId.current = utterance.id;
        setLines((prev) => [...prev.filter((line) => line.id !== utterance.id && !replacedIds.includes(line.id)), utterance]
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt)).slice(-200));
        if (utterance.relevant === null && !utterance.missed) {
          current.pending = Math.max(0, current.pending - replacedIds.length) + 1;
          const cue = !current.final && options.current?.hints ? speechCue(utterance.text, definition.current) : undefined;
          // Следующая фраза не убирает подсказку, пока не появится новая или не выйдет время.
          if (cue) setRecent({ line: utterance, cue, expires: Date.now() + 120_000 });
          loop.received(Date.parse(utterance.endedAt), !!cue?.urgent);
        }
      },
      (status, count, reason, lostAt) => {
        if (capture.current === current) loop.recognition(source, status !== "idle");
        if (current.final) current.final.skipped += count;
        if (capture.current === current) current.progress?.();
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
    heard.current = undefined;
    setPhase(preview ? "checking" : "starting");
    const mic = new Microphones(
      devices, levels.set,
      (source, active) => {
        const before = loop.isSpeaking;
        loop.speech(source, active);
        if (before !== loop.isSpeaking) musicScene.speech(loop.isSpeaking);
      },
      (source, status) => setInputs((prev) => ({ ...prev, [source]: status })),
      preview, call,
    );
    const fingerprint = speech.view?.fingerprint ?? "";
    const pending = lines.filter((u) => u.relevant === null && !u.missed);
    const current: Capture = { mic, fingerprint: preview ? undefined : fingerprint, queues: new Map(), pending: pending.length };
    for (const id of sources) {
      if (devices[id]) current.queues.set(id, queue(current, id, fingerprint, epoch.current, isPlayer(id) ? devices.characters?.[id] : undefined));
    }
    capture.current = current;
    try {
      if (!preview) {
        if (navigator.locks) {
          const release = await acquire(sessionId);
          if (capture.current !== current || current.final) { release?.(); return; }
          if (!release) { stop(); setError("Запись уже идёт в другом окне"); return; }
          current.unlock = release;
        }
        const saved = await speechApi.get();
        if (capture.current !== current || current.final) return;
        if (saved.fingerprint !== fingerprint) {
          stop();
          speech.reload();
          setError(changed);
          return;
        }
        // Модель загружается до минуты. Ждём её до включения микрофонов, чтобы не потерять первые фразы.
        if (saved.active && saved.active !== "cloud") {
          current.prepare = new AbortController();
          await speechApi.prepare(fingerprint, current.prepare.signal);
        }
        if (saved.active === "gigaam-v4" && devices.gm) {
          const generation = epoch.current;
          current.early = new EarlyMusic((body) => liveApi.preview(sessionId, generation, fingerprint, body));
        }
        if (capture.current !== current || current.final) return;
      }
      await mic.start((fragment) => {
        if (fragment.source === "gm") current.early?.submitted();
        current.queues.get(fragment.source)?.enqueue(fragment);
      }, current.early && ((segmenter) => {
        if (current.final || !options.current?.music || options.current.earlyMusic === false) return;
        for (const q of current.queues.values()) if (q.count) return;
        current.early?.listen(segmenter);
      }));
      if (capture.current !== current || current.final) return;
      setPhase(preview ? "preview" : "live");
      if (!preview && pending.length) loop.received(Math.max(...pending.map((u) => Date.parse(u.endedAt))));
    } catch (reason) {
      if (capture.current !== current) return;
      stop();
      if (current.prepare) void speech.reload();
      setError(reason instanceof ApiError ? reason.message : "Не удалось проверить получателя звука и начать запись. Повторите попытку.");
    }
  }

  const clear = useCallback(async (scene: boolean) => {
    stop();
    setClearing(true);
    try {
      epoch.current = (await liveApi.clear(sessionId, scene)).epoch;
      resume.current = undefined;
      setCombatStart(undefined);
      setTurn(undefined);
      setOffers([]);
      setLines([]);
      setLastAnswer(undefined);
      suggested.current?.();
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
      if (!next.music || next.earlyMusic === false) capture.current?.early?.reset();
      if (!next.hints) { setRecent(undefined); setOffers([]); }
    } catch {
      setError("Не удалось сохранить настройки. Повторите попытку.");
    } finally {
      setSaving(false);
    }
  }

  const force = useCallback((previous = false) => loop.ask(previous), [loop]);
  const note = useCallback(() => loop.received(), [loop]);
  const lull = useCallback(() => {
    quiet.current = true;
    void loop.ask(true);
    // Если запрос не начался, следующий обычный разбор заминкой не считаем.
    quiet.current = false;
  }, [loop]);
  // Первая реплика служит для проверки микрофона и со временем выпадает
  // из окна на 200 строк. Для подсказок достаточно последней живой реплики.
  const latest = phase === "live" && heard.current && lines.find((line) => line.id === heard.current?.id);
  const spoken = latest && !latest.missed && latest.relevant !== false
    ? { id: latest.id, at: latest.startedAt, text: latest.text, characterId: latest.characterId, documents: heard.current?.documents,
        details: heard.current?.details, cue: tableCues.find((entry) => entry.key === heard.current?.signal) } : undefined;
  return {
    turn, react, offers, offer: offers.at(-1), propose, setCombatStart, setTurn, resume,
    dismissOffer: (id: string) => setOffers((prev) => prev.map((o) => o.id === id ? { ...o, dismissed: true } : o)),
    waiting, combatStart, combatReady: () => { setCombatStart(undefined); setTurn(undefined); },
    recent: recent && lines.some((l) => l.id === recent.line.id && l.relevant !== false && !l.missed) ? recent : undefined,
    phase, levels, start, stop, finish, error, loadError, retry: () => setRevision((n) => n + 1),
    // Итоги, которые мастер уже видел. Такое же предложение ИИ показывать второй раз незачем.
    claimed: proposals,
    lines, setLines, analysis, lastAnswer, lost, lastLost, force, note, lull, settings, save, saving, speech, ready, clear, inputs,
    firstPhrase: lines.find((line) => line.id === firstId.current)?.text,
    unclassified: spoken && !heard.current?.signal && !heard.current?.details && latest && latest.relevant === null ? latest : undefined,
    latest(action?: TableInput): TableInput | undefined { return spoken && (!action || spoken.at > action.at) ? spoken : action; },
    reconnect: (source: InputId) => capture.current?.mic.reconnect(source),
    recognition, get speaking() { return loop.isSpeaking; },
    retrying: Object.values(recognition).includes("retry") && retryReason,
    sending: Object.values(recognition).includes("sending"),
  };
}

export type Voice = ReturnType<typeof useVoice>;
