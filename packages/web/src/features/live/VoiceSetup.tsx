import { useEffect, useState, useSyncExternalStore } from "react";
import { AudioLines, ChevronDown, Mic, Phone, Plus, X } from "lucide-react";
import { Button, IconButton, Switch } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import type { Document } from "@master-ai/shared";
import { callSupported, deviceError, isPlayer, players, roles, sources, type Devices, type InputId } from "./capture/devices.js";
import { SpeechDialog } from "./SpeechSettingsForm.js";
import { speechDestination, speechName } from "./CloudSpeech.js";
import type { Voice } from "./useVoice.js";
import { ImageApproval } from "./SceneIllustration.js";

export function Level({ source, levels }: { source: InputId; levels: Voice["levels"] }) {
  const level = useSyncExternalStore(levels.subscribe, () => levels.values[source] ?? 0);
  const value = Math.min(10, Math.round(Math.sqrt(level * 4) * 10));
  return <span className="live-meter" role="meter" aria-valuemin={0} aria-valuemax={10}
    aria-valuenow={value} aria-label={`Уровень — ${roles[source]}`}>
    {Array.from({ length: 10 }, (_, i) => <i key={i} className={i < value ? "lit" : ""} />)}
  </span>;
}

export function sourceName(id: InputId) {
  return id === "gm" ? "Мой микрофон" : id === "table" ? "Общий микрофон" : roles[id];
}

export function InputStatus({ voice, id }: { voice: Voice; id: InputId }) {
  const status = voice.inputs[id];
  if (!status) return null;
  if (status.state === "waiting") return <Button onClick={() => void voice.reconnect(id)}>Подключить звонок</Button>;
  if (status.state === "lost") return <div className="ui-col">
    <span role="alert">{status.message}</span>
    <Button onClick={() => void voice.reconnect(id)}>Подключить снова · {roles[id]}</Button>
  </div>;
  if (status.state === "connecting") return <small>{status.message || "Подключаем…"}</small>;
  return <small>{voice.recognition[id] === "retry" ? "Повторяем…" :
    voice.recognition[id] === "sending" ? "Отправляем…" : "Подключён"}</small>;
}

function Step({ n, title }: { n: number; title: string }) {
  return <div className="ui-line"><span className="voice-step">{n}</span><h2>{title}</h2></div>;
}

