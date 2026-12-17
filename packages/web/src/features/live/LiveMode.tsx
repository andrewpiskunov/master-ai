import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Mic, MicOff, Pause, Play, Sparkles, TriangleAlert } from "lucide-react";
import { parseCombat, speechServer, suggestionMode, type ActiveSystem, type CombatState, type Document } from "@master-ai/shared";
import { Button, IconButton, Wave } from "../../ui/Controls.js";
import { Modal } from "../../ui/Modal.js";
import { Popover } from "../../ui/Popover.js";
import { LocalHint } from "../play/LocalHint.js";
import { musicScene, type MusicControl } from "../audio/music-scene.js";
import { TablePanel } from "./TablePanel.js";
import type { SaveCombat } from "./TablePlanPanel.js";
import { useAutoImages } from "../suggestions/useAutoImages.js";
import type { Suggestions } from "../suggestions/useSuggestions.js";
import type { Helper } from "../suggestions/SuggestionTray.js";
import { devicesKey, isPlayer, rememberedDevices, roles, sources, type Devices } from "./capture/devices.js";
import { useVoice, type UpdateEvents, type Voice, type TableInput } from "./useVoice.js";
import { InputStatus, Level, sourceName, VoiceSetup } from "./VoiceSetup.js";
import { Transcript, type AddNote } from "./LivePanel.js";
import "./live.css";

// То, чем карточки предложений в ленте пользуются из голосового режима.
export type LiveControl = { helper: Helper; prepare?: (names: string[]) => void; claimed: string[] };

// За это время пауза в разговоре становится заминкой. После восьми минут это уже перерыв.
const lullFrom = 150_000;
const lullUntil = 480_000;
const lullPause = 600_000;
const sceneLife = 30 * 60_000;

