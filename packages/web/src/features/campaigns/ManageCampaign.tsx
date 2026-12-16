import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Trash2, Check, Loader, Download, Upload } from "lucide-react";
import { llmOrigin, type SheetPreview } from "@master-ai/shared";
import type { CliProviderInfo, LlmProviderKind, LlmSettings, LlmUsageStats, Realism } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { fmtDuration, fmtTokens, plural } from "../../lib/format.js";
import { useToast } from "../../ui/toast.js";
import { Modal } from "../../ui/Modal.js";
import { ModelSelect, type ModelOption } from "../../ui/ModelSelect.js";
import { useGoBack } from "../../hooks/useGoBack.js";
import { useCampaign } from "./shared.js";
import { SheetTransferDialog } from "./SheetTransferDialog.js";
import { SystemSelect } from "../systems/SystemSelect.js";

// Русские подписи фич в статистике расхода токенов.
const FEATURE_LABELS: Record<string, string> = {
  workshop: "Мастерская",
  game: "Игровой чат",
  music: "Музыка",
  live: "Живой анализ",
  systems: "Описание систем",
  assistant: "Ассистент документов",
  world: "Сводка мира",
  consistency: "Проверка противоречий",
  "session-summary": "Итоги сессий",
  welcome: "Приветствие",
  tools: "Инструменты (бой, импорт)",
  quick: "Быстрые задачи (продолжение текста, названия)",
};

// Готовые варианты моделей CLI. Короткие имена Claude Code всегда ведут на свежую версию.
export const CLI_MODELS: Record<string, ModelOption[]> = {
  "Claude Code": [
    { id: "haiku", note: "самая быстрая" }, { id: "sonnet", note: "баланс скорости и качества" },
    { id: "opus", note: "сильнее, но медленнее" }, { id: "fable" },
  ],
  Codex: [
    { id: "gpt-6-luna", note: "быстрая и недорогая" }, { id: "gpt-6.2-sol", note: "быстрая, на каждый день" },
    { id: "gpt-6.1-terra", note: "экономная" }, { id: "gpt-6.3-astra", note: "самая сильная, медленнее" },
  ],
};
export const DEFAULT_API_MODEL = "gpt-4o-mini";

// «same» — быстрые задачи выполняет та же модель, что и остальные.
type FastProvider = "same" | LlmProviderKind;

