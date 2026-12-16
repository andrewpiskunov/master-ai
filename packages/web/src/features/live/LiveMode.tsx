import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Mic, Pause, TriangleAlert, X } from "lucide-react";
import { speechServer, type Document } from "@master-ai/shared";
import { devicesKey, isPlayer, rememberedDevices, roles, sources, type Devices } from "./capture/devices.js";
import { useVoice, type UpdateEvents, type Voice } from "./useVoice.js";
import { Level, VoiceSetup } from "./VoiceSetup.js";
import { Hints, Transcript, type AddNote } from "./LivePanel.js";
import "./live.css";

type Props = {
  sessionId: string; documents: Document[]; playerView: boolean;
  finishRef?: Ref<Pick<Voice, "finish"> | null>; ending?: boolean;
  systemId?: string | null; header?: HTMLElement | null; panel?: HTMLElement | null;
  onEvents?: UpdateEvents; addNote?: AddNote;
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

export function LiveMode({ sessionId, documents, playerView, header, panel, systemId, onEvents, addNote, finishRef, ending }: Props) {
  const voice = useVoice(sessionId, onEvents);
  const { phase, stop, settings } = voice;
  const [devices, setDevices] = useState<Devices>(rememberedDevices);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<keyof typeof tabs>("setup");
  const button = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const key = `master-ai:voice-consent:${sessionId}`;
  const [consent, setConsent] = useState(() => {
    try { return sessionStorage.getItem(key) === "yes"; }
    catch { return false; }
  });
  const preview = phase === "preview" || phase === "checking";
  const active = phase === "live" || phase === "starting";
  useImperativeHandle(finishRef, () => active ? { finish: voice.finish } : null, [active, voice.finish]);
  const paused = phase === "paused";
  const fault = sources.some((source) => !!voice.inputs[source]?.message);
  const server = voice.speech.view;
  const recipient = server?.managed ? "этот компьютер" : server?.settings && speechServer(server.settings.baseUrl)?.host;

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

  const indicator = (active || preview || (playerView && voice.error && !paused)) && <div className="live-indicator">
    {fault || voice.error ? <TriangleAlert size={18} role="img" aria-label="Сбой записи" /> : <Mic size={16} />}
    {phase === "off" ? "Запись остановлена" : phase === "starting" || phase === "checking"
      ? phase === "starting" && server?.managed ? "Готовим распознавание, до минуты…" : "Включаем микрофоны…"
      : fault ? "Проверьте источники" : devices.call
        ? voice.inputs.call?.state === "ready" ? "Звук включён" : "Подключите звонок"
        : "Микрофоны включены"}
    {phase !== "off" && <button type="button" className="btn-ghost" onClick={() => stop(phase === "live" ? "paused" : "off")}>
      <Pause size={13} /> {phase === "live" ? "Пауза" : "Отмена"}
    </button>}
  </div>;

  const content = open && !playerView && <section className="live-panel" aria-label="Голосовой режим"
    onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
    <div className="live-row live-tabs" ref={tabsRef}>
      {(Object.keys(tabs) as (keyof typeof tabs)[]).map((id) =>
        <button key={id} type="button" className="btn-ghost" aria-pressed={tab === id}
          onClick={() => { if (preview && id !== "setup") stop(); setTab(id); }}>{tabs[id]}</button>)}
      <button type="button" className="btn-ghost" onClick={close} aria-label="Закрыть панель голоса"><X size={15} /></button>
    </div>
    <div className="live-scroll live-stack" key={tab}>
      {voice.loadError && <div role="alert">Не удалось загрузить голосовой режим. <button type="button" onClick={voice.retry}>Повторить</button></div>}
      {voice.error && <div role="alert">{voice.error}</div>}
      {voice.analysis.error && <div role="alert">{voice.analysis.error}</div>}
      {tab === "setup" && <VoiceSetup voice={voice} devices={devices} documents={documents} choose={choose} consent={consent} agree={agree}
        enable={() => { void voice.start(devices); setTab("hints"); }} />}
      {tab === "hints" && settings && <label>
        <input type="checkbox" checked={settings.hints} disabled={voice.saving}
          onChange={() => void voice.save({ ...settings, hints: !settings.hints })} /> Показывать подсказки
      </label>}
      {tab === "hints" && settings?.hints && <Hints hints={voice.hints} systemId={systemId} addNote={addNote} hide={voice.hide} />}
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
          if (!event.detail) requestAnimationFrame(() => tabsRef.current?.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus());
        }
      }}>
        <Mic size={15} /> Голос{(active || paused) && voice.hints.length > 0 && <span className="live-count">{voice.hints.length}</span>}
      </button>
      {paused && <button type="button" disabled={!voice.ready} onClick={() => void voice.start(devices)}>Продолжить</button>}
      {paused && !voice.ready && (!open || tab !== "setup") &&
        <button type="button" onClick={() => { setOpen(true); setTab("setup"); }}>{server?.managed ? "Настроить распознавание" : "Сохранить и проверить"}</button>}
      {(active || paused) && recipient && <span className="muted">Звук → {recipient}</span>}
      {(active || preview || paused) && sources.map((source) => {
        const status = voice.inputs[source];
        if (!devices[source]) return null;
        const character = isPlayer(source) && documents.find((d) => d.id === devices.characters?.[source]);
        return <span className="live-row" key={source}>
          <span className="live-meter">{character ? character.title : roles[source]} <Level source={source} levels={voice.levels} /></span>
          {status?.state === "waiting" && <button type="button" onClick={() => void voice.reconnect(source)}>Подключить звонок</button>}
          {status?.state === "connecting" && (status.message || "Подключаем…")}
          {status?.state === "ready" && <span className="muted">{voice.recognition[source] === "retry" ? "Повторяем…" :
            voice.recognition[source] === "sending" ? "Отправляем…" : "Подключён"}</span>}
          {status?.state === "lost" && <>
            <span className="live-fault" role="alert">{status.message}</span>
            <button type="button" onClick={() => void voice.reconnect(source)}>Подключить снова · {roles[source]}</button>
          </>}
        </span>;
      })}
      {(active || paused) && settings && <>
        <button type="button" className="btn-ghost" disabled={phase !== "live" || voice.analysis.busy} onClick={() => void voice.force()}
          title="Подскажи сейчас (Alt+H)" aria-keyshortcuts="Alt+H">Подскажи сейчас</button>
        <label><input type="checkbox" checked={settings.music} disabled={voice.saving}
          onChange={() => void voice.save({ ...settings, music: !settings.music })} /> Музыка сама</label>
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
    </div>}
    {panel ? createPortal(content, panel) : content}
  </>;
}
