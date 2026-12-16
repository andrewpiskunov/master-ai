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

export function useSpeechSettings() {
  const [view, setView] = useState<SpeechSettingsView | null>(null);
  const [settings, setSettings] = useState(defaults);
  const [configured, setConfigured] = useState(false);
  const [key, setKey] = useState("");
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [revision, setRevision] = useState(0);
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

  function reload() {
    setView(null);
    setError("");
    setMessage("");
    setKey("");
    setRemove(false);
    setRevision((n) => n + 1);
  }

  // Установка распознавания меняет готовность к записи, но панель при этом остаётся на месте.
  function refresh() { speechApi.get().then(setView).catch(reload); }

  const dirty = !view?.managed && (!view?.settings || Object.entries(settings).some(([field, value]) =>
    view.settings?.[field as keyof typeof settings] !== value) || !!key || remove);
  const ready = !busy && !dirty && !!view?.fingerprint && !error;

  async function submit() {
    const input = SpeechUpdateSchema.safeParse({ settings, apiKey: remove ? null : key.trim() || undefined });
    if (!input.success) {
      setError("Проверьте адрес HTTP или HTTPS, путь с / и ключ API без пробелов.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      let saved = view;
      if (dirty) {
        saved = await speechApi.save(input.data);
        setView(saved);
        setSettings(saved.settings ?? defaults);
        setKey("");
        setRemove(false);
      }
      if (!saved?.fingerprint) { reload(); return; }
      const result = await speechApi.test(saved.fingerprint);
      if (result.ok) setMessage(result.message + " " + result.ms + " мс.");
      else setError(result.message);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) reload();
      setError(e instanceof ApiError ? e.message : "Нет связи с приложением. Повторите попытку.");
    } finally {
      setBusy(false);
    }
  }

  return {
    view, settings, setSettings, configured, key, setKey, remove, setRemove, busy, error, setError, message, setMessage,
    dirty, ready, reload, refresh, submit,
  };
}

export type SpeechForm = ReturnType<typeof useSpeechSettings>;

function WhisperHelp({ url, path }: { url: URL; path: string }) {
  const [copied, setCopied] = useState("");
  // В копируемую команду не подставляем произвольный текст из полей формы.
  if (url.protocol !== "http:" || url.pathname !== "/" || !/^\/[a-z0-9./_-]+$/i.test(path)) return null;
  const host = url.hostname === "localhost" ? "127.0.0.1" : url.hostname.replace(/[\[\]]/g, "");
  const command = `.\\whisper-server.exe -m .\\ggml-large-v3-turbo.bin -l ru --host ${host} --port ${url.port || 80} --inference-path ${path}`;
  async function copy() {
    try { await navigator.clipboard.writeText(command); setCopied("Скопировано"); }
    catch { setCopied("Выделите команду и нажмите Ctrl+C."); }
  }
  return <details>
    <summary>Как запустить whisper.cpp в Windows</summary>
    <p>Распакуйте сборку whisper.cpp. Положите файл модели ggml-large-v3-turbo.bin рядом с whisper-server.exe.
      Откройте PowerShell в этой папке, выполните команду и оставьте окно открытым.</p>
    <code>{command}</code>
    <div className="live-row">
      <button type="button" className="btn-ghost" onClick={() => void copy()}>Скопировать команду</button>
      <small role="status">{copied}</small>
    </div>
  </details>;
}

export function SpeechSettingsForm({ form }: { form: SpeechForm }) {
  const {
    view, settings, setSettings, configured, key, setKey, remove, setRemove, busy, error, setError, message, setMessage,
    dirty, reload, refresh, submit,
  } = form;
  if (!view) return <>
    {error ? <p role="alert">{error} <button type="button" onClick={reload}>Повторить загрузку</button></p>
      : <p className="muted">Загрузка настроек речи…</p>}
    <button type="button" disabled>Сохранить и проверить</button>
  </>;
  const url = speechServer(settings.baseUrl);
  const changedServer = view.hasApiKey && url && url.origin !== speechServer(view.settings?.baseUrl ?? "")?.origin;
  const saved = view.settings && speechServer(view.settings.baseUrl);

  return (
    <LocalSpeech view={view} onSwitch={reload} onInstalled={refresh}>
    <form className="speech-settings" aria-label="Распознавание речи"
      onChange={() => { setError(""); setMessage(""); }}
      onSubmit={(e) => { e.preventDefault(); void submit(); }}>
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
          {url && isLocalSpeechServer(url) && <WhisperHelp key={settings.baseUrl + settings.path} url={url} path={settings.path} />}
        </fieldset>
      </details>
      <div className="speech-destination" aria-live="polite">
        <strong>{saved ? "Сейчас звук получит " + saved.host + "." : "Получатель звука не задан."}</strong>
        {view.settings && <div className="muted">{view.settings.baseUrl.replace(/\/+$/, "")}{view.settings.path}</div>}
        {saved && <div>{view.local ? "Звук остаётся на компьютере." : "Звук покидает компьютер."}</div>}
        <div className="muted">Для живого анализа текст реплик получает нейросеть кампании.</div>
      </div>
      <div className="speech-actions">
        <button type="submit" disabled={busy}>{dirty ? "Сохранить и проверить" : "Проверить"}</button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div role="status" className="muted">{busy ? "Подождите…" : message || (dirty && "До сохранения запись недоступна. Проверка отправит секунду тишины.")}</div>
    </form>
    </LocalSpeech>
  );
}
