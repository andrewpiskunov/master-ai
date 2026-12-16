import { useState } from "react";
import { currentTurn, tableSystem, type ActiveSystem, type CombatState, type Document } from "@master-ai/shared";
import { Button } from "../../ui/Controls.js";
import { rollDice } from "../play/dice.js";
import type { Voice } from "./useVoice.js";

type Props = {
  system: ActiveSystem; combat: CombatState; documents: Document[]; version: string;
  voice: Voice; playerView: boolean;
};

export function TurnCheck({ system, combat, documents, version, voice, playerView }: Props) {
  const [value, setValue] = useState("");
  const [outcome, setOutcome] = useState<string>();
  const actor = currentTurn(combat);
  if (playerView || !voice.settings?.hints || !actor || combat.systemId !== system.id ||
    !documents.some((d) => d.id === actor.documentId && d.type === "pc" && d.status !== "deceased") ||
    combat.combatants.filter((c) => c.name.toLowerCase() === actor.name.toLowerCase()).length !== 1) return null;
  const check = tableSystem(system.id).turnCheck?.(actor);
  const rule = check && system.definition.checks.find((entry) => entry.id === check.id);
  if (!check || !rule) return null;
  const dice = "d" + check.sides;
  function preview(roll: number) {
    if (!check) return;
    const result = check.resolve(roll);
    if (!result.actions.length) return;
    voice.propose({ version, actions: result.actions });
    setOutcome(dice + " · " + roll + " · " + result.outcome);
  }
  if (outcome !== undefined) return outcome ? <small role="status">{outcome}</small> : null;
  return <section className="table-actions ui-panel" aria-label={rule.name}>
    <strong>{actor.name} · 0 хитов · {rule.name}</strong>
    <small>{rule.when}</small>
    <div className="live-row">
      <input type="number" aria-label={rule.name + " · результат " + dice} className="scene-initiative"
        min={1} max={check.sides} value={value} placeholder={dice} onChange={(e) => setValue(e.target.value)} />
      {value ? <Button disabled={!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > check.sides}
        onClick={() => preview(Number(value))}>Проверить бросок</Button>
        : <Button onClick={() => preview(rollDice(dice)!.total)}>Бросить {dice}</Button>}
      <Button variant="link" onClick={() => setOutcome("")}>Пропустить проверку</Button>
    </div>
  </section>;
}
