import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Mic, Pause, X } from "lucide-react";
import type { Document } from "@master-ai/shared";
import { roles, sources, type Devices } from "./capture/microphones.js";
import { useVoice, type UpdateEvents } from "./useVoice.js";
import { Level, VoiceSetup } from "./VoiceSetup.js";
import { Hints, Transcript, type AddNote } from "./LivePanel.js";
import "./live.css";

type Props = {
  sessionId: string; documents: Document[]; playerView: boolean;
  systemId?: string | null; header?: HTMLElement | null; panel?: HTMLElement | null;
  onEvents?: UpdateEvents; addNote?: AddNote;
};

const tabs = { hints: "Подсказки", lines: "Расшифровка", setup: "Настройки" };

function LastAnswer({ at }: { at?: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!at) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [at]);
  return at ? <>Последний ответ {Math.max(0, Math.floor((Date.now() - at) / 1000))} с назад</> : <>Анализ ждёт речь</>;
}

export function LiveMode({ sessionId, documents, playerView, header, panel, systemId, onEvents, addNote }: Props) {
  const voice = useVoice(sessionId, onEvents);
  const { phase, stop, settings } = voice;
  const [devices, setDevices] = useState<Devices>({ gm: "default", table: "" });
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
  const paused = phase === "paused";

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
    if (playerView && preview) stop();
  }, [playerView, preview, stop]);

  useEffect(() => {
    if (voice.error && phase === "off") {
      setOpen(true);
      setTab("setup");
    }
  }, [voice.error, phase]);

  useEffect(() => {
    if (playerView || phase !== "live") return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.code !== "KeyH"
        || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest("textarea, input, select, [contenteditable], [role=textbox]")) return;
      event.preventDefault();
      void voice.force();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [playerView, phase, voice.force]);

  const indicator = (active || preview) && <div className="live-indicator">
    <Mic size={16} /> {phase === "starting" || phase === "checking" ? "Включаем микрофоны…" : "Микрофоны включены"}
    <button type="button" className="btn-ghost" onClick={() => stop(phase === "live" ? "paused" : "off")}>
      <Pause size={13} /> {phase === "live" ? "Пауза" : "Отмена"}
    </button>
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
      {tab === "setup" && <VoiceSetup voice={voice} devices={devices} choose={setDevices} consent={consent} agree={agree}
        enable={() => { void voice.start(devices); setTab("hints"); }} />}
      {tab === "hints" && <Hints hints={voice.hints} systemId={systemId} addNote={addNote} hide={voice.hide} />}
      {tab === "lines" && <Transcript sessionId={sessionId} lines={voice.lines} setLines={voice.setLines} documents={documents} stop={stop} />}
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
      {paused && <button type="button" onClick={() => void voice.start(devices)}>Продолжить</button>}
      {(active || paused) && settings && <>
        {sources.map((source) => devices[source] && <span className="live-meter" key={source}>
          {roles[source]} <Level source={source} level={voice.levels[source]} />
        </span>)}
        <button type="button" className="btn-ghost" disabled={phase !== "live" || voice.analysis.busy} onClick={() => void voice.force()}
          title="Подскажи сейчас (Alt+H)" aria-keyshortcuts="Alt+H">Подскажи сейчас</button>
        <label><input type="checkbox" checked={settings.music} disabled={voice.saving}
          onChange={() => void voice.save({ ...settings, music: !settings.music })} /> Музыка сама</label>
        <button type="button" className="btn-ghost" onClick={() => { stop(); setOpen(false); }}>Выключить голос</button>
        <div className="live-state muted">
          {paused ? "На паузе" : voice.retrying ? <span title={voice.retrying}>Распознавание не отвечает, повторяем. {voice.retrying}</span> : voice.sending ? "Распознаём…" : "Ждём речь"}
          {!paused && <> · {voice.analysis.busy ? "Анализ…" : voice.analysis.error
            ? <span title={voice.analysis.error}>Ошибка анализа</span> : <LastAnswer at={voice.lastAnswer} />}</>}
        </div>
      </>}
      {!!voice.lost && (open || active || paused) && <span role="status">Потеряно фрагментов — {voice.lost}</span>}
      {!open && active && voice.error && <span role="alert">{voice.error}</span>}
    </div>}
    {panel ? createPortal(content, panel) : content}
  </>;
}
