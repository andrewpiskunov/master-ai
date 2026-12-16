import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Settings, Trash2, X } from "lucide-react";
import { isLocalSpeechServer, speechLanguages, type LocalModel, type SpeechSettingsView } from "@master-ai/shared";
import { speechApi } from "../../api/speech.js";
import { Button, IconButton, Segments, ErrorMessage, Loading, Row } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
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
          <IconButton label="Отменить загрузку" disabled={busy}
            onClick={() => void change(speechApi.cancel)}><X size={15} /></IconButton>
        </> : !installed ?
          <Button disabled={disabled || !!view.progress} onClick={() => void change(() => speechApi.download(id))}><Download size={14} />Скачать</Button>
          : confirm === id ? <>
            <Button className="ui-danger" disabled={busy} onClick={() => {
              setConfirm(undefined); void change(() => speechApi.remove(id));
            }}>Удалить?</Button>
            <Button onClick={() => setConfirm(undefined)}>Нет</Button>
          </> : <>
            <IconButton label={"Удалить " + name} disabled={busy} className={current ? "speech-remove" : "speech-reveal"}
              onClick={() => setConfirm(id)}><Trash2 size={16} /></IconButton>
            {current ? used : <Button variant={id === downloaded ? "primary" : "outline"} disabled={disabled || !!error}
              onClick={() => void change(() => speechApi.select(id))}>Использовать</Button>}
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
        {saved ? <IconButton label="Изменить" title={"Настроить " + providers[id]} disabled={busy} onClick={() => edit(id)}>
          <Settings size={16} />
        </IconButton> : <Button disabled={busy} onClick={() => edit(id)}>
          {id === "openai" ? "Добавить API-ключ" : "Настроить"}
        </Button>}
        {current ? used : saved && <Button disabled={busy}
          onClick={() => void change(() => speechApi.select("cloud"))}>Использовать</Button>}
      </div></td>
    </tr>;
  })}</>;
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
    <div className="ui-between">
      {!close && <h2>Речевая модель</h2>}
      <Segments label="Место распознавания" options={{ local: "На этом компьютере", cloud: "Облако" }}
        value={cloud ? "cloud" : "local"} onChange={setTab} />
    </div>
    {!cloud && view.unavailable && <ErrorMessage>{view.unavailable}</ErrorMessage>}
    <div className="ui-panel speech-frame">
      <table className={cloud ? "is-cloud" : ""} aria-label={cloud ? "Облако" : "На этом компьютере"}>
        <thead><tr><th>Модель</th><th>Качество</th>{!cloud && <th className="speech-size">Размер</th>}
          <th><span className="sr-only">Действие</span></th></tr></thead>
        <tbody>{cloud ? <CloudRows view={view} form={form} edit={edit} />
          : <LocalRows view={view} form={form} downloaded={downloaded} />}</tbody>
      </table>
      <Row className="speech-language">
        <div className="ui-col"><strong>Язык</strong><small>Язык, на котором вы говорите.{automatic && " " + automatic.name + " определяет его сам."}</small></div>
        <Select ariaLabel="Язык" value={view.language} disabled={busy}
          onChange={(v) => void change(() => speechApi.language(v))}
          options={Object.entries(speechLanguages).map(([value, label]) => ({ value, label }))} />
      </Row>
    </div>
    <div className="speech-licenses">{view.models.map((m) =>
      <span key={m.id}><a href={m.url} target="_blank" rel="noreferrer">{m.name}</a> · {licenses[m.id]}</span>)}</div>
    {!editing && error && <ErrorMessage>{error} <Button variant="link" onClick={reload}>Обновить</Button></ErrorMessage>}
  </section>;

  return <>
    {close ? createPortal(<Modal title="Речевая модель" onClose={close} className="speech-dialog">{table}</Modal>, document.body) : table}
    {editing && createPortal(<Modal title={providers[editing]} onClose={() => edit()} className="speech-editor">
      <CloudSpeech form={form} provider={editing} close={() => edit()} />
    </Modal>, document.body)}
  </>;
}

export function SpeechDialog({ form, close }: { form: SpeechForm; close: () => void }) {
  return form.view ? <SpeechModels form={form} view={form.view} close={close} /> : null;
}

export function SettingsPage() {
  const form = useSpeechSettings();
  return <main className="ui-page speech-page">
    <h1 className="page-title">Настройки</h1>
    {form.view ? <SpeechModels form={form} view={form.view} />
      : form.error ? <ErrorMessage>{form.error} <Button onClick={form.reload}>Повторить загрузку</Button></ErrorMessage>
      : <Loading>Загрузка настроек речи…</Loading>}
  </main>;
}
