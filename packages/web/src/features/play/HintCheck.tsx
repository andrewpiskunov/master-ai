import { useState } from "react";
import { readSheet, sheetSections, type ActiveSystem, type Document, type LiveHint, type SystemCheck } from "@master-ai/shared";
import { DiceRoller } from "./DiceRoller.js";

function sheetValue(system: ActiveSystem, card: Document, check: SystemCheck, detail: string) {
  const values = readSheet(card.fields, system.id);
  const fields = sheetSections(card.type, system.definition).flatMap((s) => s.fields)
    .filter((f) => f.type === "number" && !system.definition.tracks.some((t) => t.id === f.id || t.id + "_max" === f.id));
  const normalize = (text: string) => " " + text.toLowerCase().replace(/[^\p{L}\d_]+/gu, " ").trim() + " ";
  const match = (text: string) => {
    const phrase = normalize(text);
    return fields.filter(({ label, id }) => {
      const term = normalize(label);
      if (phrase.includes(term) || phrase.includes(normalize(id))) return true;
      // «Сила» и «проверка Силы», «Навык, %» и «значение навыка».
      const stem = term.trim().replace(/[аья]$/, "");
      return /^[а-яё]{3,}$/.test(stem) && ["ы", "и", "а", "я", "у", "ь"].some((end) => phrase.includes(" " + stem + end + " "));
    });
  };
  const named = match(detail);
  const candidates = named.length ? named : match(check.basis);
  if (candidates.length !== 1) return;
  const { id, label } = candidates[0];
  const value = values[id];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return;
  const ability = system.id === "dnd5e" && ["str", "dex", "con", "int", "wis", "cha"].includes(id);
  return { label, value, modifier: ability ? Math.floor((value - 10) / 2) : value };
}

function range(check: SystemCheck, id: string) {
  if (check.kind !== "bands") return "";
  return check.bands.filter((b) => b.outcome === id).map(({ min, max }) =>
    min === null ? "≤ " + max : max === null ? "≥ " + min : min + "–" + max).join(", ");
}

function suggested(check: SystemCheck, total: number | undefined, target: string) {
  if (total === undefined) return;
  if (check.kind === "bands") return check.bands.find(({ min, max }) =>
    (min === null || total >= min) && (max === null || total <= max))?.outcome;
  if (!target.trim() || !Number.isSafeInteger(Number(target))) return;
  const ok = check.kind === "under" ? total <= Number(target) : total >= Number(target);
  const names = ok ? ["success", "yes", "hit", "keep", "успех", "попадание", "есть успехи"]
    : ["failure", "fail", "no", "miss", "lose", "провал", "промах", "нет успехов"];
  return check.outcomes.find((o) => names.includes(o.id) || names.includes(o.name.toLowerCase()))?.id;
}

type Props = {
  hint: LiveHint; system?: ActiveSystem; actor?: Document;
  choose: (text: string) => void; disabled: boolean;
};

function CheckRoll({ hint, check, system, actor, choose, disabled }: Props & { check: SystemCheck; system: ActiveSystem }) {
  const field = actor && sheetValue(system, actor, check, hint.check);
  const modifier = field?.modifier ?? 0;
  const pool = check.kind === "pool";
  const under = check.kind === "under";
  const initial = pool ? (modifier > 0 && modifier <= 100 ? modifier : 1) + "d" + check.die
    : check.dice + (under || !modifier ? "" : modifier > 0 ? "+" + modifier : modifier);
  const dc = hint.check.match(/(?:^|[\s,(])(?:СЛ|КД|сложность)\s*[:=]?\s*(\d+)(?!\d)/iu)?.[1];
  const [target, setTarget] = useState(under ? String(field?.value ?? "") : pool ? "1" : dc ?? "");
  const [total, setTotal] = useState<number>();
  const outcome = suggested(check, total, target);

  return <>
    {check.basis && (check.basis.length > 70
      ? <details className="muted"><summary>От чего зависит бросок</summary>{check.basis}</details>
      : <small className="muted">{check.basis}</small>)}
    {field && <small>{actor?.title} · {field.label} {field.value}</small>}
    {pool && <small>Успех с {check.successAt} на каждом кубе. Укажите число кубов в формуле.</small>}
    {check.kind !== "bands" && <label className="live-number">
      {under ? "Не выше" : pool ? "Нужно успехов" : "Сложность"}
      <input type="number" step={1} value={target} onChange={(e) => setTarget(e.target.value)} />
    </label>}
    <DiceRoller initial={initial} onTotal={setTotal} successAt={pool ? check.successAt : undefined} />
    {check.outcomes.map((item) => {
      const result = hint.outcomes.find((o) => o.name.toLowerCase() === item.name.toLowerCase() || o.name === item.id);
      const text = result?.text || item.description;
      const band = range(check, item.id);
      return <button key={item.id} type="button" className="btn-ghost live-outcome" disabled={disabled}
        aria-current={outcome === item.id ? "true" : undefined} onClick={() => choose(text || hint.title + " — " + item.name)}>
        <span><b>{band && band + " · "}{item.name}</b>{text && " — " + text}</span>
      </button>;
    })}
  </>;
}

export function HintCheck(props: Props) {
  const { hint, system, choose, disabled } = props;
  const checks = system?.definition.checks ?? [];
  const [id, setId] = useState(hint.checkId ?? "");
  const check = checks.find((c) => c.id === id);
  return <>
    {checks.length > 0 && <label className="live-number">Проверка
      <select value={check?.id ?? ""} onChange={(e) => setId(e.target.value)}>
        <option value="">Выберите проверку</option>
        {checks.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>}
    {check && system
      ? <CheckRoll key={check.id} {...props} system={system} check={check} />
      : hint.outcomes.map((o, i) => <button key={i} type="button" className="btn-ghost live-outcome"
        disabled={disabled} onClick={() => choose(o.text)}><span><b>{o.name}</b> — {o.text}</span></button>)}
  </>;
}
