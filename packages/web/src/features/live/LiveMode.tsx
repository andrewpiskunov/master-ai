import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Mic, Pause, TriangleAlert, X } from "lucide-react";
import { parseCombat, speechServer, type ActiveSystem, type CombatState, type Document } from "@master-ai/shared";
import { LocalHint } from "../play/LocalHint.js";
import type { MusicControl } from "../audio/music-scene.js";
import { SceneCombat } from "../play/SceneCombat.js";
import { devicesKey, isPlayer, rememberedDevices, roles, sources, type Devices } from "./capture/devices.js";
import { useVoice, type UpdateEvents, type Voice } from "./useVoice.js";
import { Level, VoiceSetup } from "./VoiceSetup.js";
import { Hints, Transcript, type AddNote } from "./LivePanel.js";
import "./live.css";

type Props = {
  sessionId: string; documents: Document[]; playerView: boolean;
  musicRef?: Ref<MusicControl | null>;
  finishRef?: Ref<Pick<Voice, "finish"> | null>; ending?: boolean;
  systemId?: string | null; header?: HTMLElement | null; panel?: HTMLElement | null;
  onEvents?: UpdateEvents; addNote?: AddNote;
  system?: ActiveSystem; combat?: CombatState;
  onCombat?: (combat: CombatState) => void; openCard?: (id: string) => void;
};

const tabs = { hints: "Подсказки", lines: "Расшифровка", setup: "Настройки" };

function LastAnswer({ at, delay }: { at?: number; delay?: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!at) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [at]);
  return at ? <>Последний ответ {Math.max(0, Math.floor((Date.now() - at) / 1000))} с назад
    {delay != null && ` · ответ через ${delay} с после фразы`}</> : <>Анализ ждёт речь</>;
}

