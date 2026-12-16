import { useState, type ReactNode } from "react";
import { readSheet, sheetSections, type ActiveSystem, type Document, type LiveHint, type SystemCheck } from "@master-ai/shared";
import { Select } from "../../ui/Select.js";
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
  children: ReactNode;
  hint: LiveHint; system?: ActiveSystem; actor?: Document;
  choose: (text: string) => void; disabled: boolean;
};

function CheckRoll({ hint, check, system, actor, choose, disabled, children, selector }: Props & { selector: ReactNode; check: SystemCheck; system: ActiveSystem }) {
  const field = actor && sheetValue(system, actor, check, hint.check);
  const modifier = field?.modifier ?? 0;
  const pool = check.kind === "pool";
  const under = check.kind === "under";
  const initial = pool ? (modifier > 0 && modifier <= 100 ? modifier : 1) + "d" + check.die
    : check.dice + (under || !modifier ? "" : modifier > 0 ? "+" + modifier : modifier);
  const dc = hint.check.match(/(?:^|[\s,(])(?:СЛ|КД|сложность)\s*[:=]?\s*(\d+)(?!\d)/iu)?.[1];
  const [target, setTarget] = useState(under ? String(field?.value ?? "") : pool ? "1" : dc ?? "");
  const targetLabel = under ? "Не выше" : pool ? "Нужно успехов" : "Сложность";
  const [total, setTotal] = useState<number>();
  const outcome = suggested(check, total, target);

  return <>
    <div className="ui-col">
      <div className="ui-between">
        <h2>{(check.kind === "modifier" && dc
          ? hint.check.replace(/[,\s]+(?:СЛ|КД|сложность)\s*[:=]?\s*\d+\s*$/iu, "")
          : hint.check) || hint.title}</h2>
        {check.kind !== "bands" && <label className={target ? "live-number live-target" : "live-number"}>
          {check.kind === "modifier" && target ? "СЛ" : targetLabel}
          <input type="number" aria-label={targetLabel} step={1} value={target}
            onChange={(e) => setTarget(e.target.value)} />
        </label>}
      </div>
      {children}
    </div>
    <div className="live-row live-roll">
      <DiceRoller initial={initial} onTotal={setTotal} successAt={pool ? check.successAt : undefined}
        settings={<div className="ui-col">{selector}{check.basis && <small className="muted">{check.basis}</small>}</div>} />
      {field && <small>{actor?.title} · {field.label} {field.value}</small>}
    </div>
    {pool && <small>Успех с {check.successAt} на каждом кубе. Укажите число кубов в формуле.</small>}
    <div className="ui-col live-outcomes">
    {check.outcomes.map((item) => {
      const result = hint.outcomes.find((o) => o.name.toLowerCase() === item.name.toLowerCase() || o.name === item.id);
      const text = result?.text || item.description;
      const band = range(check, item.id);
      return <button key={item.id} type="button" className="btn-ghost live-outcome" disabled={disabled}
        data-result={item.id} aria-current={outcome === item.id ? "true" : undefined} onClick={() => choose(text || hint.title + " — " + item.name)}>
        <span>{band && band + " · "}{item.name}</span>{text}
      </button>;
    })}
    </div>
  </>;
}

export function HintCheck(props: Props) {
  const { hint, system, choose, disabled } = props;
  const checks = system?.definition.checks ?? [];
  const [id, setId] = useState(hint.checkId ?? "");
  const check = checks.find((c) => c.id === id);
  const selector = checks.length > 0 && <Select ariaLabel="Проверка" tag value={check?.id ?? ""} onChange={setId}
      options={[{ value: "", label: "Выберите проверку" }, ...checks.map((c) => ({ value: c.id, label: c.name }))]} />;
  if (check && system) return <CheckRoll key={check.id} {...props} selector={selector} system={system} check={check} />;
  return <>
    <div className="ui-col">
      <h2>{hint.check || hint.title}</h2>
      {props.children}
    </div>
    {selector}
    {!!hint.outcomes.length && <div className="ui-col live-outcomes">{hint.outcomes.map((o, i) => <button key={i} type="button" className="btn-ghost live-outcome"
        disabled={disabled} onClick={() => choose(o.text)}><span>{o.name}</span>{o.text}</button>)}</div>}
  </>;
}
