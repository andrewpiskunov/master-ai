import { useEffect, useState } from "react";
import {
  isLocalSpeechServer, speechServer, SpeechSettingsSchema, SpeechUpdateSchema, type SpeechSettingsView,
} from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { speechApi } from "../../api/speech.js";
import { ModelSelect, type ModelOption } from "../../ui/ModelSelect.js";
import { LocalSpeech } from "./LocalSpeech.js";
import "./speech.css";

// whisper.cpp берёт модель из файла при запуске, другие локальные серверы — из этого поля.
const localModels: ModelOption[] = [
  { id: "large-v3-turbo", note: "быстрая и точная" }, { id: "large-v3", note: "точнее, медленнее" },
  { id: "medium" }, { id: "small", note: "для слабого компьютера" },
];
const cloudModels: ModelOption[] = [
  { id: "whisper-1", note: "OpenAI" }, { id: "gpt-4o-transcribe", note: "OpenAI" }, { id: "gpt-4o-mini-transcribe", note: "OpenAI" },
  { id: "whisper-large-v3-turbo", note: "Groq" }, { id: "whisper-large-v3", note: "Groq" },
];
const defaults = SpeechSettingsSchema.parse({ baseUrl: "http://127.0.0.1:8080", model: "large-v3-turbo" });

export function SpeechSettingsForm() {
  const [revision, reload] = useState(0);
  const [view, setView] = useState<SpeechSettingsView | null>(null);
  const [settings, setSettings] = useState(defaults);
  const [configured, setConfigured] = useState(false);
  const [key, setKey] = useState("");
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    speechApi.get().then((data) => {
      if (!active) return;
      setView(data);
      setSettings(data.settings ?? defaults);
      setConfigured(!!data.settings);
    }).catch(() => {
      if (active) setError("Не удалось загрузить настройки речи. Обновите страницу.");
    });
    return () => { active = false; };
  }, [revision]);

  if (!view) return error ? <p role="alert">{error}</p> : <p className="muted">Загрузка настроек речи…</p>;

  const url = speechServer(settings.baseUrl);
  const changedServer = view.hasApiKey && url && url.origin !== speechServer(view.settings?.baseUrl ?? "")?.origin;
  const dirty = !view.settings || Object.entries(settings).some(([field, value]) =>
    view.settings?.[field as keyof typeof settings] !== value) || !!key || remove;

  async function submit(test: boolean) {
    const input = SpeechUpdateSchema.safeParse({ settings, apiKey: remove ? null : key.trim() || undefined });
    if (!input.success) {
      setError("Проверьте адрес HTTP или HTTPS, путь с / и ключ API без пробелов.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (test) {
        const result = await speechApi.test();
        if (result.ok) setMessage(result.message + " " + result.ms + " мс.");
        else setError(result.message);
      } else {
        const saved = await speechApi.save(input.data);
        setView(saved);
        setSettings(saved.settings ?? defaults);
        setKey("");
        setRemove(false);
        setMessage("Настройки сохранены.");
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Нет связи с приложением. Повторите попытку.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <LocalSpeech view={view} onSwitch={() => { setView(null); setKey(""); setRemove(false); setMessage(""); setError(""); reload(revision + 1); }}>
    <form className="speech-settings" aria-label="Распознавание речи"
      onChange={() => { setError(""); setMessage(""); }}
      onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
      {/* Настроенный сервер сворачиваем: перед игрой важнее микрофоны. */}
      <details open={!configured}>
        <summary>Распознавание речи{view.settings && <span className="muted"> · {speechServer(view.settings.baseUrl)?.host}</span>}</summary>
        <fieldset disabled={busy}>
          <label>Адрес сервера
            <input type="url" required maxLength={500} value={settings.baseUrl}
              onChange={(e) => { setSettings({ ...settings, baseUrl: e.target.value }); setKey(""); }} />
          </label>
          <label>Путь к API
            <input required maxLength={200} value={settings.path} onChange={(e) => setSettings({ ...settings, path: e.target.value })} />
          </label>
          <div className="speech-model">
            <ModelSelect id="speech-model" label="Модель" emptyLabel="Выбирает сервер" value={settings.model}
              models={url && !isLocalSpeechServer(url) ? cloudModels : localModels} onChange={(model) => setSettings({ ...settings, model })} />
            <label>Язык
              <input maxLength={10} value={settings.language} onChange={(e) => setSettings({ ...settings, language: e.target.value })} />
            </label>
          </div>
          <label>Ключ API
            <input type="password" autoComplete="new-password" value={key} maxLength={4096} disabled={remove}
              placeholder={view.hasApiKey && !changedServer ? "Сохранён" : "Если требуется сервером"}
              onChange={(e) => setKey(e.target.value)} />
          </label>
          {changedServer && <p className="muted">При смене сервера сохранённый ключ удалится.</p>}
          {view.hasApiKey && !changedServer && (
            <label className="checkbox">
              <input type="checkbox" checked={remove} onChange={(e) => { setRemove(e.target.checked); setKey(""); }} />
              Удалить сохранённый ключ
            </label>
          )}
        </fieldset>
      </details>
      <div className="speech-destination" aria-live="polite">
        <strong>{!url ? "Укажите адрес сервера." : isLocalSpeechServer(url)
          ? "Звук остаётся на компьютере." : "Звук уходит на " + url.host + "."}</strong>
        <div className="muted">Для живого анализа текст реплик получает нейросеть кампании.</div>
      </div>
      <div className="speech-actions">
        {dirty && <button type="submit" disabled={busy}>Сохранить</button>}
        <button type="button" className="btn-ghost" disabled={dirty || busy} onClick={() => void submit(true)}>Проверить</button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div role="status" className="muted">{busy ? "Подождите…" : message || (dirty && "Сохраните настройки перед проверкой.")}</div>
    </form>
    </LocalSpeech>
  );
}
