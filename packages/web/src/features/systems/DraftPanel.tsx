import { useEffect, useRef, useState } from "react";
import { combatRules, type Campaign, type GameSystem, type SystemDraft } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { systemsApi } from "../../api/systems.js";
import { Select } from "../../ui/Select.js";
import { Button, Disclosure, ErrorMessage, Switch, Row } from "../../ui/Controls.js";
import { removal } from "./DefinitionFields.js";

const titles = {
  core: "Выжимка", checks: "Проверки", tracks: "Шкалы", pc: "Лист героя", npc: "Лист остальных персонажей",
  turnOrder: "Порядок ходов", examples: "Примеры", lexicon: "Словарик",
};
type Part = keyof typeof titles;
const parts = Object.keys(titles) as Part[];

function empty(system: GameSystem, key: Part) {
  if (key === "turnOrder") return false;
  if (key === "pc" || key === "npc") return !system.sheets[key].length;
  return !system[key].length;
}

function replaceParts(system: GameSystem, draft: GameSystem, selected: Part[]): GameSystem {
  const result = { ...system, sheets: { ...system.sheets } };
  for (const key of selected) {
    if (key === "pc" || key === "npc") result.sheets[key] = draft.sheets[key];
    else Object.assign(result, { [key]: draft[key] });
  }
  return result;
}

export function DraftPanel({ id, value, change, onBusy }: {
  id: string; value: GameSystem; change: (value: GameSystem) => void; onBusy: (busy: boolean) => void;
}) {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>([]);
  const [campaignId, setCampaignId] = useState("");
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<SystemDraft>();
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<Part[]>([]);
  const [error, setError] = useState("");
  const controller = useRef<AbortController>();

  useEffect(() => {
    api.listCampaigns().then(setCampaigns).catch(() => setCampaigns(null));
    return () => controller.current?.abort();
  }, []);

  function apply() {
    if (!draft) return;
    if (selected.some((key) => (key === "tracks" || key === "pc" || key === "npc") && !empty(value, key))
      && !window.confirm("Заменить шкалы или поля? " + removal)) return;
    change(replaceParts(value, draft.definition, selected));
    setChoosing(false);
  }

  async function generate() {
    const abort = new AbortController();
    controller.current = abort;
    setStep(1);
    setError("");
    setDraft(undefined);
    onBusy(true);
    try {
      const result = await systemsApi.draft(id, campaignId || undefined, abort.signal, () => {
        if (!abort.signal.aborted) setStep(2);
      });
      if (abort.signal.aborted) return;
      setDraft(result);
      const blanks = parts.filter((key) => empty(value, key));
      const defaults = combatRules();
      const fresh = parts.every((key) => key === "turnOrder" || key === "tracks" || empty(value, key))
        && JSON.stringify(value.turnOrder) === JSON.stringify(defaults.turnOrder)
        && JSON.stringify(value.tracks) === JSON.stringify(defaults.tracks);
      if (fresh) change(replaceParts(value, result.definition, parts));
      else {
        setSelected(blanks);
        setChoosing(true);
      }
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error && !(e instanceof TypeError || e instanceof SyntaxError)
        ? e.message : "Не удалось получить описание. Проверьте соединение и повторите запрос.");
    } finally {
      if (controller.current === abort) {
        setStep(0);
        onBusy(false);
      }
    }
  }

  return <section className="ui-panel ui-stack system-draft">
    <h2>Черновик от ИИ</h2>
    <p className="muted">ИИ получит оглавление и тексты выбранных разделов готовых книг.</p>
    <div className="book-actions">
      <label>Модель ИИ<Select ariaLabel="Модель ИИ" value={campaignId} disabled={!!step || choosing} onChange={setCampaignId}
        options={[{ value: "", label: "По умолчанию" }, ...(campaigns ?? []).map((c) => ({ value: c.id, label: "Кампания «" + c.name + "»" }))]} /></label>
      {!campaigns && <p role="alert">Кампании не загрузились. Доступна модель по умолчанию.</p>}
      {step ? <>
        <span role="status">{step === 1 ? "Шаг 1 из 2. ИИ выбирает разделы…" : "Шаг 2 из 2. ИИ составляет описание…"}</span>
        <Button variant="link" onClick={() => controller.current?.abort()}>Отменить запрос</Button>
      </> : <Button disabled={choosing} onClick={generate}>Составить описание по книгам</Button>}
    </div>
    {error && <ErrorMessage>{error}</ErrorMessage>}
    {draft && <>
      {choosing ? <>
        <h3>Какие части заменить?</h3>
        <div className="definition-grid">
          {parts.map((key) => <Row key={key}>{titles[key]}
            <Switch label={titles[key]} checked={selected.includes(key)} onChange={(checked) => setSelected(checked
              ? [...selected, key] : selected.filter((item) => item !== key))} />
          </Row>)}
        </div>
        <div className="book-actions">
          <Button disabled={!selected.length} onClick={apply}>Подставить выбранное</Button>
          <Button variant="link" onClick={() => { setChoosing(false); setDraft(undefined); }}>Отклонить</Button>
        </div>
      </> : <p role="status">Черновик подставлен. Проверьте изменения и сохраните систему.</p>}
      {draft.warnings.length > 0 && <ul role="alert">{draft.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
      <Disclosure defaultOpen title={"Использованные разделы · " + draft.sources.length}>
        <ul>{draft.sources.map((s, i) => <li key={i}>{s.bookTitle} · {s.path.join(" → ")}{s.page !== null && `, стр. ${s.page}`}</li>)}</ul>
      </Disclosure>
    </>}
  </section>;
}
