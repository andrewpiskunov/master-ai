import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Trash2, X } from "lucide-react";
import { isLocalSpeechServer, speechLanguages, type LocalModel, type SpeechSettingsView } from "@master-ai/shared";
import { speechApi } from "../../api/speech.js";
import { Modal } from "../../ui/Modal.js";
import { CloudSpeech, configured, providers, type Provider } from "./CloudSpeech.js";
import { useSpeechSettings, type SpeechForm } from "./useSpeechSettings.js";
import "./speech.css";

const descriptions = {
  "gigaam-v4": "Быстрая. Точнее всех на русском.",
  "parakeet-v3": "Быстрая. 25 европейских языков.",
  "whisper-turbo": "Больше всего языков. На процессоре заметно медленнее.",
};
const licenses = { "gigaam-v4": "MIT", "parakeet-v3": "NVIDIA · CC-BY-4.0", "whisper-turbo": "OpenAI · MIT" };
const used = <span className="speech-used">✓ Используется</span>;
type Props = { form: SpeechForm; view: SpeechSettingsView };

function LocalRows({ view, form: { busy, change }, downloaded }: Props & { downloaded?: LocalModel }) {
  const [confirm, setConfirm] = useState<LocalModel>();
  return <>{view.models.map(({ id, name, size, installed, compatible, error }) => {
    const current = view.active === id && !!view.fingerprint;
    const progress = view.progress?.model === id ? view.progress : null;
    const disabled = busy || !compatible || !!view.unavailable;
    const quality = id === "gigaam-v4" ? "Отлично" : "Очень хорошо";
    return <tr key={id} className={current ? "is-current" : !compatible ? "is-muted" : ""}>
      <th scope="row">{name}<small>{descriptions[id]}</small>{error && <small role="alert">{error}</small>}</th>
      <td>{compatible ? quality : "Не поддерживает ваш язык"}</td>
      <td className="speech-size">{Math.ceil(size / 1e6)} МБ</td>
      <td><div className="speech-actions">
        {progress ? <>
          <progress aria-label={"Загрузка " + name} max={progress.total} value={progress.bytes} />
          <span title={progress.checking ? "Проверка SHA-256" : undefined}>{Math.floor(progress.bytes * 100 / progress.total)}%</span>
          <button type="button" className="speech-icon" aria-label="Отменить загрузку" disabled={busy}
            onClick={() => void change(speechApi.cancel)}><X size={15} /></button>
        </> : !installed ?
          <button type="button" disabled={disabled || !!view.progress} onClick={() => void change(() => speechApi.download(id))}>Скачать</button>
          : confirm === id ? <>
            <button type="button" className="speech-delete" disabled={busy} onClick={() => {
              setConfirm(undefined); void change(() => speechApi.remove(id));
            }}>Удалить?</button>
            <button type="button" onClick={() => setConfirm(undefined)}>Нет</button>
          </> : <>
            <button type="button" className="speech-icon" aria-label={"Удалить " + name} disabled={busy}
              onClick={() => setConfirm(id)}><Trash2 size={14} /></button>
            {current ? used : <button type="button" className={id === downloaded ? "speech-primary" : undefined} disabled={disabled || !!error}
              onClick={() => void change(() => speechApi.select(id))}>Использовать</button>}
          </>}
      </div></td>
    </tr>;
  })}</>;
}

function CloudRows({ view, form: { change, busy }, edit }: Props & { edit: (id: Provider) => void }) {
  return <>{(["openai", "compatible"] as const).map((id) => {
    const saved = configured(view) === id && view.settings;
    const current = saved && view.active === "cloud";
    const hint = id === "openai" ? "Отправляет звук в OpenAI."
      : saved && isLocalSpeechServer(new URL(saved.baseUrl)) ? "Звук остаётся на компьютере." : "Отправляет звук в настроенный вами сервис.";
    return <tr key={id} className={current ? "is-current" : ""}>
      <th scope="row">{providers[id]}<small>{hint}</small>{saved && <small>{saved.baseUrl}{saved.model && " · " + saved.model}</small>}</th>
      <td>Не измерено</td>
      <td><div className="speech-actions">
        <button type="button" disabled={busy} onClick={() => edit(id)}>
          {saved ? "Изменить" : id === "openai" ? "Добавить API-ключ" : "Настроить"}
        </button>
        {current ? used : saved && <button type="button" disabled={busy}
          onClick={() => void change(() => speechApi.select("cloud"))}>Использовать</button>}
      </div></td>
    </tr>;
  })}</>;
}

