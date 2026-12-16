import { useMemo, useState } from "react";
import { Plus, X, Dices, ChevronRight, Swords, Sparkles } from "lucide-react";
import {
  addCombatant, advanceTurn, atLimit, changeCombatant, combatRules, currentTurn, initialValue, parseCombat, sheetSections,
  type ActiveSystem, type Combatant, type CombatCard, type CombatState, type Document,
} from "@master-ai/shared";
import { TrackControl } from "../documents/TrackControl.js";
import { cardChanges, saveCombatCards } from "./combat-cards.js";
import { rollDice, type DiceResult } from "./dice.js";
import "./combat.css";

const QUICK_DICE = ["d20", "d100", "d12", "d10", "d8", "d6", "d4"];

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

function WriteCards({ comparison, cards, campaignId, sessionId, system, onSaved, ending, onEnd, onBack }: {
  comparison: ReturnType<typeof compareCards>;
  cards: CombatCard[];
  campaignId?: string;
  sessionId?: string;
  system?: ActiveSystem;
  onSaved?: (saved: Document[]) => void;
  ending: boolean;
  onEnd: () => void;
  onBack: () => void;
}) {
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
  async function save() {
    if (!system || !campaignId || !onSaved) return;
    setBusy(true);
    const { saved, errors, refreshed } = await saveCombatCards(campaignId, system, roster, cards, sessionId);
    onSaved([...saved, ...refreshed]);
    setMessage(["Записано карточек: " + saved.length + ".", ...errors].join(" "));
    setBusy(false);
    if (ending && !errors.length && !comparison.missing.length) onEnd();
  }
  if (!ending && !rows.length && !message) return null;
  return <div className="combat-section combat-review">
    {ending && <strong>Завершить бой?</strong>}
    {ending && comparison.missing.length > 0 && <span role="alert">
      Не удалось найти карточки — {comparison.missing.join(", ")}. Проверьте их перед завершением.
    </span>}
    {rows.map(({ id, group, selected, changes, title }) => <div key={id}>
      <label className="checkbox">
        <input type="checkbox" checked={!skipped.includes(id)} disabled={busy} onChange={(e) =>
          setSkipped(e.target.checked ? skipped.filter((key) => key !== id) : [...skipped, id])} />
        {title}
      </label>
      {group.length > 1 && <label>
        Чьи шкалы записать
        <select className="combat-pick" value={selected?.id ?? ""} disabled={busy || skipped.includes(id)}
          onChange={(e) => setChoices({ ...choices, [id]: e.target.value })}>
          <option value="">Выберите участника</option>
          {group.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>}
      {changes.filter(({ c }) => !selected || c === selected).map(({ c, changes: values }) =>
        <div key={c.id}>{c.name} · {values.join(", ") || "без изменений"}</div>)}
    </div>)}
    {rows.length > 0 && <button type="button" className="btn-ghost"
      disabled={busy || !onSaved || !campaignId || !roster.length || included.some((row) => !row.selected)} onClick={save}>
      {busy ? "Запись…" : ending ? "Записать выбранное и завершить" : "Записать в карточки"}
    </button>}
    {message && <span role="status">{message}</span>}
    {ending && <>
      <span className="muted">Состояния не переносятся в листы и исчезнут после завершения.</span>
      <button type="button" className="btn-ghost" disabled={busy} onClick={onEnd}>Завершить без записи</button>
      <button type="button" className="btn-ghost" disabled={busy} onClick={onBack}>Вернуться</button>
    </>}
  </div>;
}

export function CombatTracker({
  combat, system, onChange, candidates = [], onAiFill, onBeginEnd, aiBusy = false, campaignId, sessionId, onSaved,
}: {
  combat: unknown;
  system?: ActiveSystem;
  onChange: (c: CombatState | null) => void;
  candidates?: CombatCard[];
  onAiFill?: () => void;
  onBeginEnd?: () => void;
  aiBusy?: boolean;
  campaignId?: string;
  sessionId?: string;
  onSaved?: (saved: Document[]) => void;
}) {
  const [reviewed, setReviewed] = useState<string>();
  const ending = reviewed !== undefined && reviewed === JSON.stringify(combat);
  const [name, setName] = useState("");
  const [init, setInit] = useState("");
  const [side, setSide] = useState("Противники");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [formula, setFormula] = useState("d20");
  const [roll, setRoll] = useState<DiceResult | null>(null);
  const state = useMemo(() => {
    const parsed = parseCombat(combat, system);
    return parsed.combatants.length ? parsed : parseCombat(null, system);
  }, [combat, system]);
  const list = state.combatants;
  const mismatch = state.systemId !== (system?.id ?? null);
  const tracks = mismatch ? state.trackDefinitions : combatRules(system).tracks;
  const { turnOrder } = state;
  const order = turnOrder.kind;
  const current = currentTurn(state);
  const sides = new Set(["Герои", "Противники", ...list.map((c) => c.side)]);
  const comparison = compareCards(list, candidates, mismatch ? undefined : system);

  function finish() {
    setReviewed(undefined);
    onChange(null);
  }

  function review() {
    onBeginEnd?.();
    if (mismatch || comparison.rows.length || comparison.missing.length || list.some((c) => c.conditions.trim())) {
      setReviewed(JSON.stringify(combat));
    } else finish();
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
        <div className="combat-empty">
          <Swords size={22} strokeWidth={1.8} />
          <p>Бой ещё не начался</p>
          <span>Добавьте участников вручную, из кампании или из чата.</span>
        </div>
      ) : (
        <div className="combat-head">
          <span className="combat-round">Раунд {state.round}</span>
          <button type="button" className="combat-next" title={turnOrder.description} onClick={() => onChange(advanceTurn(state, order))}>
            <ChevronRight size={15} /> {order === "free" ? "Новый раунд" : order === "sides" ? "Другая сторона" : "Ход"}
          </button>
          <button type="button" className="combat-end" onClick={review}>Завершить</button>
        </div>
      ))}
      {!ending && turnOrder.description && <details className="combat-hint">
        <summary>{order === "initiative" ? "По инициативе" : order === "free" ? "Свободный порядок" : "По сторонам"}</summary>
        {turnOrder.description}
      </details>}
      <datalist id="combat-sides">{[...sides].map((s) => <option key={s}>{s}</option>)}</datalist>
      {!ending && <ul className="combat-list">
        {list.map((c, i) => {
          const open = expanded.includes(c.id);
          const active = order === "sides" ? c.side === current?.side : order === "initiative" && c === current;
          const [first] = tracks;
          const down = first?.direction === "down" && !!c.tracks[first.id] && atLimit(first, c.tracks[first.id]);
          const showSide = order === "sides" && list[i - 1]?.side !== c.side;
          return <li key={c.id}>
            {showSide && <strong className="combat-side">{active ? "Ход · " : ""}{c.side}</strong>}
            <div className={`combat-row${active ? " active" : ""}${down ? " down" : ""}`} aria-current={active ? "step" : undefined}>
              {order === "initiative" && <input className="combat-init" value={c.init} inputMode="numeric"
                onChange={(e) => patch(c.id, { init: Math.trunc(Number(e.target.value)) || 0 })} aria-label={`Инициатива · ${c.name}`} />}
              <div className="combat-main">
                <div className="combat-identity">
                  <button className="combat-name" type="button" aria-expanded={open} onClick={() =>
                    setExpanded(open ? expanded.filter((id) => id !== c.id) : [...expanded, c.id])}>
                    <ChevronRight size={14} /><span>{c.name}</span>
                  </button>
                  {order === "free" && <label className="combat-acted">
                    <input type="checkbox" checked={c.acted} onChange={(e) => patch(c.id, { acted: e.target.checked })} />Сходил
                  </label>}
                  {!open && c.conditions && <span className="combat-status" title={c.conditions}>{c.conditions}</span>}
                </div>
                {open && order === "sides" && <input key={c.side} list="combat-sides" defaultValue={c.side}
                  aria-label={`Сторона · ${c.name}`} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  onBlur={(e) => {
                    const value = e.currentTarget.value.trim();
                    if (value && value !== c.side) patch(c.id, { side: value });
                    else e.currentTarget.value = c.side;
                  }} />}
                {state.trackDefinitions.map((track, index) => {
                  const value = c.tracks[track.id];
                  if (!value) return null;
                  const previous = !tracks.some((t) => t.id === track.id);
                  if (!open && index > 0 && !previous && value.value === initialValue(track, value.max)) return null;
                  return <TrackControl key={track.id} track={track} {...value} combat editableMax={track.max === null}
                    onChange={(v) => patch(c.id, { tracks: { ...c.tracks, [track.id]: { value: v.value ?? 0, max: v.max } } })} />;
                })}
                {open && <input className="combat-cond" placeholder="Состояния…" aria-label={`Состояния · ${c.name}`}
                  value={c.conditions} onChange={(e) => patch(c.id, { conditions: e.target.value })} />}
              </div>
              <button type="button" className="combat-x" onClick={() => patch(c.id, null)} aria-label={`Убрать · ${c.name}`}><X size={14} /></button>
            </div>
          </li>;
        })}
      </ul>}
      {list.length > 0 && <WriteCards comparison={comparison} cards={candidates} campaignId={campaignId} sessionId={sessionId} system={system} onSaved={onSaved}
        ending={ending} onEnd={finish} onBack={() => setReviewed(undefined)} />}

      {!ending && !mismatch && <div className="combat-section">
        <div className="combat-section-head">Участники</div>
        <form className="combat-add" onSubmit={add}>
          <input className="combat-add-name" placeholder="Имя участника" aria-label="Имя участника" value={name} onChange={(e) => setName(e.target.value)} />
          {order === "initiative" && <input className="combat-add-init" placeholder="Иниц." aria-label="Инициатива" inputMode="numeric" value={init} onChange={(e) => setInit(e.target.value)} />}
          {order === "sides" && <input className="combat-add-side" list="combat-sides" aria-label="Сторона" value={side} onChange={(e) => setSide(e.target.value)} />}
          <button type="submit" className="combat-add-btn" aria-label="Добавить"><Plus size={16} /></button>
        </form>

        <div className="combat-sources">
          {candidates.length > 0 && (
            <select className="combat-pick" value="" aria-label="Добавить из кампании"
              onChange={(e) => {
                const card = candidates.find((d) => d.id === e.target.value);
                if (card) onChange(addCombatant(state, crypto.randomUUID(), { name: card.title }, system, card));
              }}
              title="Добавить из существующих персонажей кампании"
            >
              <option value="">+ Из кампании…</option>
              {candidates.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          )}
          {onAiFill && (
            <button type="button" className="combat-ai" onClick={onAiFill} disabled={aiBusy} title="Собрать участников боя из чата и текста сессии">
              <Sparkles size={13} /> {aiBusy ? "Собираю…" : "Из чата"}
            </button>
          )}
        </div>
      </div>}

      <div className="combat-dice">
        <div className="combat-section-head">Кубы</div>
        <div className="combat-dice-quick">
          {QUICK_DICE.map((d) => (
            <button key={d} type="button" className={formula === d ? "active" : ""} onClick={() => { setFormula(d); setRoll(rollDice(d)); }}>{d}</button>
          ))}
        </div>
        <form className="combat-dice-form" onSubmit={(e) => { e.preventDefault(); setRoll(rollDice(formula)); }}>
          <input value={formula} onChange={(e) => setFormula(e.target.value)} placeholder="2d6+3" aria-label="Формула броска" />
          <button type="submit"><Dices size={15} /> Бросить</button>
        </form>
        {roll && (
          <div className="combat-roll">
            <strong>{roll.total}</strong>
            <span className="combat-roll-detail">{roll.formula}: [{roll.rolls.join(", ")}]{roll.modifier ? (roll.modifier > 0 ? ` +${roll.modifier}` : ` ${roll.modifier}`) : ""}</span>
          </div>
        )}
      </div>
    </div>
  );
}