export function LiveMode({ sessionId, documents, playerView, header, panel, systemId, onEvents, addNote, finishRef, ending,
  system, combat, onCombat, openCard, musicRef }: Props) {
  const voice = useVoice(sessionId, onEvents, system);
  const { phase, stop, settings } = voice;
  const [devices, setDevices] = useState<Devices>(rememberedDevices);
  const [open, setOpen] = useState(false);
  const [roster, setRoster] = useState<string[]>();
  const [tab, setTab] = useState<keyof typeof tabs>("setup");
  const button = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const key = `master-ai:voice-consent:${sessionId}`;
  const [consent, setConsent] = useState(() => {
    try { return sessionStorage.getItem(key) === "yes"; }
    catch { return false; }
  });
  const preview = phase === "preview" || phase === "checking";
  const active = phase === "live" || phase === "starting";
  useImperativeHandle(musicRef, () => settings ? {
    enabled: settings.music, voiceActive: active, saving: voice.saving,
    toggle: () => void voice.save({ ...settings, music: !settings.music }),
  } : null, [settings, active, voice.saving]);
  useImperativeHandle(finishRef, () => active ? { finish: voice.finish } : null, [active, voice.finish]);
  const paused = phase === "paused";
  const fault = sources.some((source) => !!voice.inputs[source]?.message);
  const server = voice.speech.view;
  const builtIn = server?.active && server.active !== "cloud";
  const recipient = builtIn ? "этот компьютер"
    : server?.active === "cloud" && server.settings && speechServer(server.settings.baseUrl)?.host;

  function choose(next: Devices) {
    setDevices(next);
    try { localStorage.setItem(devicesKey, JSON.stringify(next)); }
    catch { /* Выбор останется до закрытия страницы. */ }
  }

  function agree(value: boolean) {
    setConsent(value);
    try {
      if (value) sessionStorage.setItem(key, "yes");
      else sessionStorage.removeItem(key);
    } catch { /* Без sessionStorage согласие действует до выхода из игры. */ }
  }

  function close() {
    if (preview) stop();
    setRoster(undefined);
    setOpen(false);
    button.current?.focus();
  }

  useEffect(() => {
    if ((playerView || ending) && preview) stop();
  }, [playerView, ending, preview, stop]);

  useEffect(() => {
    if (voice.error && phase === "off") {
      setOpen(true);
      setTab("setup");
    }
  }, [voice.error, phase]);

  useEffect(() => {
    if (playerView || ending || phase !== "live") return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.code !== "KeyH"
        || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest("textarea, input, select, [contenteditable], [role=textbox]")) return;
      event.preventDefault();
      void voice.force();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [playerView, ending, phase, voice.force]);

  if (ending) return null;
  const latest = voice.hints.find((h) => h.id === voice.lastAnswer?.hintId);
  const many = sources.filter((source) => devices[source]).length > 2;
  const played = documents.some((d) => d.id === sessionId && d.status === "played");
  const showRoster = roster && voice.combatStart && onCombat && combat;

  const indicator = (active || preview || (playerView && voice.error && !paused)) && <div className="live-indicator">
    {fault || voice.error ? <TriangleAlert size={18} role="img" aria-label="Сбой записи" /> : <Mic size={16} />}
    {phase === "off" ? "Запись остановлена" : phase === "starting" || phase === "checking"
      ? phase === "starting" && builtIn ? "Готовим распознавание, до минуты…" : "Включаем микрофоны…"
      : fault ? "Проверьте источники" : devices.call
        ? voice.inputs.call?.state === "ready" ? "Звук включён" : "Подключите звонок"
        : "Микрофоны включены"}
    {phase !== "off" && <button type="button" className="btn-ghost" onClick={() => stop(phase === "live" ? "paused" : "off")}>
      <Pause size={13} /> {phase === "live" ? "Пауза" : "Отмена"}
    </button>}
  </div>;

  const content = open && !playerView && <section className="live-panel" aria-label="Голосовой режим"
    onKeyDown={(e) => { if (e.key === "Escape" && !document.querySelector("[aria-modal=true]")) close(); }}>
    <div className="live-row live-tabs" ref={tabsRef}>
      {(Object.keys(tabs) as (keyof typeof tabs)[]).map((id) =>
        <button key={id} type="button" className="btn-ghost" aria-pressed={tab === id}
          onClick={() => { if (preview && id !== "setup") stop(); setRoster(undefined); setTab(id); }}>{tabs[id]}</button>)}
      <button type="button" className="btn-ghost" onClick={close} aria-label="Закрыть панель голоса"><X size={15} /></button>
    </div>
    <div className="live-scroll live-stack" key={tab} ref={scroll}>
      {voice.loadError && <div role="alert">Не удалось загрузить голосовой режим. <button type="button" onClick={voice.retry}>Повторить</button></div>}
      {voice.error && <div role="alert">{voice.error}</div>}
      {voice.analysis.error && <div role="alert">{voice.analysis.error}</div>}
      {tab === "setup" && <VoiceSetup voice={voice} devices={devices} documents={documents} played={played} choose={choose} consent={consent} agree={agree}
        enable={() => { void voice.start(devices); setTab("hints"); }} />}
      {tab === "hints" && showRoster && <SceneCombat ids={roster} documents={documents} combat={combat} system={system}
        cancel={() => setRoster(undefined)} add={(next) => {
          onCombat(next);
          voice.combatReady();
          setRoster(undefined);
          if (!window.matchMedia?.("(min-width: 1280px)").matches) close();
        }} />}
      {tab === "hints" && !showRoster && settings && <label>
        <input type="checkbox" checked={settings.hints} disabled={voice.saving}
          onChange={() => void voice.save({ ...settings, hints: !settings.hints })} /> Показывать подсказки
      </label>}
      {tab === "hints" && settings?.hints && <Hints hints={voice.hints} systemId={systemId} system={system}
        documents={documents} addNote={addNote} hide={voice.hide} />}
      {tab === "lines" && <Transcript sessionId={sessionId} lines={voice.lines} setLines={voice.setLines} documents={documents} clear={voice.clear} />}
    </div>
  </section>;

  return <>
    {header ? createPortal(indicator, header) : indicator}
    {!playerView && <div className="live-strip">
      <button type="button" ref={button} className="btn-ghost" aria-expanded={open} onClick={(event) => {
        if (open) close();
        else {
          if (!active && !paused) setTab("setup");
          setOpen(true);
          if (!event.detail) requestAnimationFrame(() => {
            if (document.activeElement === button.current) {
              tabsRef.current?.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus();
            }
          });
        }
      }}>
        <Mic size={15} /> Голос{(active || paused) && voice.hints.length > 0 && <span className="live-count">{voice.hints.length}</span>}
      </button>
      {(active || paused) && settings && <div className="live-row live-actions">
        <button type="button" className="btn-ghost" disabled={phase !== "live" || voice.analysis.busy || voice.waiting}
          onClick={() => void voice.force()} title="Подскажи сейчас (Alt+H)" aria-keyshortcuts="Alt+H">
          {voice.waiting ? "Жду конец фразы" : "Подскажи сейчас"}
        </button>
        {voice.waiting && <button type="button" disabled={voice.analysis.busy} onClick={() => void voice.force(true)}>По предыдущей</button>}
        {voice.combatStart && onCombat && combat && <button type="button" onClick={() => {
          if (scroll.current) scroll.current.scrollTop = 0;
          setRoster(voice.combatStart); setTab("hints"); setOpen(true);
        }}>К бою</button>}
        {settings.hints && (!open || tab !== "hints") && latest && <button type="button" className="btn-ghost live-latest"
          onClick={() => { setOpen(true); setTab("hints"); setRoster(undefined); }}>
          <span>{[latest.title, latest.check, latest.rule?.title, latest.rule?.page != null && "с. " + latest.rule.page].filter(Boolean).join(" · ")}</span>
        </button>}
      </div>}
      {paused && <button type="button" disabled={!voice.ready || played} onClick={() => void voice.start(devices)}>Продолжить</button>}
      {paused && !voice.ready && (!open || tab !== "setup") &&
        <button type="button" onClick={() => { setOpen(true); setTab("setup"); }}>Выбрать речевую модель</button>}
      {(active || paused) && recipient && <span className="muted">Звук → {recipient}</span>}
      {(active || preview || paused) && <div className={many ? "live-inputs many" : "live-inputs"}>{sources.map((source) => {
        const status = voice.inputs[source];
        if (!devices[source]) return null;
        const character = isPlayer(source) && documents.find((d) => d.id === devices.characters?.[source]);
        return <span className="live-row" key={source}>
          <span className="live-meter">{character ? character.title : roles[source]} <Level source={source} levels={voice.levels} /></span>
          {status?.state === "waiting" && <button type="button" onClick={() => void voice.reconnect(source)}>Подключить звонок</button>}
          {status?.state === "connecting" && (status.message || "Подключаем…")}
          {status?.state === "ready" && (!many || voice.recognition[source] === "retry") && <span className="muted">{voice.recognition[source] === "retry" ? "Повторяем…" :
            voice.recognition[source] === "sending" ? "Отправляем…" : "Подключён"}</span>}
          {status?.state === "lost" && <>
            <span className="live-fault" role="alert">{status.message}</span>
            <button type="button" onClick={() => void voice.reconnect(source)}>Подключить снова · {roles[source]}</button>
          </>}
        </span>;
      })}</div>}
      {(active || paused) && settings && <>
        <button type="button" className="btn-ghost" onClick={() => { stop(); setOpen(false); }}>Выключить голос</button>
        <div className="live-state muted">
          {paused ? "На паузе" : voice.retrying ? <span title={voice.retrying}>Распознавание не отвечает, повторяем. {voice.retrying}</span> : voice.sending ? "Распознаём…" : "Ждём речь"}
          {!paused && <> · {voice.analysis.busy ? "Анализ…" : voice.analysis.error
            ? <span title={voice.analysis.error}>Ошибка анализа</span> : <LastAnswer {...voice.lastAnswer} />}</>}
        </div>
      </>}
      {!!voice.lost && <span className="live-fault" role="status">Потеряно фрагментов — {voice.lost}
        {voice.lastLost && ` · последний — ${roles[voice.lastLost.source]}, ${new Date(voice.lastLost.at).toLocaleTimeString("ru-RU")}`}
      </span>}
      {!open && active && voice.error && <span role="alert">{voice.error}</span>}
      {active && settings?.hints && voice.recent && <LocalHint key={voice.recent.line.id}
        {...voice.recent} documents={documents} combat={combat ?? parseCombat(null, system)}
        system={system} openCard={(id) => {
          openCard?.(id);
          if (!window.matchMedia?.("(min-width: 1280px)").matches) close();
        }} />}
    </div>}
    {panel ? createPortal(content, panel) : content}
  </>;
}