export function VoiceSetup({ voice, devices, documents, played, choose, consent, agree, enable }: {
  documents: Document[]; played?: boolean;
  voice: Voice; devices: Devices; choose: (devices: Devices) => void;
  consent: boolean; agree: (value: boolean) => void; enable: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const { view, error: speechError, reload } = voice.speech;
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const preview = voice.phase === "preview" || voice.phase === "checking";
  const characters = documents.filter((d) => d.type === "pc");
  const error = deviceError(devices, characters.map((d) => d.id));
  const valid = !error && consent;
  const nextPlayer = players.find((id) => !devices[id]);
  const running = voice.phase === "live" || voice.phase === "starting";
  const settings = voice.settings;

  // «По умолчанию» годится только первому входу, второму нужен свой микрофон.
  function add(id: InputId) {
    const used = sources.map((source) => devices[source]);
    change(id, used.includes("default") ? inputs.find((d) => !used.includes(d.deviceId))?.deviceId ?? "default" : "default");
  }

  function change(id: InputId, value: string) {
    voice.stop();
    const next = { ...devices };
    if (value) next[id] = value;
    else {
      delete next[id];
      if (isPlayer(id)) {
        next.characters = { ...devices.characters };
        delete next.characters[id];
      }
    }
    choose(next);
  }

  useEffect(() => {
    let current = true;
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    function refresh() {
      media.enumerateDevices().then((all) => {
        if (current) setInputs(all.filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default"));
      }).catch(() => {});
    }
    refresh();
    media.addEventListener?.("devicechange", refresh);
    return () => {
      current = false;
      media.removeEventListener?.("devicechange", refresh);
    };
  }, [voice.phase, voice.error]);

  const [more, setMore] = useState(false);
  const status = preview ? "Проверяем звук…" : error ? "Проверьте входы" : !voice.ready ? "Проверьте модель"
    : !consent ? "Нужно согласие" : "Всё готово";
  const addButton = (id: InputId, label: string) => <Button variant="link" onClick={() => id === "call" ? change(id, "call") : add(id)}>
    <Plus size={16} />{label}
  </Button>;
  return <div className="ui-stack voice-setup">
    <span role="status" className={voice.ready && valid && !preview ? "live-ok" : "live-warn"}><i className="ui-dot" /> {status}</span>
    <section className="ui-stack">
      <div className="ui-between">
        <Step n={1} title="Микрофоны" />
        {running ? <Button variant="link" onClick={() => voice.stop()}>Сменить микрофоны</Button> :
          <Button variant="link" disabled={!preview && !valid} onClick={() => preview ? voice.stop() : void voice.start(devices, true)}>
            <AudioLines size={16} />{preview ? "Закончить проверку" : "Проверить звук"}
          </Button>}
      </div>
      <div>{sources.filter((id) => devices[id]).map((id) => {
        const title = sourceName(id);
        const options = [{ value: "default", label: "По умолчанию" }, ...inputs.map((input, i) => ({
          value: input.deviceId, label: input.label || `Микрофон ${i + 1}`,
        }))];
        if (!options.some((o) => o.value === devices[id])) options.push({ value: devices[id]!, label: "Нет в списке устройств" });
        return <div key={id} className="voice-input">
          <span className="ui-line">{id === "call" ? <Phone size={16} /> : <Mic size={16} />}{title}</span>
          <Level source={id} levels={voice.levels} />
          {id !== "call" && <Select ariaLabel={`Микрофон — ${roles[id]}`} value={devices[id]!} disabled={running}
            options={options} onChange={(v) => change(id, v)} />}
          {!running && <IconButton label={`Убрать · ${title}`} onClick={() => change(id, "")}><X size={16} /></IconButton>}
          {isPlayer(id) && <div className="voice-character">
            <Select ariaLabel={`Персонаж — ${roles[id]}`} value={devices.characters?.[id] ?? ""} disabled={running}
              placeholder="Выберите персонажа"
              options={[{ value: "", label: characters.length ? "Выберите персонажа" : "Сначала создайте карточку игрока" },
                ...characters.map((d) => ({ value: d.id, label: d.title }))]}
              onChange={(value) => {
                voice.stop();
                choose({ ...devices, characters: { ...devices.characters, [id]: value } });
              }} />
          </div>}
          {id === "call" && !running && <small>После запуска или проверки нажмите «Подключить звонок» у шкалы и выберите вкладку со звуком.</small>}
          <InputStatus voice={voice} id={id} />
        </div>;
      })}</div>
      {!running && <div className="live-row">
        {!devices.gm && addButton("gm", "Мой микрофон")}
        {!devices.table && addButton("table", "Общий микрофон")}
        {nextPlayer && addButton(nextPlayer, "Микрофон игрока")}
        {!devices.call && (callSupported() ? addButton("call", "Звук звонка")
          : <small>Звук звонка недоступен. Откройте игру в Chrome или Edge на localhost или по HTTPS.</small>)}
      </div>}
      {error && <span role="alert">{error}</span>}
      {preview && <small>При проверке уровней звук остаётся в браузере. После разрешения доступа появятся названия устройств.</small>}
      {running && voice.firstPhrase && <div>Первая фраза — {voice.firstPhrase}</div>}
    </section>
    <section className="ui-stack">
      <Step n={2} title="Речевая модель" />
      <div className="ui-between voice-indent">
        {!view ? speechError ? <><span role="alert">{speechError}</span>
          <Button onClick={reload}>Повторить загрузку</Button></> : "Загрузка настроек речи…" : <>
          <span>{view.fingerprint ? speechName(view) + " · " + speechDestination(view) : "Выберите речевую модель"}</span>
          <Button variant="link" onClick={() => { setChoosing(true); void reload(); }}>{view.fingerprint ? "Сменить" : "Выбрать"}</Button>
        </>}
        {choosing && <SpeechDialog form={voice.speech} close={() => setChoosing(false)} />}
      </div>
    </section>
    <section className="ui-stack">
      <Step n={3} title="Согласие участников" />
      <div className="ui-between voice-indent">
        <div className="ui-col">Все согласны на распознавание речи
          <small>{!view?.fingerprint ? "Получатель звука зависит от модели." : view.local ? "Звук остаётся на компьютере." : "Звук получит внешний сервис."}
            {" "}Аудио не сохраняется. Текст анализирует ИИ кампании.</small>
        </div>
        <Switch label="Все участники согласны на распознавание и анализ речи" checked={consent} onChange={(v) => {
          if (preview || running || voice.phase === "paused") voice.stop();
          agree(v);
        }} />
      </div>
    </section>
    {settings && <section className="ui-col" aria-label="Анализ сцены">
      <div className="ui-between">Показывать подсказки<Switch label="Показывать подсказки" checked={settings.hints}
        disabled={voice.saving} onChange={(hints) => void voice.save({ ...settings, hints })} /></div>
      <div className="ui-between">Записывать события в журнал<Switch label="Записывать события в журнал" checked={settings.journal}
        disabled={voice.saving} onChange={(journal) => void voice.save({ ...settings, journal })} /></div>
      <div className="ui-between">Подбирать музыку по сцене<Switch label="Подбирать музыку по сцене" checked={settings.music}
        disabled={voice.saving} onChange={(music) => void voice.save({ ...settings, music })} /></div>
      {settings.music && devices.gm && voice.speech.view?.active === "gigaam-v4" && <>
        <div className="ui-between">Менять музыку до конца фразы<Switch label="Менять музыку до конца фразы" checked={settings.earlyMusic !== false}
          disabled={voice.saving} onChange={(earlyMusic) => void voice.save({ ...settings, earlyMusic })} /></div>
        <small>GigaAM несколько раз проверит речь мастера на этом компьютере. Если прогноз изменится, вернётся прежний трек.</small>
      </>}
      <ImageApproval voice={voice} />
      <Button variant="link" aria-expanded={more} onClick={() => setMore(!more)}>Ещё<ChevronDown size={16} /></Button>
      {more && <>
        <label>Интервал анализа, с
          <input type="number" disabled={voice.saving} min={20} max={300} step={1} key={settings.intervalSec} defaultValue={Math.max(20, settings.intervalSec)}
            onBlur={(e) => {
              const input = e.target;
              if (input.validity.valid && input.value && input.valueAsNumber !== settings.intervalSec) {
                void voice.save({ ...settings, intervalSec: input.valueAsNumber });
              }
              input.value = String(Math.max(20, settings.intervalSec));
            }} />
        </label>
        <small>Интервал задаёт частоту фонового разбора ИИ. Музыка и сбор инициативы реагируют сразу после распознавания речи.</small>
        <small>Во время проверки звук остаётся в браузере. Сначала получите согласие участников.</small>
      </>}
    </section>}
    {played && <span role="alert">Встреча уже завершена. Откройте следующую сессию или верните этой статус «Запланировано» на её странице.</span>}
    {!running && <Button variant="primary" disabled={!valid || !voice.ready || played} onClick={enable}>
      <Mic size={16} />{voice.phase === "paused" ? "Продолжить запись" : "Начать слушать"}
    </Button>}
  </div>;
}
