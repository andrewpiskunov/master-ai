import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Minus, X, ArrowRight, ChevronDown, Swords, Sparkles } from "lucide-react";
import {
  addCombatant, advanceTurn, atLimit, changeCombatant, combatRules, clampTrack, currentTurn, initialValue, parseCombat, sheetSections,
  type ActiveSystem, type Combatant, type CombatCard, type CombatState, type Document,
} from "@master-ai/shared";
import { Badge, Button, EmptyState, IconButton, Switch } from "../../ui/Controls.js";
import { Popover } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { TrackControl } from "../documents/TrackControl.js";
import { cardChanges, saveCombatCards } from "./combat-cards.js";
import { DiceRoller } from "./DiceRoller.js";
import { cardNames } from "./SceneCombat.js";
import "./combat.css";

function compareCards(list: Combatant[], cards: CombatCard[], system?: ActiveSystem) {
  const groups = new Map<string, { card: CombatCard; group: Combatant[] }>();
  const missing: string[] = [];
  if (!system?.definition.tracks.length) return { rows: [], missing };
  const byId = new Map(cards.map((card) => [card.id, card]));
  for (const c of list) {
    if (!c.documentId) continue;
    const card = byId.get(c.documentId);
    if (!card) {
      missing.push(c.name);
      continue;
    }
    if (!sheetSections(card.type, system.definition).length) continue;
    const group = groups.get(card.id) ?? { card, group: [] as Combatant[] };
    group.group.push(c);
    groups.set(card.id, group);
  }
  const rows = [...groups.values()].flatMap(({ card, group }) => {
    const changes = group.map((c) => ({ c, changes: cardChanges(card, c, system) }));
    return changes.some((row) => row.changes.length) ? [{ id: card.id, title: card.title, group, changes }] : [];
  });
  return { rows, missing };
}

