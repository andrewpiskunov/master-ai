import { useState } from "react";
import { Dices } from "lucide-react";
import { rollDice, type DiceResult } from "./dice.js";

const QUICK_DICE = ["d20", "d100", "d12", "d10", "d8", "d6", "d4"];

export function DiceRoller({ initial = "d20", successAt, onTotal }: {
  initial?: string; successAt?: number; onTotal?: (total?: number) => void;
}) {
  const [formula, setFormula] = useState(initial);
  const [roll, setRoll] = useState<DiceResult | null>(null);
  const [table, setTable] = useState<string>();
  const [error, setError] = useState("");
  const total = (result: DiceResult) => successAt === undefined ? result.total
    : result.rolls.filter((die) => die >= successAt).length + result.modifier;

  function reset() {
    setRoll(null);
    setError("");
    setTable(undefined);
    onTotal?.();
  }

  function cast(value: string) {
    reset();
    const result = rollDice(value);
    if (!result) { setError("Проверьте формулу, например 2d6+3."); return; }
    setRoll(result);
    onTotal?.(total(result));
  }

  return <div className="combat-dice">
    {!onTotal && <>
      <div className="combat-section-head">Кубы</div>
      <div className="combat-dice-quick">
        {QUICK_DICE.map((d) => (
          <button key={d} type="button" className={formula === d ? "active" : ""} onClick={() => { setFormula(d); cast(d); }}>{d}</button>
        ))}
      </div>
    </>}
    <form className="combat-dice-form" onSubmit={(e) => { e.preventDefault(); cast(formula); }}>
      <input value={formula} onChange={(e) => { reset(); setFormula(e.target.value); }} placeholder="2d6+3" aria-label="Формула броска" />
      <button type="submit"><Dices size={15} /> Бросить</button>
    </form>
    {error && <small role="alert">{error}</small>}
    {roll && <div className="combat-roll" role="status">
      <strong>{successAt !== undefined && "Успехов "}{total(roll)}</strong>
      <span className="combat-roll-detail">{roll.formula} · [{roll.rolls.join(", ")}]{roll.modifier ? (roll.modifier > 0 ? ` +${roll.modifier}` : ` ${roll.modifier}`) : ""}</span>
    </div>}
    {onTotal && (table === undefined
      ? <button type="button" className="btn-ghost" onClick={() => { reset(); setTable(""); }}>Бросили на столе</button>
      : <label className="live-number">{successAt === undefined ? "Итог со стола" : "Успехов на столе"}
        <input type="number" step={1} min={successAt === undefined ? undefined : 0} autoFocus value={table}
          onChange={(e) => {
            setTable(e.target.value);
            onTotal(e.target.validity.valid && Number.isSafeInteger(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined);
          }} />
      </label>)}
  </div>;
}
