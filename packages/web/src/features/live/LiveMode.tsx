import { useEffect, useImperativeHandle, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Mic, MicOff, Pause, Play, Sparkles, TriangleAlert } from "lucide-react";
import { parseCombat, speechServer, type ActiveSystem, type CombatState, type Document } from "@master-ai/shared";
import { Button, IconButton, Wave } from "../../ui/Controls.js";
import { Modal } from "../../ui/Modal.js";
import { Popover } from "../../ui/Popover.js";
import { LocalHint } from "../play/LocalHint.js";
import type { MusicControl } from "../audio/music-scene.js";
import { SceneCombat } from "../play/SceneCombat.js";
import { devicesKey, isPlayer, rememberedDevices, roles, sources, type Devices } from "./capture/devices.js";
import { useVoice, type UpdateEvents, type Voice } from "./useVoice.js";
import { InputStatus, Level, sourceName, VoiceSetup } from "./VoiceSetup.js";
import { Hints, Transcript, type AddNote } from "./LivePanel.js";
import "./live.css";

type Props = {
  sessionId: string; documents: Document[]; playerView: boolean;
  musicRef?: Ref<MusicControl | null>;
  finishRef?: Ref<Pick<Voice, "finish"> | null>; ending?: boolean;
  systemId?: string | null; onHint?: () => void; panel?: HTMLElement | null;
  onEvents?: UpdateEvents; addNote?: AddNote;
  system?: ActiveSystem; combat?: CombatState;
  onCombat?: (combat: CombatState) => void; openCard?: (id: string) => void;
};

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