function WriteCards({ comparison, cards, campaignId, sessionId, system, onSaved, ending, onReview, onEnd, onBack }: {
  comparison: ReturnType<typeof compareCards>;
  cards: CombatCard[];
  campaignId?: string;
  sessionId?: string;
  system?: ActiveSystem;
  onSaved?: (saved: Document[]) => void;
  ending: boolean;
  onReview: () => void;
  onEnd: () => void;
  onBack: () => void;
}) {
  const [open, setOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (ending || open) heading.current?.focus();
  }, [ending, open]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [skipped, setSkipped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const rows = comparison.rows.map((row) => ({
    ...row, selected: row.group.length === 1 ? row.group[0] : row.group.find((c) => c.id === choices[row.id]),
  }));
  const included = rows.filter(({ id }) => !skipped.includes(id));
  const roster = included.flatMap(({ selected, changes }) =>
    selected && changes.some((row) => row.c === selected && row.changes.length) ? [selected] : []);
  const needsChoice = included.some((row) => !row.selected);
  const hasChanges = roster.length > 0 || needsChoice;
  async function save() {
    if (!system || !campaignId || !onSaved) return;
    setBusy(true);
    const { saved, errors, refreshed } = await saveCombatCards(campaignId, system, roster, cards, sessionId);
    onSaved([...saved, ...refreshed]);
    setMessage(["Записано карточек: " + saved.length + ".", ...errors].join(" "));
    setBusy(false);
    if (ending && !errors.length && !comparison.missing.length) onEnd();
  }
  const actions = !ending && <div className="ui-line combat-links">
    <Button variant="link" disabled={busy} onClick={onReview}>Завершить</Button>
    {!open && rows.length > 0 && <Button variant="link" onClick={() => setOpen(true)}>Сверить с карточками</Button>}
  </div>;
  if (!ending && !open) return actions;
  return <>
    {actions}
    <div className="ui-stack combat-review">
      <h2 tabIndex={-1} ref={heading}>{ending ? "Завершить бой?" : "Запись в карточки"}</h2>
      {!!rows.length && <small>Проверьте значения и выберите карточки для обновления.</small>}
      {ending && comparison.missing.length > 0 && <span role="alert">
        Не удалось найти карточки — {comparison.missing.join(", ")}. Проверьте их перед завершением.
      </span>}
      {rows.map(({ id, group, selected, changes, title }) => <section key={id} className="ui-panel ui-stack">
        <div className="ui-between">
          <strong>{title}</strong>
          <Switch label={title} checked={!skipped.includes(id)} disabled={busy} onChange={(checked) =>
            setSkipped(checked ? skipped.filter((key) => key !== id) : [...skipped, id])} />
        </div>
        {group.length > 1 && <Select ariaLabel="Чьи шкалы записать" placeholder="Выберите участника"
          value={selected?.id ?? ""} disabled={busy || skipped.includes(id)}
          options={group.map((c) => ({ value: c.id, label: c.name }))}
          onChange={(value) => setChoices({ ...choices, [id]: value })} />}
        {changes.filter(({ c }) => !selected || c === selected).map(({ c, changes: values }) =>
          <div key={c.id} className="ui-col">
            {group.length > 1 && !selected && <strong>{c.name}</strong>}
            {values.length ? <table>
              <thead><tr><th>Шкала</th><th>В карточке</th><th>После боя</th></tr></thead>
              <tbody>{values.map(({ key, label, before, after }) => <tr key={key}>
                <th scope="row">{label}</th><td>{before ?? "Не задано"}</td><td>{after ?? "Не задано"}</td>
              </tr>)}</tbody>
            </table> : <small>Без изменений</small>}
          </div>)}
      </section>)}
      {message && <span role="status">{message}</span>}
      {ending && <small>Состояния не переносятся в листы и исчезнут после завершения.</small>}
      <footer className="combat-review-actions">
        {hasChanges && <Button variant={ending ? "primary" : "outline"}
          disabled={busy || !onSaved || !campaignId || needsChoice} onClick={save}>
          {busy ? "Запись…" : ending ? "Записать выбранное и завершить" : "Записать в карточки"}
        </Button>}
        {ending && <Button variant={hasChanges ? "outline" : "primary"} disabled={busy} onClick={onEnd}>
          {hasChanges ? "Завершить без записи" : "Завершить"}
        </Button>}
        <Button variant="link" disabled={busy} onClick={ending ? onBack : () => setOpen(false)}>{ending ? "Вернуться" : "Свернуть"}</Button>
      </footer>
    </div>
  </>;
}

export function CombatTracker({
  combat, system, onChange, candidates = [], onAiFill, onBeginEnd, reviewRequest, aiBusy = false, campaignId, sessionId, onSaved, openSheet,
}: {
  combat: unknown;
  system?: ActiveSystem;
  onChange: (c: CombatState | null) => void;
  candidates?: CombatCard[];
  onAiFill?: () => void;
  onBeginEnd?: () => void;
  reviewRequest?: string;
  openSheet?: (id: string) => void;
  aiBusy?: boolean;
  campaignId?: string;
  sessionId?: string;
  onSaved?: (saved: Document[]) => void;
}) {
  const [reviewed, setReviewed] = useState<string>();
  const handled = useRef<string>();
  useEffect(() => {
    if (!reviewRequest || reviewRequest === handled.current) return;
    handled.current = reviewRequest;
    setReviewed(JSON.stringify(combat));
  }, [reviewRequest, combat]);
  const ending = reviewed !== undefined && reviewed === JSON.stringify(combat);
  const [name, setName] = useState("");
  const [init, setInit] = useState("");
  const [side, setSide] = useState("Противники");
  const [expanded, setExpanded] = useState<string[]>([]);
  const state = useMemo(() => {
    const parsed = parseCombat(combat, system);
    return parsed.combatants.length ? parsed : parseCombat(null, system);
  }, [combat, system]);
  const list = state.combatants;
  const nameOf = useMemo(() => cardNames(candidates), [candidates]);
  const mismatch = state.systemId !== (system?.id ?? null);
  const tracks = mismatch ? state.trackDefinitions : combatRules(system).tracks;
  const { turnOrder } = state;
  const order = turnOrder.kind;
  const current = currentTurn(state);
  const next = advanceTurn(state, order);
  const upcoming = currentTurn(next);
  const orderName = order === "initiative" ? "По инициативе" : order === "free" ? "Свободный порядок" : "По сторонам";
  const sides = new Set(["Герои", "Противники", ...list.map((c) => c.side)]);
  const comparison = compareCards(list, candidates, mismatch ? undefined : system);

  function finish() {
    setReviewed(undefined);
    onChange(null);
  }

  function review() {
    onBeginEnd?.();
    setReviewed(JSON.stringify(combat));
  }

  function patch(id: string, changes: Partial<Combatant> | null) {
    onChange(changeCombatant(state, id, changes, order));
  }

  function add(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (!name.trim()) return;
    onChange(addCombatant(state, crypto.randomUUID(), { name, init: Number(init) || 0, side }, system));
    setName("");
    setInit("");
  }

  return (
    <div className="combat">
      {mismatch && <p role="alert">Бой собран по другой системе. Для записи в листы верните прежнюю систему кампании.</p>}
      {!ending && (list.length === 0 ? (
        <EmptyState icon={<Swords size={22} strokeWidth={1.8} />}>
          <strong>Бой ещё не начался</strong><br />Добавьте участников вручную, из кампании или из чата.
        </EmptyState>
      ) : (
        <div className="ui-between combat-head">
          <h2>Раунд {state.round}</h2>
          {turnOrder.description ? <Popover label={orderName} trigger={orderName}>{turnOrder.description}</Popover> : <small>{orderName}</small>}
        </div>
      ))}
      <datalist id="combat-sides">{[...sides].map((s) => <option key={s}>{s}</option>)}</datalist>
      {!ending && !!list.length && <ul className="combat-list ui-panel">
        {list.map((c, i) => {
          const open = expanded.includes(c.id);
          const card = candidates.find((d) => d.id === c.documentId);
          const displayName = card && card.title === c.name ? nameOf(card) : c.name;
          const active = order === "sides" ? c.side === current?.side : order === "initiative" && c === current;
          const [first] = tracks;
          const down = first?.direction === "down" && !!c.tracks[first.id] && atLimit(first, c.tracks[first.id]);
          const main = first && c.tracks[first.id];
          const compact = !open && main && first.kind === "number";
          const percent = main?.max ? main.value * 100 / main.max : 0;
          const color = first?.direction === "up" ? "var(--accent)" : percent <= 25 ? "var(--error)" : percent <= 50 ? "var(--warning)" : "var(--success)";
          function change(delta: number) {
            const value = clampTrack(main.value + delta, main.max);
            patch(c.id, { tracks: { ...c.tracks, [first.id]: { ...main, value } } });
          }
          const showSide = order === "sides" && list[i - 1]?.side !== c.side;
          return <li key={c.id}>
            {showSide && <strong className="combat-side">{active ? "Ход · " : ""}{c.side}</strong>}
            <div className={`combat-row${active ? " active" : ""}${down ? " down" : ""}`} aria-current={active ? "step" : undefined}>
              <div className="combat-main ui-stack">
                <div className="combat-identity ui-line">
                  <button className="combat-name ui-button" type="button" title={displayName} aria-expanded={open} onClick={() =>
                    setExpanded(open ? expanded.filter((id) => id !== c.id) : [...expanded, c.id])}>
                    <i className={"ui-dot actor-" + (card?.type ?? "master")} /><span>{displayName}</span>
                  </button>
                  {active && <Badge tone="blue">Ходит</Badge>}
                  {order === "free" && <span className="ui-line">
                    Сходил<Switch label="Сходил" checked={c.acted} onChange={(acted) => patch(c.id, { acted })} />
                  </span>}
                </div>
                {compact && <div className="combat-health ui-line">
                  <span>{main.value}{main.max !== null && " / " + main.max} {first.name === "Хиты" ? "хитов" : first.name}</span>
                  {main.max !== null && <span className="combat-hpbar"><i style={{ width: percent + "%", background: color }} /></span>}
                  {atLimit(first, main) && first.atLimit && <small>{first.atLimit}</small>}
                </div>}
                {open && <div className="ui-line combat-edit">
                  {order === "initiative" && <label>Инициатива<input className="combat-init" value={c.init} inputMode="numeric"
                    onChange={(e) => patch(c.id, { init: Math.trunc(Number(e.target.value)) || 0 })} aria-label={`Инициатива · ${displayName}`} /></label>}
                  {card && openSheet && <Button variant="link" aria-label={"Лист · " + displayName} onClick={() => openSheet(card.id)}>Лист</Button>}
                  <IconButton label={`Убрать · ${displayName}`} onClick={() => patch(c.id, null)}><X size={16} /></IconButton>
                </div>}
                {open && order === "sides" && <input key={c.side} list="combat-sides" defaultValue={c.side}
                  aria-label={`Сторона · ${displayName}`} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  onBlur={(e) => {
                    const value = e.currentTarget.value.trim();
                    if (value && value !== c.side) patch(c.id, { side: value });
                    else e.currentTarget.value = c.side;
                  }} />}
                {state.trackDefinitions.map((track, index) => {
                  const value = c.tracks[track.id];
                  if (!value || compact && track.id === first.id) return null;
                  const previous = !tracks.some((t) => t.id === track.id);
                  if (!open && index > 0 && !previous && value.value === initialValue(track, value.max)) return null;
                  return <TrackControl key={track.id} track={track} {...value} combat editableMax={track.max === null}
                    onChange={(v) => patch(c.id, { tracks: { ...c.tracks, [track.id]: { value: v.value ?? 0, max: v.max } } })} />;
                })}
              </div>
              <div className="ui-col combat-actions">
                {compact && <div className="ui-line">
                  <IconButton label={(first.direction === "down" ? "Урон" : "Уменьшить") + " · " + displayName}
                    className="combat-dmg" onClick={() => change(-1)}><Minus size={16} /></IconButton>
                  <IconButton label={(first.direction === "down" ? "Лечение" : "Увеличить") + " · " + displayName}
                    className="combat-heal" onClick={() => change(1)}><Plus size={16} /></IconButton>
                </div>}
                <Popover label={"Состояние · " + displayName} trigger={<><span className={c.conditions ? undefined : "muted"}>{c.conditions || "Состояние"}</span><ChevronDown size={14} /></>}>
                  {(close) => <form onSubmit={(e) => { e.preventDefault(); close(); }}>
                    <label>Состояния · {displayName}
                      <input placeholder="Состояния…" value={c.conditions} onChange={(e) => patch(c.id, { conditions: e.target.value })} />
                    </label>
                    <div className="ui-between">
                      <Button variant="link" disabled={!c.conditions} onClick={() => { patch(c.id, { conditions: "" }); close(); }}>Снять все</Button>
                      <Button type="submit">Готово</Button>
                    </div>
                  </form>}
                </Popover>
              </div>
            </div>
          </li>;
        })}
      </ul>}
      {!ending && !!list.length && <div className="ui-between combat-next">
        <small>{order !== "free" && upcoming && "Далее · " + (order === "sides" ? upcoming.side : upcoming.name)}</small>
        <Button variant="primary" title={turnOrder.description} onClick={() => onChange(next)}>
          <ArrowRight size={16} />{order === "free" ? "Новый раунд" : order === "sides" ? "Другая сторона" : "Следующий ход"}
        </Button>
      </div>}
      {list.length > 0 && <WriteCards comparison={comparison} cards={candidates}
        campaignId={campaignId} sessionId={sessionId} system={system} onSaved={onSaved}
        ending={ending} onReview={review} onEnd={finish} onBack={() => setReviewed(undefined)} />}

      {!ending && !mismatch && <div className="combat-section">
        <div className="combat-section-head">Участники</div>
        <form className="combat-add" onSubmit={add}>
          <input className="combat-add-name" placeholder="Имя участника" aria-label="Имя участника" value={name} onChange={(e) => setName(e.target.value)} />
          {order === "initiative" && <input className="combat-add-init" placeholder="Иниц." aria-label="Инициатива" inputMode="numeric" value={init} onChange={(e) => setInit(e.target.value)} />}
          {order === "sides" && <input className="combat-add-side" list="combat-sides" aria-label="Сторона" value={side} onChange={(e) => setSide(e.target.value)} />}
          <button type="submit" className="ui-button ui-icon ui-outline" aria-label="Добавить"><Plus size={16} /></button>
        </form>

        <div className="combat-sources">
          {candidates.length > 0 && (
            <Select value="" ariaLabel="Добавить из кампании" placeholder="+ Из кампании…"
              options={candidates.map((c) => ({ value: c.id, label: nameOf(c) }))}
              onChange={(value) => {
                const card = candidates.find((d) => d.id === value);
                if (card) onChange(addCombatant(state, crypto.randomUUID(), { name: card.title }, system, card));
              }} />
          )}
          {onAiFill && (
            <button type="button" className="combat-ai ui-button ui-link" onClick={onAiFill} disabled={aiBusy} title="Собрать участников боя из чата и текста сессии">
              <Sparkles size={13} /> {aiBusy ? "Собираю…" : "Из чата"}
            </button>
          )}
        </div>
      </div>}

      {!ending && <DiceRoller />}
    </div>
  );
}
