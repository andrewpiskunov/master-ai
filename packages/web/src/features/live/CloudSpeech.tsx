import { useEffect, useRef, useState } from "react";
import { isLocalSpeechServer, speechServer, SpeechUpdateSchema, type SpeechSettingsView } from "@master-ai/shared";
import { speechApi } from "../../api/speech.js";
import { Button, ErrorMessage, Row, Switch } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import type { SpeechForm } from "./useSpeechSettings.js";

export const providers = { openai: "OpenAI", compatible: "Совместимый сервис" };
export type Provider = keyof typeof providers;
const openai = "https://api.openai.com";
const path = "/v1/audio/transcriptions";
const models = ["gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"];

export function configured({ settings }: SpeechSettingsView): Provider | undefined {
  if (!settings) return;
  return settings.baseUrl.replace(/\/+$/, "") === openai && settings.path === path && models.includes(settings.model)
    ? "openai" : "compatible";
}

export function speechName(view: SpeechSettingsView) {
  if (view.active === "cloud") return providers[configured(view)!];
  return view.models.find((m) => m.id === view.active)?.name;
}

export function speechDestination(view: SpeechSettingsView) {
  if (view.local) return "на этом компьютере";
  return configured(view) === "openai" ? "звук уходит в OpenAI" : "звук уходит на " + speechServer(view.settings!.baseUrl)?.host;
}

export function CloudSpeech({ provider, form, close }: { provider: Provider; form: SpeechForm; close: () => void }) {
  const { view, busy, error, change, setError } = form;
  const official = provider === "openai";
  const [settings, update] = useState(() => configured(view!) === provider ? view!.settings! : {
    baseUrl: official ? openai : "", model: official ? models[0] : "", path, language: view!.language,
  });
  const [key, setKey] = useState("");
  const [remove, setRemove] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const url = speechServer(settings.baseUrl);
  const saved = view?.hasApiKey && url && url.origin === speechServer(view.settings!.baseUrl)?.origin;

  async function save() {
    const input = SpeechUpdateSchema.safeParse({ settings, apiKey: remove ? null : key.trim() || undefined });
    if (!input.success) {
      setError("Проверьте адрес HTTP или HTTPS, путь с / и ключ API без пробелов.");
      return;
    }
    request.current = new AbortController();
    const { signal } = request.current;
    if (await change(() => speechApi.save(input.data, signal), signal)) close();
  }

  return <form className="speech-cloud" onSubmit={(e) => { e.preventDefault(); void save(); }} onChange={() => setError("")}>
    <div className="ui-stack">
      {!official && <>
        <label>Адрес сервера
          <input disabled={busy} type="url" required maxLength={500} placeholder="https://…" value={settings.baseUrl}
            onChange={(e) => { update({ ...settings, baseUrl: e.target.value }); setKey(""); setRemove(false); }} />
        </label>
        <label>Путь к API
          <input disabled={busy} required maxLength={200} value={settings.path} onChange={(e) => update({ ...settings, path: e.target.value })} />
        </label>
      </>}
      {!official && <label>Модель
        <input disabled={busy} maxLength={200} value={settings.model} placeholder="Выбирает сервис"
          onChange={(e) => update({ ...settings, model: e.target.value })} />
      </label>}
      <label>Ключ API
        <input type="password" autoComplete="new-password" value={key} maxLength={4096} disabled={busy || remove} required={official && !saved}
          placeholder={saved ? "Сохранён" : official ? "" : "Если требуется сервисом"} onChange={(e) => setKey(e.target.value)} />
      </label>
      {official && <label>Модель
        <Select ariaLabel="Модель" disabled={busy} value={settings.model} onChange={(model) => update({ ...settings, model })}
          options={models.map((value) => ({ value, label: value }))} />
      </label>}
      {view?.hasApiKey && !saved && <small>При смене сервера сохранённый ключ удалится.</small>}
      {saved && !official && <Row>Удалить сохранённый ключ
        <Switch label="Удалить сохранённый ключ" checked={remove} disabled={busy} onChange={(checked) => { setRemove(checked); setKey(""); }} />
      </Row>}
      <p className="muted">{url && isLocalSpeechServer(url) && "Звук остаётся на компьютере. "}
        Для проверки отправим секунду тишины{url ? " на " + url.host : ""}.</p>
      {error && <ErrorMessage>{error}</ErrorMessage>}
    </div>
    <div className="modal-actions">
      <Button variant="link" onClick={close}>Отмена</Button>
      <Button type="submit" variant="primary" disabled={busy}>{busy ? "Проверяем…" : "Сохранить"}</Button>
    </div>
  </form>;
}
