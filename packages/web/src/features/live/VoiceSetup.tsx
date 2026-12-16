import { useEffect, useState, useSyncExternalStore } from "react";
import type { Document } from "@master-ai/shared";
import { callSupported, deviceError, isPlayer, players, roles, sources, type Devices, type InputId } from "./capture/devices.js";
import { SpeechDialog } from "./SpeechSettingsForm.js";
import { speechDestination, speechName } from "./CloudSpeech.js";
import type { Voice } from "./useVoice.js";

export function Level({ source, levels }: { source: InputId; levels: Voice["levels"] }) {
  const level = useSyncExternalStore(levels.subscribe, () => levels.values[source] ?? 0);
  return <meter min={0} max={1} value={Math.min(1, Math.sqrt(level * 4))} aria-label={`Уровень — ${roles[source]}`} />;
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

  return (
    <div className="live-stack">
      {!running && <>
        <div className="live-privacy">
          Встроенные модели обрабатывают звук на этом компьютере. При выборе внешнего сервиса звук уходит ему.
          Приложение не сохраняет аудио. Текст расшифровки уходит нейросети кампании даже при локальном распознавании.
        </div>
        <label><input type="checkbox" checked={consent} onChange={(e) => {
          if (preview || voice.phase === "paused") voice.stop();
          agree(e.target.checked);
        }} /> Все участники согласны на распознавание и анализ речи</label>
        {sources.filter((id) => devices[id]).map((id) => {
          const title = id === "gm" ? "Мой микрофон" : id === "table" ? "Общий микрофон" : roles[id];
          return <fieldset key={id} className="live-settings">
            <legend className="live-row">{title} <Level source={id} levels={voice.levels} />
              <button type="button" className="btn-ghost" aria-label={`Убрать · ${title}`} onClick={() => change(id, "")}>Убрать</button>
            </legend>
            {id === "call" ? <small>После запуска или проверки нажмите «Подключить звонок» у шкалы и выберите вкладку со звуком.</small> :
              <select aria-label={`Микрофон — ${roles[id]}`} value={devices[id]} onChange={(e) => change(id, e.target.value)}>
                <option value="default">По умолчанию</option>
                {inputs.map((input, i) => <option key={input.deviceId} value={input.deviceId}>{input.label || `Микрофон ${i + 1}`}</option>)}
                {devices[id] !== "default" && !inputs.some((d) => d.deviceId === devices[id]) &&
                  <option value={devices[id]}>Нет в списке устройств</option>}
              </select>}
            {isPlayer(id) && <select aria-label={`Персонаж — ${roles[id]}`} value={devices.characters?.[id] ?? ""} onChange={(e) => {
              voice.stop();
              choose({ ...devices, characters: { ...devices.characters, [id]: e.target.value } });
            }}>
              <option value="">{characters.length ? "Выберите персонажа" : "Сначала создайте карточку игрока"}</option>
              {characters.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>}
          </fieldset>;
        })}
        <div className="live-row">
          {!devices.gm && <button type="button" className="btn-ghost" onClick={() => add("gm")}>+ Мой микрофон</button>}
          {!devices.table && <button type="button" className="btn-ghost" onClick={() => add("table")}>+ Общий микрофон</button>}
          {nextPlayer && <button type="button" className="btn-ghost" onClick={() => add(nextPlayer)}>+ Микрофон игрока</button>}
          {!devices.call && (callSupported()
            ? <button type="button" className="btn-ghost" onClick={() => change("call", "call")}>+ Звук звонка</button>
            : <small className="muted">Звук звонка недоступен. Откройте игру в Chrome или Edge на localhost или по HTTPS.</small>)}
        </div>
        {error && <span role="alert">{error}</span>}
        <button type="button" className="btn-ghost" disabled={!preview && !valid} onClick={() => preview ? voice.stop() : void voice.start(devices, true)}>
          {preview ? "Закончить проверку" : "Проверить уровни"}
        </button>
        <small className="muted">При проверке уровней звук остаётся в браузере. После разрешения доступа появятся названия устройств.</small>
      </>}
      <div className="speech-choice">
        {!view ? speechError ? <><span role="alert">{speechError}</span>
          <button type="button" onClick={reload}>Повторить загрузку</button></> : "Загрузка настроек речи…" : <>
          <span>{view.fingerprint ? "Распознавание: " + speechName(view) + " · " + speechDestination(view)
            : "Выберите речевую модель"}</span>
          <button type="button" className={view.fingerprint ? "btn-ghost" : undefined}
            onClick={() => { setChoosing(true); void reload(); }}>{view.fingerprint ? "Сменить" : "Выбрать"}</button>
        </>}
        {choosing && <SpeechDialog form={voice.speech} close={() => setChoosing(false)} />}
      </div>
      {!running && <>
        {played && <span role="alert">Встреча уже завершена. Откройте следующую сессию или верните этой статус «Запланировано» на её странице.</span>}
        <button type="button" disabled={!valid || !voice.ready || played} onClick={enable}>
          {voice.phase === "paused" ? "Продолжить запись" : "Включить голос"}
        </button>
      </>}
      {running && voice.firstPhrase && <div className="live-check">Первая фраза — {voice.firstPhrase}</div>}
      {settings && <fieldset className="live-settings" disabled={voice.saving}>
        <legend>Анализ сцены</legend>
        <label><input type="checkbox" checked={settings.hints} onChange={() => void voice.save({ ...settings, hints: !settings.hints })} /> Показывать подсказки</label>
        <label><input type="checkbox" checked={settings.journal} onChange={() => void voice.save({ ...settings, journal: !settings.journal })} /> Записывать события в журнал</label>
        <label>Интервал анализа, с
          <input type="number" min={20} max={300} step={1} key={settings.intervalSec} defaultValue={Math.max(20, settings.intervalSec)}
            onBlur={(e) => {
              const input = e.target;
              if (input.validity.valid && input.value && input.valueAsNumber !== settings.intervalSec) {
                void voice.save({ ...settings, intervalSec: input.valueAsNumber });
              }
              input.value = String(Math.max(20, settings.intervalSec));
            }} />
        </label>
      </fieldset>}
      {running && <button type="button" className="btn-ghost" onClick={() => voice.stop()}>Сменить микрофоны</button>}
    </div>
  );
}