type Props = {
  sessionId: string; documents: Document[]; playerView: boolean;
  musicRef?: Ref<MusicControl | null>;
  finishRef?: Ref<Pick<Voice, "finish"> | null>; ending?: boolean;
  onHint?: () => void; panel?: HTMLElement | null;
  onEvents?: UpdateEvents; addNote?: AddNote;
  system?: ActiveSystem; combat?: CombatState;
  action?: TableInput;
  version?: string; change?: SaveCombat;
  suggestions?: Suggestions; controlRef?: Ref<LiveControl | null>;
  onCombat?: (combat: CombatState) => void; reviewCombat?: () => void; openCard?: (id: string) => void;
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

export function LiveMode({ sessionId, documents, playerView, onHint, panel, onEvents, addNote, finishRef, ending,
  system, combat, onCombat, reviewCombat, openCard, musicRef, action: chatAction, version, change, suggestions, controlRef }: Props) {
  // Предложения по трекеру относятся к этому состоянию боя. Правка другой части сессии их не отменяет.
  const combatKey = useMemo(() => JSON.stringify(combat ?? null), [combat]);
  const voice = useVoice(sessionId, onEvents, system, combatKey, suggestions?.refresh);
  useAutoImages(suggestions, voice, playerView || !!ending);
  const { phase, stop, settings } = voice;
  const [devices, setDevices] = useState<Devices>(rememberedDevices);
  const [open, setOpen] = useState(false);
  const handled = useRef<string>();
  useEffect(() => {
    if (!settings || !chatAction || handled.current === chatAction.id || ending) return;
    handled.current = chatAction.id;
    if (chatAction.correction) {
      musicScene.invalidate();
      voice.resume.current = undefined;
      voice.setTurn(undefined);
      voice.setCombatStart(undefined);
      voice.propose();
    }
    if (chatAction.note && settings.hints) voice.note();
    if (chatAction.cue) voice.react(chatAction.cue, chatAction.id, chatAction.text, chatAction.at, chatAction.documents,
      true, undefined, chatAction.details);
    else if (chatAction.details && voice.resume.current) voice.resume.current = { ...voice.resume.current, details: chatAction.details };
  }, [chatAction, voice.react, voice.setTurn, voice.setCombatStart, voice.propose, voice.resume, voice.note, settings, ending]);
  const [invite, setInvite] = useState<{ id: string; names: string[] }>();
  const [asked, setAsked] = useState<number>();
  const { analysis, lastAnswer, waiting } = voice;
  const answered = !!asked && !waiting && !analysis.busy && (!!analysis.error || (lastAnswer?.at ?? 0) >= asked);
  useEffect(() => {
    if (!answered) return;
    const timer = setTimeout(() => setAsked(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [answered]);
  const claimed = JSON.stringify(voice.claimed.flatMap((offer) => offer.plan.actions.map((action) => JSON.stringify(action))));
  const gathering = !!voice.combatStart || !onCombat;
  useImperativeHandle(controlRef, () => settings ? {
    claimed: JSON.parse(claimed) as string[],
    prepare: gathering ? undefined : (names: string[]) => setInvite({ id: crypto.randomUUID(), names }),
    helper: {
      settings, saving: voice.saving, save: (next) => void voice.save(next), busy: analysis.busy || waiting,
      error: answered ? analysis.error : "", nothing: answered && !analysis.error && !lastAnswer?.suggested,
      ask: () => { setAsked(Date.now()); void voice.force(phase !== "live"); },
    },
  } : null, [settings, voice.saving, analysis.busy, analysis.error, waiting, answered, lastAnswer?.suggested, claimed, gathering, phase]);

  const live = useRef(voice);
  live.current = voice;
  const lull = useRef<{ id?: string; at: number }>({ at: -Infinity });
  const attentive = phase === "live" && !playerView && !ending && !!settings?.hints && suggestionMode(settings, "idea") !== "off" && !combat?.combatants.length;
  useEffect(() => {
    if (!attentive) return;
    const timer = setInterval(() => {
      const { lines, speaking } = live.current;
      const last = lines.at(-1);
      const now = Date.now();
      const silence = last ? now - Date.parse(last.endedAt) : 0;
      if (!last || speaking || silence < lullFrom || silence > lullUntil || lull.current.id === last.id || now - lull.current.at < lullPause ||
        !lines.some((line) => line.relevant && now - Date.parse(line.endedAt) < lullUntil)) return;
      lull.current = { id: last.id, at: now };
      live.current.lull();
    }, 10_000);
    return () => clearInterval(timer);
  }, [attentive]);
  const [transcript, setTranscript] = useState(false);
  const key = `master-ai:voice-consent:${sessionId}`;
  const [consent, setConsent] = useState(() => {
    try { return sessionStorage.getItem(key) === "yes"; }
    catch { return false; }
  });
  const preview = phase === "preview" || phase === "checking";
  const active = phase === "live" || phase === "starting";
  const heard = voice.latest(chatAction);
  useImperativeHandle(musicRef, () => settings ? {
    enabled: settings.music, voiceActive: active, saving: voice.saving,
    resume: !version || (voice.resume.current?.lastSignal?.at ?? "") >= version ? voice.resume.current : undefined,
    heard: settings.hints && heard ? { id: heard.id, text: heard.text, details: heard.details } : undefined,
    arrival: settings.music && heard?.documents?.length && !heard.cue && !heard.correction
      ? { id: heard.id, documents: heard.documents } : undefined,
    last: voice.resume.current?.scene && Date.now() - Date.parse(voice.resume.current.lastSignal?.at ?? "") < sceneLife ? voice.resume.current : undefined,
    toggle: () => void voice.save({ ...settings, music: !settings.music }),
  } : null, [settings, active, voice.saving, voice.resume, version, heard?.id, heard?.text, heard?.documents, heard?.cue, heard?.correction, heard?.details]);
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
    setOpen(false);
  }

  useEffect(() => {
    if (playerView || ending) {
      if (preview) stop();
      setOpen(false);
      setTranscript(false);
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
  const plans = <TablePanel documents={documents} combat={combat} system={system} voice={voice} playerView={playerView}
    action={chatAction} version={combatKey} change={change} invite={invite} addNote={addNote} onCombat={onCombat} reviewCombat={reviewCombat} openCard={openCard} />;
  const planPanel = panel ? createPortal(plans, panel, "plans") : panel === undefined && plans;
  if (playerView) return <>{active && <div className="ui-line live-indicator">{indicator}{pause}</div>}{planPanel}</>;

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

  const hints = <>
    {voice.waiting && <div className="live-row">
      <Button disabled>Жду конец фразы</Button>
      <Button disabled={voice.analysis.busy} onClick={() => void voice.force(true)}>По предыдущей</Button>
    </div>}
    {active && settings?.hints && voice.recent && <LocalHint key={voice.recent.line.id}
      {...voice.recent} documents={documents} combat={combat ?? parseCombat(null, system)} system={system} openCard={openCard} />}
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
        <VoiceSetup voice={voice} suggestions={suggestions?.items} devices={devices} documents={documents} played={played} choose={choose} consent={consent} agree={agree}
          enable={() => { void voice.start(devices); setOpen(false); }} />
        {linesButton()}
      </section>
    </Modal>}
    {transcript && <Modal title="Вся расшифровка" className="voice-sheet" onClose={() => setTranscript(false)}>
      <Transcript sessionId={sessionId} lines={voice.lines} setLines={voice.setLines} documents={documents} clear={voice.clear} />
    </Modal>}
    {planPanel}
    {panel ? createPortal(hints, panel) : panel === undefined && hints}
  </>;
}
