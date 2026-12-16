/// <reference types="vite/client" />
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SpeechSettingsView } from "@master-ai/shared";
import guide from "../../../../../docs/speech-setup.md?url";
import { ApiError, request } from "../../api/client.js";
import { speechApi } from "../../api/speech.js";
import "./LocalSpeech.css";

type Model = "base" | "small" | "turbo" | "large";
type Choice = { server: "cpu" | "cuda"; model: Model };
type Status = {
  supported: boolean;
  gpu: string | null;
  managed: boolean;
  sizes: Record<Choice["server"] | Choice["model"], number>;
  models: Model[];
  installed: Choice | null;
  selected: Choice | null;
  hasFiles: boolean;
  progress: Choice & { phase: "download" | "check" | "unpack"; bytes: number; total: number } | null;
  state: "stopped" | "starting" | "running" | "restarting" | "failed";
  error: string | null;
  lastCrash: string | null;
};

const path = "/api/local-speech";
const mb = (size: number) => (size / 1e6).toLocaleString("ru", { maximumFractionDigits: 1 }) + " МБ";
const models: Record<Model, { name: string; id: string; note: string }> = {
  turbo: { name: "Точная", id: "large-v3-turbo", note: "Рекомендуем начать с неё." },
  large: { name: "Самая точная", id: "large-v3", note: "Отвечает медленнее «Точной». Лучше с видеокартой NVIDIA." },
  small: { name: "Быстрая", id: "small", note: "Для компьютера без видеокарты. Чаще ошибается в именах." },
  base: { name: "Лёгкая", id: "base", note: "Для слабого компьютера. Ошибок больше, чем у остальных." },
};
const phases = { download: "Скачивание", check: "Проверка SHA-256", unpack: "Распаковка" };
const states = {
  stopped: "Установлено", starting: "Загрузка модели, до минуты…", running: "Работает",
  restarting: "Повторный запуск…", failed: "Сервер остановлен",
};

function message(error: unknown) {
  return error instanceof ApiError ? error.message : "Нет связи с приложением. Повторите попытку.";
}

type Props = { view: SpeechSettingsView; onSwitch: () => void; onInstalled: () => void; children: ReactNode };

export function LocalSpeech({ view, children, ...actions }: Props) {
  if (view.managed === undefined) return children;
  return <Panel managed={view.managed} fingerprint={view.fingerprint} {...actions}>{children}</Panel>;
}