// Настройки нейросети из полей формы. Пустой ключ не отправляем: сервер оставит сохранённый.
function buildLlmSettings(form: { key: string; model: string; cliModel: string; baseUrl: string; fastProvider: FastProvider; fastModel: string; fastMode: boolean }): LlmSettings {
  const key = form.key.trim(), model = form.model.trim(), baseUrl = form.baseUrl.trim();
  return {
    ...(model ? { model } : {}),
    ...(form.cliModel ? { cliModel: form.cliModel } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(form.fastProvider !== "same" ? { fast: {
      provider: form.fastProvider,
      ...(form.fastModel ? { model: form.fastModel } : {}),
      ...(form.fastMode ? { fastMode: true } : {}),
    } } : {}),
    ...(key ? { apiKey: key } : {}),
  };
}

const REALISM: { key: Realism; label: string; hint: string }[] = [
  { key: "stylized", label: "Стилизованно", hint: "Героический, яркий тон — смелые образы, без приземлённости." },
  { key: "balanced", label: "Сбалансированно", hint: "Живо и образно, но с правдоподобной логикой и последствиями." },
  { key: "realistic", label: "Реалистично", hint: "Приземлённо и достоверно: логика, последствия, минимум пафоса." },
];

export function ManageCampaign() {
  const { campaignId, campaign, reloadCampaign } = useCampaign();
  const navigate = useNavigate();
  const goBack = useGoBack(`/campaigns/${campaignId}`);
  const { showToast } = useToast();

  const [name, setName] = useState("");
  const [system, setSystem] = useState("");
  const [systemId, setSystemId] = useState("");
  const [preview, setPreview] = useState<SheetPreview>();
  const [savingSystem, setSavingSystem] = useState(false);
  const [description, setDescription] = useState("");
  const [realism, setRealism] = useState<Realism>("balanced");
  // Нейросеть кампании: настроенный на сервере CLI или OpenAI-совместимый API.
  const [llmProvider, setLlmProvider] = useState<LlmProviderKind>("cli");
  const [cliProvider, setCliProvider] = useState<CliProviderInfo | null>(null);
  const [llmKey, setLlmKey] = useState("");
  const [cliModel, setCliModel] = useState("");
  const [keyReset, setKeyReset] = useState(false);
  const [llmModel, setLlmModel] = useState("");
  const [llmBaseUrl, setLlmBaseUrl] = useState("");
  const [fastProvider, setFastProvider] = useState<FastProvider>("same");
  const [fastModel, setFastModel] = useState("");
  const [fastMode, setFastMode] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [apiModels, setApiModels] = useState<ModelOption[]>([]);
  const [modelsError, setModelsError] = useState("");
  const [keyRevision, setKeyRevision] = useState(0);
  const [usage, setUsage] = useState<LlmUsageStats | null>(null);
  const [importing, setImporting] = useState(false);
  const [transcriptCampaign, setTranscriptCampaign] = useState<string | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);

  // Импорт кампании из JSON-файла экспорта: создаёт новую кампанию и открывает её.
  async function importFromFile(file: File) {
    setImporting(true);
    try {
      const data: unknown = JSON.parse(await file.text());
      const created = await api.importCampaignJson(data);
      showToast(`Кампания «${created.name}» импортирована`);
      if (created.missingAudio) showToast(`Записей, которых нет в фонотеке: ${created.missingAudio}. Добавьте их и закрепите вручную.`);
      navigate(`/campaigns/${created.id}`);
    } catch (e) {
      showToast(e instanceof SyntaxError ? "Файл не является корректным JSON" : e instanceof Error ? e.message : "Не удалось импортировать кампанию");
      setImporting(false);
    }
  }
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  // Инициализируем поля один раз на кампанию, чтобы reloadCampaign не затирал ввод.
  const initedRef = useRef<string | null>(null);
  const savedRef = useRef<{ name: string; system: string; description: string }>({ name: "", system: "", description: "" });
  const savedLlmRef = useRef<string>("");

  useEffect(() => {
    let active = true;
    api.llmConfig().then((config) => { if (active) setCliProvider(config.cli); }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!campaignId) return;
    api.llmUsage(campaignId).then(setUsage).catch(() => {});
  }, [campaignId]);

  useEffect(() => {
    if (!campaign || initedRef.current === campaign.id) return;
    initedRef.current = campaign.id;
    setName(campaign.name);
    setSystem(campaign.system ?? "");
    setSystemId(campaign.systemId ?? "");
    setPreview(undefined);
    setDescription(campaign.description ?? "");
    setRealism(campaign.realism);
    setLlmProvider(campaign.llmProvider ?? "cli");
    const { model = "", cliModel = "", baseUrl = "", fast } = campaign.llmSettings;
    setLlmKey("");
    setLlmModel(model);
    setCliModel(cliModel);
    setKeyReset(false);
    setLlmBaseUrl(baseUrl);
    setFastProvider(fast?.provider ?? "same");
    setFastModel(fast?.model ?? "");
    setFastMode(!!fast?.fastMode);
    savedRef.current = { name: campaign.name, system: campaign.system ?? "", description: campaign.description ?? "" };
    savedLlmRef.current = JSON.stringify(buildLlmSettings({ key: "", model, cliModel, baseUrl, fastProvider: fast?.provider ?? "same", fastModel: fast?.model ?? "", fastMode: !!fast?.fastMode }));
  }, [campaign]);

  const saveLlmSettings = useCallback(async (next: LlmSettings) => {
    if (!campaignId) return;
    const previous = savedLlmRef.current;
    const { apiKey, ...settings } = next;
    // Отмечаем сразу, чтобы автосохранение не отправило то же самое второй раз.
    savedLlmRef.current = JSON.stringify({ ...settings, ...(apiKey ? { apiKey } : {}) });
    setSaveState("saving");
    try {
      await api.updateCampaign(campaignId, { llmSettings: next });
      setSaveState("saved");
      if (apiKey !== undefined) setKeyRevision((n) => n + 1);
      reloadCampaign();
    } catch {
      savedLlmRef.current = previous;
      setSaveState("idle");
      showToast("Не удалось сохранить");
    }
  }, [campaignId, reloadCampaign, showToast]);

  // Список моделей API берём у самого сервиса, когда ключ и адрес уже сохранены.
  const usesApi = llmProvider === "openai" || fastProvider === "openai";
  const savedBaseUrl = campaign?.llmSettings.baseUrl;
  const keySaved = !!campaign?.llmSettings.hasApiKey && !!llmOrigin(llmBaseUrl) && llmOrigin(savedBaseUrl) === llmOrigin(llmBaseUrl);
  useEffect(() => {
    setApiModels([]);
    setModelsError("");
    if (!campaignId || !usesApi || !keySaved) return;
    let active = true;
    api.llmModels(campaignId).then(({ models }) => { if (active) setApiModels(models.map((id) => ({ id }))); })
      .catch((e) => { if (active) setModelsError(e instanceof Error ? e.message : "Не удалось получить список моделей."); });
    return () => { active = false; };
  }, [campaignId, usesApi, keySaved, savedBaseUrl, keyRevision]);

  // Автосохранение полей нейросети (ключ, модели, base URL) — с задержкой, как остальные поля.
  useEffect(() => {
    if (!campaignId || initedRef.current !== campaignId) return;
    const next = buildLlmSettings({ key: llmKey, model: llmModel, cliModel, baseUrl: llmBaseUrl, fastProvider, fastModel, fastMode });
    if (JSON.stringify(next) === savedLlmRef.current) return;
    const timer = setTimeout(() => { void saveLlmSettings(next); }, 700);
    return () => clearTimeout(timer);
  }, [llmKey, llmModel, cliModel, llmBaseUrl, fastProvider, fastModel, fastMode, campaignId, saveLlmSettings]);

  // Переключатели сохраняем сразу; модель и режим Fast у другого провайдера свои, поэтому сбрасываем.
  function pickFastProvider(p: FastProvider) {
    if (p === fastProvider) return;
    setFastProvider(p);
    setFastModel("");
    setFastMode(false);
    void saveLlmSettings(buildLlmSettings({ key: llmKey, model: llmModel, cliModel, baseUrl: llmBaseUrl, fastProvider: p, fastModel: "", fastMode: false }));
  }

  function toggleFastMode(on: boolean) {
    setFastMode(on);
    void saveLlmSettings(buildLlmSettings({ key: llmKey, model: llmModel, cliModel, baseUrl: llmBaseUrl, fastProvider, fastModel, fastMode: on }));
  }

  function removeLlmKey() {
    setLlmKey("");
    void saveLlmSettings({ ...buildLlmSettings({ key: "", model: llmModel, cliModel, baseUrl: llmBaseUrl, fastProvider, fastModel, fastMode }), apiKey: "" });
  }

  // Выбор нейросети применяем сразу (как тумблер).
  async function pickLlmProvider(p: LlmProviderKind) {
    setLlmProvider(p);
    if (!campaignId) return;
    try {
      await api.updateCampaign(campaignId, { llmProvider: p });
      reloadCampaign();
    } catch {
      showToast("Не удалось сохранить");
    }
  }

  async function pickSystem(id: string, selected?: string[]) {
    if (!campaignId) return;
    setSavingSystem(true);
    setSaveState("saving");
    try {
      let plan = preview;
      if (!plan && systemId && id && systemId !== id) {
        plan = await api.sheetPreview(campaignId, systemId, id);
      }
      if (plan?.cards.length && !selected) {
        setPreview(plan);
        setSaveState("idle");
        return;
      }
      const updated = await api.updateCampaign(campaignId, {
        systemId: id || null, system: system.trim() || null,
        ...(plan && { sheetTransfer: { sourceId: plan.sourceId, revision: plan.revision, selected: selected ?? [] } }),
      });
      setPreview(undefined);
      setSystemId(updated.systemId ?? "");
      savedRef.current.system = updated.system ?? "";
      setSystem(savedRef.current.system);
      setSaveState("saved");
      reloadCampaign();
    } catch (error) {
      setPreview(undefined);
      setSaveState("idle");
      showToast(error instanceof Error && "status" in error && error.status === 409
        ? error.message : "Не удалось выбрать систему. Обновите страницу и попробуйте снова.");
    } finally {
      setSavingSystem(false);
    }
  }

  // Автосохранение названия, системы и брифа (как в документе) — без кнопки.
  useEffect(() => {
    if (!campaignId || initedRef.current !== campaignId || savingSystem) return;
    const trimmedName = name.trim();
    if (!trimmedName) return; // пустое название не сохраняем
    if (trimmedName === savedRef.current.name && system.trim() === savedRef.current.system && description.trim() === savedRef.current.description) return;
    setSaveState("saving");
    const timer = setTimeout(() => {
      api.updateCampaign(campaignId, { name: trimmedName, system: system.trim() || null, description: description.trim() || null })
        .then(() => {
          savedRef.current = { name: trimmedName, system: system.trim(), description: description.trim() };
          setSaveState("saved");
          reloadCampaign();
        })
        .catch(() => { setSaveState("idle"); showToast("Не удалось сохранить"); });
    }, 700);
    return () => clearTimeout(timer);
  }, [name, system, description, campaignId, reloadCampaign, showToast, savingSystem]);

  // Реализм применяем сразу (как тумблер настройки).
  async function pickRealism(r: Realism) {
    setRealism(r);
    if (!campaignId) return;
    try {
      await api.updateCampaign(campaignId, { realism: r });
      reloadCampaign();
    } catch {
      showToast("Не удалось сохранить");
    }
  }

  async function confirmDelete() {
    if (!campaignId || !deleteConfirmed) return;
    try {
      await api.deleteCampaign(campaignId);
      navigate("/");
    } catch {
      showToast("Не удалось удалить кампанию");
    }
  }

  const cliLabel = cliProvider ? `${cliProvider.name} (CLI)` : "Локальный CLI";
  const modelsNote = (modelsError || !keySaved) && <p className="muted manage-hint">
    {modelsError || "Укажите API-ключ, и в списке появятся доступные вам модели."}
  </p>;
  // Подключение к API одно на кампанию: им пользуются и основная, и быстрая модель.
  const apiConnection = (
    <>
      <label htmlFor="mc-llm-key">API-ключ</label>
      <input
        id="mc-llm-key"
        type="password"
        placeholder={keySaved ? "Ключ сохранён. Введите новый, чтобы заменить" : "sk-…"}
        autoComplete="off"
        value={llmKey}
        onChange={(e) => setLlmKey(e.target.value)}
      />
      {keySaved && <button type="button" className="btn-ghost manage-key-remove" onClick={removeLlmKey}><Trash2 size={14} /> Удалить ключ</button>}
      <label htmlFor="mc-llm-base">Base URL (необязательно)</label>
      <input
        id="mc-llm-base"
        placeholder="https://api.openai.com/v1 — или совместимый API (OpenRouter, локальная модель)"
        value={llmBaseUrl}
        onChange={(e) => {
          const value = e.target.value;
          if (!llmOrigin(value) || llmOrigin(llmBaseUrl) !== llmOrigin(value)) {
            if (keySaved || llmKey.trim()) setKeyReset(true);
            setLlmKey("");
          }
          setLlmBaseUrl(value);
        }}
      />
      {keyReset && !keySaved && !llmKey.trim() && <p role="status">Адрес сервиса изменился. Введите новый API-ключ.</p>}
      <p className="muted manage-hint">
        Ключ хранится локально в базе этого приложения и никуда, кроме выбранного API, не отправляется.
        {!keySaved && !llmKey.trim() && ` Пока ключ не заполнен, используется ${cliProvider?.name ?? "локальный CLI"}.`}
      </p>
    </>
  );

  return (
    <div className="view manage">
      <header className="view-head">
        <button type="button" className="doc-back" onClick={goBack} title="Назад"><ArrowLeft size={16} /></button>
        <div>
          <h1 className="page-title">Управление кампанией</h1>
          <p className="view-sub">Настройки кампании, тон и удаление.</p>
        </div>
      </header>

      <section className="panel manage-section">
        <div className="manage-section-head">
          <h2>Основное</h2>
          {saveState !== "idle" && (
            <span className={`save-status save-${saveState}`}>
              {saveState === "saving"
                ? <><Loader size={13} className="spin" /> Сохранение…</>
                : <><Check size={13} strokeWidth={2.4} /> Сохранено</>}
            </span>
          )}
        </div>
        <label htmlFor="mc-name">Название</label>
        <input id="mc-name" value={name} onChange={(e) => setName(e.target.value)} />
        <SystemSelect value={systemId} onChange={pickSystem} disabled={savingSystem || !!preview || !campaign} />
        {preview && <SheetTransferDialog preview={preview} busy={savingSystem} onCancel={() => setPreview(undefined)}
          onChoose={(ids) => void pickSystem(preview.targetId, ids)} />}
        <label htmlFor="mc-system">Подпись системы в каталоге</label>
        <input
          id="mc-system"
          disabled={savingSystem}
          placeholder="Напр.: D&D 5e, Pathfinder 2e, Vampire: the Masquerade…"
          value={system}
          onChange={(e) => setSystem(e.target.value)}
        />
        <label htmlFor="mc-desc">Описание (бриф для ИИ)</label>
        <p className="muted manage-hint">
          Постоянный бриф, которому следуют ИИ-помощники во всей кампании — тон, жанр, темы, мир, домашние правила.
          Каждое предложение и правка пишутся под него, поэтому чем точнее, тем лучше результат.
        </p>
        <textarea
          id="mc-desc"
          className="manage-desc"
          rows={5}
          maxLength={5000}
          placeholder="Напр.: мрачный low-magic фронтир, игроки — наёмники в долгах. Тон жёсткий и морально-серый. Домашнее правило: смерть необратима."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </section>

      <section className="panel manage-section">
        <h2>Тон материалов</h2>
        <p className="muted manage-hint">Насколько «реалистичным» должен быть тон того, что предлагает и пишет ИИ.</p>
        <div className="realism-seg" role="group" aria-label="Реализм">
          {REALISM.map((r) => (
            <button key={r.key} type="button" className={`realism-opt${realism === r.key ? " active" : ""}`} onClick={() => pickRealism(r.key)}>
              {r.label}
            </button>
          ))}
        </div>
        <p className="muted manage-hint">{REALISM.find((r) => r.key === realism)?.hint}</p>
      </section>

      <section className="panel manage-section">
        <h2>Нейросеть</h2>
        <p className="muted manage-hint">Какая модель отвечает во всех ИИ-функциях кампании — мастерская, помощник документов, проверки, режим игры.</p>
        <div className="realism-seg" role="group" aria-label="Нейросеть">
          <button type="button" className={`realism-opt${llmProvider === "cli" ? " active" : ""}`} onClick={() => pickLlmProvider("cli")}>
            {cliLabel}
          </button>
          <button type="button" className={`realism-opt${llmProvider === "openai" ? " active" : ""}`} onClick={() => pickLlmProvider("openai")}>
            OpenAI API
          </button>
        </div>
        {llmProvider === "cli" ? (
          <>
            {cliProvider?.supportsModel && <ModelSelect id="mc-cli-model" label="Основная модель"
              emptyLabel="Из настроек CLI" value={cliModel} models={CLI_MODELS[cliProvider.name] ?? []}
              onChange={(model) => setCliModel(model.replace(/^-+|\s/g, ""))} />}
            <p className="muted manage-hint">
              {cliProvider
                ? `Локальный ${cliProvider.name}: запускается командой «${cliProvider.command}» на этой машине. Авторизация настраивается в CLI.`
                : "Локальный CLI, настроенный на сервере."}
            </p>
          </>
        ) : (
          <>
            <ModelSelect id="mc-llm-model" label="Модель" emptyLabel={`По умолчанию (${DEFAULT_API_MODEL})`}
              value={llmModel} models={apiModels} onChange={setLlmModel} />
            {modelsNote}
            {apiConnection}
          </>
        )}

        <h3 className="manage-subhead">Модель для быстрых задач</h3>
        <p className="muted manage-hint">Продолжение текста в редакторе и подбор названий. Можно взять модель быстрее и дешевле основной.</p>
        <div className="realism-seg" role="group" aria-label="Модель для быстрых задач">
          {([["same", "Как у кампании"], ["cli", cliLabel], ["openai", "OpenAI API"]] as const).map(([key, label]) => (
            <button key={key} type="button" aria-pressed={fastProvider === key} className={`realism-opt${fastProvider === key ? " active" : ""}`} onClick={() => pickFastProvider(key)}>
              {label}
            </button>
          ))}
        </div>
        {fastProvider === "cli" && cliProvider && !cliProvider.supportsModel ? (
          <p className="muted manage-hint">Приложение не умеет выбирать модель для команды «{cliProvider.command}», поэтому используется её обычная модель.</p>
        ) : fastProvider !== "same" && (
          <>
            <ModelSelect id="mc-llm-fast-model" label="Быстрая модель" value={fastModel}
              emptyLabel={fastProvider === "cli" ? "Обычная модель CLI с короткими рассуждениями" : `Как основная (${llmModel.trim() || DEFAULT_API_MODEL})`}
              models={fastProvider === "cli" ? CLI_MODELS[cliProvider?.name ?? ""] ?? [] : apiModels}
              onChange={(model) => setFastModel(model.replace(/^-+|\s/g, ""))} />
            {fastProvider === "openai" && llmProvider !== "openai" && modelsNote}
          </>
        )}
        {fastProvider === "cli" && cliProvider?.supportsFastMode && (
          <>
            <label className="checkbox manage-fast-mode">
              <input type="checkbox" checked={fastMode} onChange={(e) => toggleFastMode(e.target.checked)} />
              Режим Fast в {cliProvider.name}
            </label>
            <p className="muted manage-hint">Ответы приходят быстрее, но лимиты могут расходоваться быстрее.</p>
          </>
        )}
        {fastProvider === "openai" && llmProvider !== "openai" && apiConnection}
      </section>

      {usage && usage.total.requests > 0 && (
        <section className="panel manage-section">
          <h2>Расход нейросети</h2>
          <p className="muted manage-hint">
            Токены и время ответа по запросам этой кампании.
            {usage.total.estimated && " Значения с «≈» — оценка по длине текста: провайдер не отдаёт точный расход."}
          </p>
          <div className="usage-total">
            <span className="usage-total-num">{usage.total.estimated ? "≈ " : ""}{fmtTokens(usage.total.promptTokens + usage.total.completionTokens)}</span>
            <span className="usage-total-sub">
              токенов за {fmtTokens(usage.total.requests)} {plural(usage.total.requests, ["запрос", "запроса", "запросов"])} ·
              среднее время ответа {fmtDuration(usage.total.avgDurationMs)}
            </span>
          </div>
          <table className="usage-table">
            <thead>
              <tr><th>Фича</th><th>Запросы</th><th>Промпт</th><th>Ответ</th><th>Ср. время</th></tr>
            </thead>
            <tbody>
              {usage.byFeature.map((f) => (
                <tr key={f.feature}>
                  <td>{FEATURE_LABELS[f.feature] ?? f.feature}</td>
                  <td>{fmtTokens(f.requests)}</td>
                  <td>{f.estimated ? "≈ " : ""}{fmtTokens(f.promptTokens)}</td>
                  <td>{f.estimated ? "≈ " : ""}{fmtTokens(f.completionTokens)}</td>
                  <td>{fmtDuration(f.avgDurationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {usage.byModel.length > 0 && (
            <table className="usage-table">
              <thead>
                <tr><th>Модель</th><th>Способ</th><th>Запросы</th><th>Токены</th><th>Ср. время</th></tr>
              </thead>
              <tbody>
                {usage.byModel.map((m) => (
                  <tr key={`${m.provider}:${m.model}`}>
                    <td>{m.model}</td>
                    <td>{m.provider === "cli" ? "CLI" : m.provider === "openai" ? "API" : m.provider}</td>
                    <td>{fmtTokens(m.requests)}</td>
                    <td>{fmtTokens(m.promptTokens + m.completionTokens)}</td>
                    <td>{fmtDuration(m.avgDurationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <section className="panel manage-section">
        <h2>Экспорт и импорт</h2>
        <p className="muted manage-hint">Собрать всю кампанию в один документ — для печати, сохранения в PDF или выгрузки в Markdown.</p>
        <div className="manage-export-row">
          <Link to={`/campaigns/${campaignId}/export`} className="btn manage-export"><Download size={16} strokeWidth={1.8} /> Экспорт кампании</Link>
          <a href="/api/backup" download className="btn-ghost manage-backup" title="Полная копия базы (все кампании) — для восстановления">
            <Download size={15} strokeWidth={1.8} /> Скачать резервную копию
          </a>
        </div>
        <p className="muted manage-hint">
          В резервной копии лежит всё приложение: кампании, ключи API, расшифровки игр и текст загруженных книг.
          Храните её у себя и никому не передавайте.
        </p>
        <p className="muted manage-hint">
          В JSON входят документы, беседы, игровые чаты, предложения ИИ, связи и статистика расхода.
          Импорт создаёт новую кампанию. Ключи API в файл не выгружаются.
        </p>
        <label className="checkbox">
          <input type="checkbox" checked={transcriptCampaign === campaignId}
            onChange={(e) => setTranscriptCampaign(e.target.checked ? campaignId : null)} />
          Добавить в JSON расшифровку и события голосового режима
        </label>
        <p className="muted manage-hint">Если включить, получатели файла смогут прочитать реплики участников всех сессий.</p>
        <div className="manage-export-row">
          <a href={`/api/campaigns/${campaignId}/export-json${transcriptCampaign === campaignId ? "?transcript=1" : ""}`} download className="btn-ghost manage-backup" title="Скачать кампанию одним JSON-файлом">
            <Download size={15} strokeWidth={1.8} /> Экспорт в JSON
          </a>
          <button type="button" className="btn-ghost manage-backup" onClick={() => importFileRef.current?.click()} disabled={importing}>
            <Upload size={15} strokeWidth={1.8} /> {importing ? "Импортируем…" : "Импорт из JSON"}
          </button>
          <input
            ref={importFileRef}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            aria-label="Файл экспорта кампании"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFromFile(f); e.target.value = ""; }}
          />
        </div>
      </section>

      <section className="panel manage-danger">
        <h2>Опасная зона</h2>
        <p className="muted">Удаление кампании уберёт её из списка вместе со всем контентом — документами, связями и беседой.</p>
        <button type="button" className="btn-danger manage-delete" onClick={() => { setDeleting(true); setDeleteConfirmed(false); }}>
          <Trash2 size={16} strokeWidth={1.8} /> Удалить кампанию
        </button>
      </section>

      {deleting && (
        <Modal title="Удалить кампанию" onClose={() => setDeleting(false)}>
          <p className="muted">
            Кампания «{campaign?.name ?? ""}» и весь её контент будут удалены безвозвратно.
          </p>
          <label className="checkbox">
            <input type="checkbox" checked={deleteConfirmed} onChange={(e) => setDeleteConfirmed(e.target.checked)} />
            Я понимаю, что это нельзя отменить
          </label>
          <div className="modal-actions">
            <button type="button" className="btn-danger" disabled={!deleteConfirmed} onClick={confirmDelete}>Удалить навсегда</button>
            <button type="button" className="btn-ghost" onClick={() => setDeleting(false)}>Отмена</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
