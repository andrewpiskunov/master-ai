import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { readSheet, type Campaign, type CliProviderInfo, type Document, type GameSystemSummary } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { audioApi } from "../../api/audio.js";
import { systemsApi } from "../../api/systems.js";
import { CLI_MODELS, DEFAULT_API_MODEL } from "../campaigns/ManageCampaign.js";
import { SpeechDialog } from "../live/SpeechSettingsForm.js";
import { useSpeechSettings } from "../live/useSpeechSettings.js";
import { speechName } from "../live/CloudSpeech.js";
import "./readiness.css";

function models(campaign: Campaign, cli?: CliProviderInfo) {
  const { llmProvider, llmSettings: settings } = campaign;
  const { fast, cliModel, model, hasApiKey } = settings;
  const useCli = llmProvider === "cli" || fast?.provider === "cli";
  const useApi = llmProvider === "openai" || fast?.provider === "openai";
  if (useCli && !cli) return { ok: false, text: "Не удалось узнать клиент нейросети" };
  const wrong = (id?: string) => cli && id && CLI_MODELS[cli.name] &&
    !CLI_MODELS[cli.name].some((m) => m.id === id) && Object.values(CLI_MODELS).some((list) => list.some((m) => m.id === id));
  if (fast?.provider === "cli" && wrong(fast.model)) return { ok: false, text: "Быстрая модель не подходит к " + cli?.name };
  if (llmProvider === "cli" && wrong(cliModel)) return { ok: false, text: "Основная модель не подходит к " + cli?.name };
  if (useApi && !hasApiKey) return { ok: false, text: "Для модели нужен ключ API" };
  const local = cliModel || cli?.name;
  const remote = model || DEFAULT_API_MODEL;
  const main = llmProvider === "cli" ? local : remote;
  const quick = fast ? fast.model || (fast.provider === "cli" ? local : remote) : main;
  return { ok: true, text: "Модель " + main + " · быстрая " + quick };
}

type Data = { system?: GameSystemSummary; cli?: CliProviderInfo; tracks?: number };
export function GameReadiness({ campaign, documents, createHero }: {
  campaign: Campaign; documents: Document[]; createHero: () => void;
}) {
  const { id, systemId } = campaign;
  const [data, setData] = useState<Data>();
  const speech = useSpeechSettings();
  const [setup, setSetup] = useState(false);
  // Тем, кто играет без голоса или музыки, полный список не нужен каждый раз.
  const key = "master-ai:readiness-folded:" + id;
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(key) !== "yes"; }
    catch { return true; }
  });
  function fold(next: boolean) {
    setOpen(next);
    try {
      if (next) localStorage.removeItem(key);
      else localStorage.setItem(key, "yes");
    } catch { /* Без хранилища выбор действует до перезагрузки. */ }
  }
  useEffect(() => {
    let active = true;
    setData(undefined);
    async function load() {
      const [systems, config, music] = await Promise.allSettled([
        systemId ? systemsApi.list() : [], api.llmConfig(), Promise.all([audioApi.list(), audioApi.links(id)]),
      ]);
      if (!active) return;
      const result: Data = {};
      if (systems.status === "fulfilled") result.system = systems.value.find((s) => s.id === systemId && s.status === "ready");
      if (config.status === "fulfilled") result.cli = config.value.cli;
      if (music.status === "fulfilled") {
        const [tracks, links] = music.value;
        const excluded = new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId));
        result.tracks = tracks.filter((t) => t.kind === "music" && !excluded.has(t.id)).length;
      }
      setData(result);
    }
    void load();
    return () => { active = false; };
  }, [id, systemId]);

  if (!data) return <p className="muted">Проверяем готовность к игре…</p>;
  const { system, tracks } = data;
  const heroes = documents.filter((d) => d.type === "pc" && d.status !== "retired" && d.status !== "deceased");
  const empty = heroes.filter((d) => !systemId || !Object.keys(readSheet(d.fields, systemId)).length);
  const hero = empty[0] ?? heroes[0];
  const manage = "/campaigns/" + id + "/manage";
  const ready = !!speech.view?.fingerprint?.trim();
  const model = ready && speech.view && (speech.view.active === "cloud"
    ? speech.view.settings?.model || speechName(speech.view) : speechName(speech.view));
  function chooseSpeech() { setSetup(true); void speech.reload(); }
  const rows = [
    { ok: !!system?.ruleCount, text: system ? system.name + " · разделов правил " + system.ruleCount
      : systemId ? "Не удалось загрузить систему" : "Система не выбрана",
      action: <Link to={system ? "/systems?system=" + encodeURIComponent(system.id) : manage}>{system ? "Правила" : "Выбрать"}</Link> },
    { ...models(campaign, data.cli), action: <Link to={manage}>Настройки кампании</Link> },
    { ok: ready, text: model ? "Распознавание · " + model : speech.view ? "Настройте распознавание" : speech.error || "Проверяем распознавание…",
      action: <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={chooseSpeech}>Настроить речь</button> },
    { ok: !!tracks, text: tracks === undefined ? "Не удалось проверить музыку" : "Музыка · доступно треков " + tracks,
      action: <Link to="/music">Фонотека</Link> },
    { ok: !!hero && !empty.length, text: hero ? "Листы героев · заполнено " + (heroes.length - empty.length) + " из " + heroes.length : "Нет героев",
      action: hero ? <Link to={`/campaigns/${id}/documents/${hero.id}`}>Открыть · {hero.title}</Link>
        : <button type="button" className="btn-ghost" onClick={createHero}>Создать героя</button> },
  ];
  return <>
    {rows.every((r) => r.ok) ? <div className="game-ready speech-ready">
      <strong>Всё готово к игре</strong>
      <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={chooseSpeech}>Распознавание · {model}</button>
    </div> : <details className="panel game-ready" open={open} onToggle={(e) => fold(e.currentTarget.open)}>
      <summary><strong>Готовность к игре</strong> · {rows.filter((r) => r.ok).length} из {rows.length}</summary>
      <ul>{rows.map(({ text, action, ok }, i) => <li key={i}>
        <span aria-label={ok ? "Готово" : "Нужно проверить"} role="img">{ok ? "✓" : "!"}</span>
        <span>{text}</span>{action}
      </li>)}</ul>
    </details>}
    {setup && <SpeechDialog form={speech} close={() => setSetup(false)} />}
  </>;
}
