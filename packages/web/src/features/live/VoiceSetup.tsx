import { useEffect, useState } from "react";
import type { SpeechSettingsView, SpeechSource } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { roles, sources, type Devices } from "./capture/microphones.js";
import { SpeechSettingsForm } from "./SpeechSettingsForm.js";
import type { Voice } from "./useVoice.js";

export function Level({ source, level }: { source: SpeechSource; level: number }) {
  return <meter min={0} max={1} value={Math.min(1, Math.sqrt(level * 4))} aria-label={`Уровень — ${roles[source]}`} />;
}

function SpeechCheck() {
  const [config, setConfig] = useState<SpeechSettingsView>();
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let current = true;
    liveApi.speech().then((view) => { if (current) setConfig(view); }).catch(() => {});
    return () => { current = false; };
  }, []);

  async function check() {
    setTesting(true);
    try {
      const view = await liveApi.speech();
      setConfig(view);
      if (!view.settings) {
        setMessage("Сначала укажите сервер распознавания.");
        return;
      }
      const result = await liveApi.testSpeech();
      setMessage(result.ok === false ? result.message || "Проверьте настройки распознавания." : "Распознавание доступно.");
    } catch {
      setMessage("Проверка не удалась. Проверьте адрес сервера и ключ.");
    } finally { setTesting(false); }
  }

  return (
    <div className="live-stack">
      <SpeechSettingsForm />
      {config?.settings && <span>{config.local ? "Локальный сервер" : "Внешний сервер"} · {new URL(config.settings.baseUrl).host}</span>}
      <button type="button" className="btn-ghost" onClick={check} disabled={testing}>{testing ? "Проверяем…" : "Проверить распознавание"}</button>
      {message && <span role="status">{message}</span>}
    </div>
  );
}

export function VoiceSetup({ voice, devices, choose, consent, agree, enable }: {
  voice: Voice; devices: Devices; choose: (devices: Devices) => void;
  consent: boolean; agree: (value: boolean) => void; enable: () => void;
}) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const preview = voice.phase === "preview" || voice.phase === "checking";
  const duplicate = !!devices.gm && devices.gm === devices.table;
  const valid = !duplicate && (devices.table || devices.gm) && consent;
  const running = voice.phase === "live" || voice.phase === "starting";
  const settings = voice.settings;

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
          Звук уходит на сервер распознавания. При облачном распознавании он покидает компьютер.
          Приложение не сохраняет аудио. Текст расшифровки уходит нейросети кампании даже при локальном распознавании.
        </div>
        <label><input type="checkbox" checked={consent} onChange={(e) => {
          if (preview || voice.phase === "paused") voice.stop();
          agree(e.target.checked);
        }} /> Все участники согласны на распознавание и анализ речи</label>
        {sources.map((source) => <label key={source}>
          <span className="live-row">{source === "gm" ? "Мастер" : "Игроки · общий микрофон"} <Level source={source} level={voice.levels[source]} /></span>
          <select aria-label={`Микрофон — ${roles[source]}`} value={devices[source]} onChange={(e) => {
            voice.stop();
            choose({ ...devices, [source]: e.target.value });
          }}>
            <option value="">Выключен</option>
            <option value="default">По умолчанию</option>
            {inputs.map((input, i) => <option key={input.deviceId} value={input.deviceId}>{input.label || `Микрофон ${i + 1}`}</option>)}
            {devices[source] && devices[source] !== "default" && !inputs.some((d) => d.deviceId === devices[source]) &&
              <option value={devices[source]}>Нет в списке устройств</option>}
          </select>
        </label>)}
        {duplicate && <span role="alert">Выбран один и тот же микрофон. Оставьте одну роль или выберите другое устройство.</span>}
        <button type="button" className="btn-ghost" disabled={!valid} onClick={() => preview ? voice.stop() : void voice.start(devices, true)}>
          {preview ? "Закончить проверку" : "Проверить уровни"}
        </button>
        <small className="muted">При проверке уровней звук остаётся в браузере. После разрешения доступа появятся названия устройств.</small>
        <SpeechCheck />
        <button type="button" disabled={!valid || !settings} onClick={enable}>Включить голос</button>
      </>}
      {settings && <fieldset className="live-settings" disabled={voice.saving}>
        <legend>Анализ сцены</legend>
        <label><input type="checkbox" checked={settings.hints} onChange={() => void voice.save({ ...settings, hints: !settings.hints })} /> Показывать подсказки</label>
        <label><input type="checkbox" checked={settings.journal} onChange={() => void voice.save({ ...settings, journal: !settings.journal })} /> Записывать события в журнал</label>
        <label>Интервал анализа, с
          <input type="number" min={10} max={300} step={1} key={settings.intervalSec} defaultValue={settings.intervalSec}
            onBlur={(e) => {
              const input = e.target;
              if (input.validity.valid && input.value && input.valueAsNumber !== settings.intervalSec) {
                void voice.save({ ...settings, intervalSec: input.valueAsNumber });
              }
              input.value = String(settings.intervalSec);
            }} />
        </label>
      </fieldset>}
      {running && <button type="button" className="btn-ghost" onClick={() => voice.stop()}>Сменить микрофоны</button>}
    </div>
  );
}