function Close({ close }: { close: () => void }) {
  return <button type="button" autoFocus className="speech-icon speech-close" aria-label="Закрыть" onClick={close}><X size={18} /></button>;
}

function SpeechModels({ form, view, close }: Props & { close?: () => void }) {
  const [tab, setTab] = useState<"local" | "cloud">();
  const cloud = tab ? tab === "cloud" : view.active === "cloud";
  const [editing, setEditing] = useState<Provider>();
  const { busy, error, setError, change, reload } = form;
  const previous = useRef(view.models);
  const [downloaded, setDownloaded] = useState<LocalModel>();
  useEffect(() => {
    // Учитываем только модели, скачанные при открытой таблице, в том числе на другой вкладке.
    const added = view.models.find((m) => m.installed && previous.current.some((old) => old.id === m.id && !old.installed));
    previous.current = view.models;
    const id = added?.id ?? downloaded;
    setDownloaded(id !== view.active && view.models.some((m) => m.id === id && m.installed) ? id : undefined);
  }, [view.models, view.active, downloaded]);

  function edit(next?: Provider) { setError(""); setEditing(next); }
  const automatic = !cloud && view.models.find((m) => m.id === view.active && m.id !== "whisper-turbo");

  const table = <section className="speech-models" aria-label="Речевая модель">
    <div className="speech-title">
      <h2>Речевая модель</h2>
      <div className="speech-switch" role="group" aria-label="Место распознавания">
        <button type="button" aria-pressed={!cloud} onClick={() => setTab("local")}>На этом компьютере</button>
        <button type="button" aria-pressed={cloud} onClick={() => setTab("cloud")}>Облако</button>
      </div>
      {close && <Close close={close} />}
    </div>
    {!cloud && view.unavailable && <p role="alert">{view.unavailable}</p>}
    <div className="speech-frame">
      <table className={cloud ? "is-cloud" : ""} aria-label={cloud ? "Облако" : "На этом компьютере"}>
        <thead><tr><th>Модель</th><th>Качество</th>{!cloud && <th className="speech-size">Размер</th>}
          <th><span className="sr-only">Действие</span></th></tr></thead>
        <tbody>{cloud ? <CloudRows view={view} form={form} edit={edit} />
          : <LocalRows view={view} form={form} downloaded={downloaded} />}</tbody>
      </table>
      <div className="speech-language">
        <div>Язык<small>Язык, на котором вы говорите.{automatic && " " + automatic.name + " определяет его сам."}</small></div>
        <select aria-label="Язык" value={view.language} disabled={busy}
          onChange={(e) => void change(() => speechApi.language(e.target.value))}>
          {Object.entries(speechLanguages).map(([code, title]) => <option key={code} value={code}>{title}</option>)}
        </select>
      </div>
    </div>
    <div className="speech-licenses">{view.models.map((m) =>
      <span key={m.id}><a href={m.url} target="_blank" rel="noreferrer">{m.name}</a> · {licenses[m.id]}</span>)}</div>
    {!editing && error && <p role="alert">{error} <button type="button" onClick={reload}>Обновить</button></p>}
  </section>;

  return <>
    {!close && table}
    {editing ? createPortal(<Modal title={providers[editing]} onClose={() => edit()} className="speech-editor">
      <Close close={() => edit()} />
      <CloudSpeech form={form} provider={editing} close={() => edit()} />
    </Modal>, document.body) : close && createPortal(
      <Modal title="Речевая модель" onClose={close} className="speech-dialog">{table}</Modal>, document.body)}
  </>;
}

export function SpeechDialog({ form, close }: { form: SpeechForm; close: () => void }) {
  return form.view ? <SpeechModels form={form} view={form.view} close={close} /> : null;
}

export function SettingsPage() {
  const form = useSpeechSettings();
  return <main className="speech-page">
    <h1 className="page-title">Настройки</h1>
    {form.view ? <SpeechModels form={form} view={form.view} />
      : form.error ? <p role="alert">{form.error} <button type="button" onClick={form.reload}>Повторить загрузку</button></p>
      : <p className="muted">Загрузка настроек речи…</p>}
  </main>;
}