export function LiveMode({ sessionId, documents, playerView, onHint, panel, systemId, onEvents, addNote, finishRef, ending,
  system, combat, onCombat, openCard, musicRef }: Props) {
  const voice = useVoice(sessionId, onEvents, system);
  const { phase, stop, settings } = voice;
  const [devices, setDevices] = useState<Devices>(rememberedDevices);
  const [open, setOpen] = useState(false);
  const [roster, setRoster] = useState<string[]>();
  const [transcript, setTranscript] = useState(false);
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
  const fault = sources.some((source) => voice.inputs[source]?.state === "lost");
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
  }

  useEffect(() => {
    if (playerView || ending) {
      if (preview) stop();
      setOpen(false);
      setTranscript(false);
      setRoster(undefined);
    }
  }, [playerView, ending, preview, stop]);

  useEffect(() => {
    if (voice.error && phase === "off") {
      setTranscript(false);
      setOpen(true);
    }
  }, [voice.error, phase]);

  useEffect(() => {
    if (playerView || ending || phase !== "live") return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.code !== "KeyH"
        || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest("textarea, input, select, [contenteditable], [role=textbox], [role=switch], [aria-modal=true]")) return;
      event.preventDefault();
      onHint?.();
      void voice.force();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [playerView, ending, phase, voice.force, onHint]);

  useEffect(() => {
    if (!panel || playerView || !voice.hints.length && !voice.recent && !voice.combatStart && !voice.waiting) return;
    const feed = panel.closest(".game-feed");
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [panel, playerView, voice.hints, voice.recent?.line, voice.combatStart, voice.waiting]);

  if (ending) return null;
  const played = documents.some((d) => d.id === sessionId && d.status === "played");
  const starting = phase === "starting";
  const warning = fault || voice.error || voice.retrying;
  const state = starting ? builtIn ? "Готовим модель" : "Включаем микрофоны…" : paused ? "Пауза"
    : fault ? "Микрофон потерян" : voice.inputs.call?.state === "waiting" ? "Подключите звонок" : "Слушаю";
  const action = paused ? "Продолжить" : starting ? "Отмена" : "Пауза";
  function toggle() {
    if (paused) {
      if (voice.ready && !played && consent) void voice.start(devices);
      else setOpen(true);
    } else stop(starting ? "off" : "paused");
  }
  const pause = <IconButton label={action} onClick={toggle}>{paused ? <Play size={14} /> : <Pause size={14} />}</IconButton>;
  const indicator = <>{warning ? <TriangleAlert size={16} role="img" aria-label="Сбой записи" /> :
    paused ? <MicOff size={16} /> : <Mic size={16} />}<span>{state}</span></>;
  if (playerView) return active ? <div className="ui-line live-indicator">{indicator}{pause}</div> : null;

  const errors = <>
    {voice.loadError && <div role="alert">Не удалось загрузить голосовой режим. <Button onClick={voice.retry}>Повторить</Button></div>}
    {voice.error && <div role="alert">{voice.error}</div>}
    {voice.analysis.error && <div role="alert">Ошибка анализа · {voice.analysis.error}</div>}
    {!!voice.lost && <span className="live-fault" role="status">Потеряно фрагментов — {voice.lost}
      {voice.lastLost && ` · последний — ${roles[voice.lastLost.source]}, ${new Date(voice.lastLost.at).toLocaleTimeString("ru-RU")}`}
    </span>}
  </>;
  const linesButton = (after?: () => void) => <Button variant="link" onClick={() => {
    after?.();
    if (preview) stop();
    setTranscript(true);
  }}>Вся расшифровка</Button>;

  const latest = voice.hints[0];
  const quote = latest && voice.lines.filter((line) => line.relevant && !line.missed && line.endedAt <= latest.createdAt
    && (!latest.characterId || latest.characterId === line.characterId)).at(-1);
  const hints = <>
    {voice.waiting && <div className="live-row">
      <Button disabled>Жду конец фразы</Button>
      <Button disabled={voice.analysis.busy} onClick={() => void voice.force(true)}>По предыдущей</Button>
    </div>}
    {active && settings?.hints && voice.recent && <LocalHint key={voice.recent.line.id}
      {...voice.recent} documents={documents} combat={combat ?? parseCombat(null, system)} system={system} openCard={openCard} />}
    {settings?.hints && quote && <div className="ui-col">
      <span className="ui-line muted"><i className="ui-dot actor-pc" />{quote.speaker || roles[quote.source]}</span>{quote.text}
    </div>}
    {settings?.hints && voice.hints.length > 0 && <Hints hints={voice.hints} systemId={systemId} system={system}
      documents={documents} addNote={addNote} hide={voice.hide} />}
    {(active || paused) && voice.combatStart && onCombat && combat && (roster
      ? <SceneCombat ids={roster} documents={documents} combat={combat} system={system}
          cancel={() => setRoster(undefined)} add={(next) => {
            onCombat(next);
            voice.combatReady();
            setRoster(undefined);
          }} />
      : <Button onClick={() => setRoster(voice.combatStart)}>К бою</Button>)}
  </>;
  return <>
    {active || paused ? <div className={"ui-line live-indicator " + (warning || paused ? "live-warn" : "live-ok")}>
      <Popover label={state} trigger={<>{indicator}{!paused && !warning && !starting && <Wave />}</>}>
        {(dismiss) => <div className="ui-stack voice-tools">
          <div className="ui-between">
            <strong className={paused || warning ? "ui-line live-warn" : "ui-line live-ok"}>{state}</strong>
            <Button aria-label={action + " · голос"} onClick={toggle}>{paused ? <Play size={14} /> : <Pause size={14} />}{action}</Button>
          </div>
          {errors}
          {starting && builtIn && <small>Готовим распознавание, до минуты…</small>}
          {sources.map((source) => {
            if (!devices[source]) return null;
            const character = isPlayer(source) && documents.find((d) => d.id === devices.characters?.[source]);
            return <div className="ui-col" key={source}>
              <div className="ui-between"><span>{character ? character.title : sourceName(source)}</span>
                <Level source={source} levels={voice.levels} /></div>
              <InputStatus id={source} voice={voice} />
            </div>;
          })}
          <Button disabled={phase !== "live" || voice.analysis.busy || voice.waiting} aria-label="Подсказать сейчас" aria-keyshortcuts="Alt+H"
            onClick={() => { dismiss(); onHint?.(); void voice.force(); }}>
            <Sparkles size={16} />Подсказать сейчас<small>Alt+H</small>
          </Button>
          <section className="ui-stack">
            <div className="ui-between"><strong>Расшифровка</strong>{linesButton(dismiss)}</div>
            {!voice.lines.length && <small>Реплик пока нет.</small>}
            {voice.lines.slice(-3).map((line) => <div className="ui-col" key={line.id}>
              <div className="ui-line"><strong>{line.speaker || roles[line.source]}</strong>
                <time>{new Date(line.startedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time></div>
              {line.text}
            </div>)}
          </section>
          <small>{recipient && <span>Звук → {recipient}</span>}
            {!paused && <> · {voice.retrying ? "Распознавание не отвечает, повторяем. " + voice.retrying : voice.sending ? "Распознаём…" : "Ждём речь"}
              {" · "}{voice.analysis.busy ? "Анализ…" : <LastAnswer {...voice.lastAnswer} />}</>}
          </small>
          <section className="ui-between">
            <Button variant="link" onClick={() => { dismiss(); setOpen(true); }}>Микрофоны и модель</Button>
            <Button variant="link" onClick={() => { dismiss(); stop(); }}>Выключить голос</Button>
          </section>
        </div>}
      </Popover>
      {pause}
    </div> : <Button variant="link" className="voice-off" title="Голос выключен" onClick={() => setOpen(true)}>
      <MicOff size={16} />Включить голос
    </Button>}
    {open && <Modal title="Включение голоса" className="voice-sheet" onClose={close}>
      <section className="ui-stack" aria-label="Голосовой режим">
        {errors}
        <VoiceSetup voice={voice} devices={devices} documents={documents} played={played} choose={choose} consent={consent} agree={agree}
          enable={() => { void voice.start(devices); setOpen(false); }} />
        {linesButton()}
      </section>
    </Modal>}
    {transcript && <Modal title="Вся расшифровка" className="voice-sheet" onClose={() => setTranscript(false)}>
      <Transcript sessionId={sessionId} lines={voice.lines} setLines={voice.setLines} documents={documents} clear={voice.clear} />
    </Modal>}
    {panel ? createPortal(hints, panel) : panel === undefined && hints}
  </>;
}
