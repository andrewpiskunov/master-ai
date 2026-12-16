import type { TableAction } from "../schemas/table-actions.js";
import { advanceTurn, changeCombatant, clampTrack, currentTurn, type CombatState } from "./combat.js";

// Связываем предложение только с одним реальным участником. Имена одинаковых
// противников уже пронумерованы в трекере. Листы и сами карточки не изменяем.
export function combatChanges(before: CombatState, actions: TableAction[]) {
  let after = before;
  const order = before.turnOrder.kind;
  const changes: string[] = [];
  const key = (s: string) => s.trim().toLowerCase().replaceAll("ё", "е");
  for (const action of actions) {
    if (!("target" in action)) continue;
    const matches = after.combatants.filter((c) => key(c.name) === key(action.target));
    if (matches.length !== 1) continue;
    const fighter = matches[0];
    const label = fighter.name + " · ";
    if (action.kind === "track") {
      const defs = after.trackDefinitions.filter((t) => key(t.name) === key(action.track) || t.id === action.track);
      if (defs.length !== 1) continue;
      const track = defs[0];
      const old = fighter.tracks[track.id];
      const value = action.value;
      if (!old || value === old.value || clampTrack(value, old.max) !== value) continue;
      changes.push(label + track.name + " " + old.value + " → " + value);
      after = changeCombatant(after, fighter.id, { tracks: { ...fighter.tracks, [track.id]: { ...old, value } } }, order);
    } else if (action.kind === "condition" && fighter.conditions !== action.text) {
      changes.push(label + (fighter.conditions || "Нет состояний") + " → " + (action.text || "Нет состояний"));
      after = changeCombatant(after, fighter.id, { conditions: action.text }, order);
    } else if (action.kind === "initiative" && order === "initiative" && fighter.init !== action.value) {
      changes.push(label + "Инициатива " + fighter.init + " → " + action.value);
      after = changeCombatant(after, fighter.id, { init: action.value }, order);
    }
  }
  if (after.combatants.length && actions.some((a) => a.kind === "next")) {
    after = advanceTurn(after, order);
    const next = currentTurn(after);
    changes.push("Раунд " + after.round + (order === "free" ? "" : " · ход " + (order === "sides" ? next?.side : next?.name)));
  }
  return { before, after, changes };
}