function Panel({ managed, fingerprint, onSwitch, onInstalled, children }: Omit<Props, "view"> & { managed: boolean; fingerprint: string | null }) {
  const [status, setStatus] = useState<Status>();
  const [choice, setChoice] = useState<Choice>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [ms, setMs] = useState<number>();
  const [confirm, setConfirm] = useState(false);
  const [extra, setExtra] = useState<Model>();
  const action = useRef(0);

  const polling = status?.progress || status?.state === "starting" || status?.state === "restarting";
  useEffect(() => {
    if (busy || (status && !polling) || error) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = await request<Status>(path, { signal: controller.signal });
        if (!controller.signal.aborted) setStatus(data);
      } catch (reason) {
        if (!controller.signal.aborted) setError(message(reason));
      }
    }, status ? 750 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [status, busy, polling, error]);

  const changed = !!status && status.managed && !status.progress && !!status.installed !== !!fingerprint;
  useEffect(() => { if (changed) onInstalled(); }, [changed]);

  async function run(name: string, payload?: object, unused?: Model) {
    const id = ++action.current;
    setError("");
    setMs(undefined);
    setBusy(name);
    setConfirm(false);
    setExtra(undefined);
    try {
      if (name === "test") {
        if (status?.state === "failed") await speechApi.startLocal();
        if (id !== action.current) return;
        const result = await speechApi.test(fingerprint!);
        if (id !== action.current) return;
        const data = await request<Status>(path);
        if (id !== action.current) return;
        if (result.ok) setMs(result.ms);
        else if (result.message !== data.error) setError(result.message);
        setStatus(data);
      } else {
        const mode = name === "mode";
        const remove = name === "remove";
        const data = await request<Status>(mode || remove ? path + (unused ? "/models/" + unused : "") : path + "/" + name, {
          method: mode ? "PUT" : remove ? "DELETE" : "POST", body: payload && JSON.stringify(payload),
        });
        if (id !== action.current) return;
        if (mode) onSwitch();
        else {
          setStatus(data);
          if (remove || name === "install") setChoice(undefined);
        }
      }
    } catch (reason) {
      if (id !== action.current) return;
      const data = await request<Status>(path).catch(() => undefined);
      if (id !== action.current) return;
      setStatus(data);
      if (message(reason) !== data?.error) setError(message(reason));
    } finally {
      if (id === action.current) setBusy("");
    }
  }

  const alert = error && <div role="alert">{error} <button type="button" className="btn-ghost"
    onClick={() => { setError(""); setStatus(undefined); }}>Обновить</button></div>;
  if (!status) return alert || <span className="muted">Проверяем настройки распознавания…</span>;
  if (status.managed !== managed) return <div role="alert">Настройки изменились. <button type="button" onClick={onSwitch}>Обновить</button></div>;

  const { installed, progress, sizes, gpu, state } = status;
  const selected = choice ?? progress ?? status.selected ?? installed;
  const server = gpu ? selected?.server ?? "cuda" : "cpu";
  const model = selected?.model ?? "turbo";
  const same = installed?.server === server && installed.model === model;
  const reuseModel = status.models.includes(model) && !same;
  const reuseServer = installed?.server === server && installed.model !== model;
  const size = (reuseServer ? 0 : sizes[server]) + (reuseModel ? 0 : sizes[model]);
  const amount = size < 1e9 ? mb(size) : (size / 1e9).toLocaleString("ru", { maximumFractionDigits: 1 }) + " ГБ";
  const starting = busy === "start" || busy === "test" || state === "starting" || state === "restarting";
  const locked = !!busy || !!progress || starting;
  return <div className="speech-settings local-speech">
    <strong>Распознавание речи</strong>
    {status.supported ? <div className="live-row" role="group" aria-label="Где распознавать речь">
      <button type="button" className="btn-ghost" aria-pressed={managed} disabled={locked}
        onClick={() => { if (!managed) void run("mode", { managed: true }); }}>На этом компьютере</button>
      <button type="button" className="btn-ghost" aria-pressed={!managed} disabled={locked}
        onClick={() => { if (managed) void run("mode", { managed: false }); }}>Другой сервер</button>
    </div> : <div className="muted">Установка одной кнопкой доступна в Windows x64. <a href={guide} target="_blank" rel="noreferrer">Настройка вручную</a>
      {managed && <button type="button" disabled={locked} onClick={() => void run("mode", { managed: false })}>Другой сервер</button>}
    </div>}
    {alert}
    {!managed && children}
    {managed && status.supported && <>
      {installed && !progress && <>
        <div role="status">{busy === "test" ? "Проверяем распознавание…" : busy === "start" ? states.starting : states[state]}
          {state === "running" && ms !== undefined && ", ответ за " + (ms / 1000).toLocaleString("ru", { maximumFractionDigits: 2 }) + " с"}
          <div className="muted">{installed.server === "cuda" ? "NVIDIA" : "Процессор"} · {models[installed.model].name} · {models[installed.model].id}</div>
          {state === "running" && status.lastCrash && <small className="muted">{status.lastCrash} Распознавание восстановлено.</small>}
        </div>
        <div className="live-row">
          {!starting && state !== "running" && <button type="button" disabled={locked} onClick={() => void run("start")}>Запустить</button>}
          <button type="button" className="btn-ghost" disabled={locked || !fingerprint} onClick={() => void run("test")}>Проверить</button>
          {(starting || state === "running") && <button type="button" className="btn-ghost" disabled={busy === "stop"}
            onClick={() => void run("stop")}>Остановить</button>}
        </div>
      </>}
      {status.error && <div role="alert">{status.error}
        {installed?.server === "cuda" && state === "failed" && <button type="button" className="btn-ghost"
          onClick={() => setChoice({ server: "cpu", model: installed.model })}>Выбрать процессор</button>}
      </div>}
      {progress ? <>
        <div role="status">{models[progress.model].name} · {phases[progress.phase]}{progress.total > 0 && ` · ${mb(progress.bytes)} из ${mb(progress.total)}`}</div>
        <progress value={progress.total ? progress.bytes : undefined} max={progress.total || 1} aria-label="Установка распознавания" />
        {state === "running" && <small className="muted">Пока новая модель готовится, речь распознаёт прежняя.</small>}
        <button type="button" className="btn-ghost" disabled={!!busy} onClick={() => void run("cancel")}>Отменить</button>
      </> : <details open={!installed || !same || state === "failed"}>
        <summary>{installed ? "Сменить модель или устройство" : "Выбор модели и устройства"}</summary>
        <fieldset disabled={locked}>
          <label>Модель распознавания
            <select value={model} onChange={(e) => setChoice({ server, model: e.target.value as Model })}>
              {(Object.keys(models) as Model[]).map((id) => <option key={id} value={id}>
                {models[id].name} · {models[id].id} · {installed?.model === id ? "выбрана" : status.models.includes(id) ? "скачана" : mb(sizes[id])}
              </option>)}
            </select>
            <small className="muted">{models[model].note}</small>
          </label>
          {gpu ? <label>Устройство
            <select value={server} onChange={(e) => setChoice({ server: e.target.value as Choice["server"], model })}>
              <option value="cuda">{gpu} · CUDA</option>
              <option value="cpu">Процессор</option>
            </select>
            <small className="muted">С NVIDIA загрузка больше, но распознавание быстрее.</small>
          </label> : <div className="muted">Используем процессор. Видеокарта NVIDIA не обнаружена.</div>}
          <small className="muted">
            <a href="https://github.com/ggml-org/whisper.cpp/releases/tag/b5907" target="_blank" rel="noreferrer">whisper.cpp</a> · MIT · {reuseServer ? "уже скачан" : mb(sizes[server])}
            <br /><a href="https://huggingface.co/ggerganov/whisper.cpp" target="_blank" rel="noreferrer">Модель Whisper</a> · MIT · {reuseModel ? "уже скачана" : mb(sizes[model])}
          </small>
          <button type="button" onClick={() => void run("install", { server, model })}>
            {same ? "Переустановить" : !installed ? "Установить распознавание на этот компьютер"
              : size ? "Скачать и включить" : "Включить эту модель"}{size > 0 && ` (${amount})`}
          </button>
          {size >= 1e9 && <small className="muted">Всего {mb(size)}</small>}
        </fieldset>
        {status.models.filter((id) => id !== installed?.model).map((id) => <div key={id} className="live-row">
          <span className="muted">{models[id].name} скачана, {mb(sizes[id])}</span>
          {extra === id ? <>
            <button type="button" disabled={locked} onClick={() => void run("remove", undefined, id)}>Удалить модель</button>
            <button type="button" className="btn-ghost" onClick={() => setExtra(undefined)}>Оставить</button>
          </> : <button type="button" className="btn-ghost" disabled={locked} aria-label={"Удалить модель " + models[id].name}
            onClick={() => setExtra(id)}>Удалить</button>}
        </div>)}
      </details>}
      <div className="speech-destination">Звук остаётся на компьютере.
        <div className="muted">Для живого анализа текст реплик получает нейросеть кампании.</div>
      </div>
      {status.hasFiles && !progress && (confirm ? <div className="live-row">
        Удалить сервер, все модели и недокачанные файлы?
        <button type="button" disabled={locked} onClick={() => void run("remove")}>Удалить всё</button>
        <button type="button" className="btn-ghost" onClick={() => setConfirm(false)}>Оставить</button>
      </div> : <button type="button" className="btn-ghost" disabled={locked}
        onClick={() => setConfirm(true)}>Удалить с компьютера</button>)}
    </>}
  </div>;
}
