import {
  addCombatant, combatSheetFields, parseCombatReply,
  type ActiveSystem, type Combatant, type CombatCard, type CombatState, type Document,
} from "@master-ai/shared";
import { api } from "../../api/client.js";

export function addFromChat(state: CombatState, reply: string, cards: CombatCard[], system?: ActiveSystem) {
  const found = parseCombatReply(reply);
  const existing = new Set(state.combatants.map((c) => c.name.toLowerCase()));
  let next = state;
  for (const item of found) {
    const name = item.name.toLowerCase();
    if (existing.has(name)) continue;
    const matches = cards.filter((d) => d.title.trim().toLowerCase() === name);
    // По одному имени нельзя безопасно выбрать одну из двух разных карточек.
    const card = matches.length === 1 ? matches[0] : undefined;
    if (card && state.combatants.some((c) => c.documentId === card.id)) continue;
    next = addCombatant(next, crypto.randomUUID(), item, system, card);
  }
  return { next, found: found.length, added: next.combatants.length - state.combatants.length };
}

export async function saveCombatCards(campaignId: string, system: ActiveSystem, participants: Combatant[]) {
  const saved: Document[] = [];
  const errors: string[] = [];
  for (const c of participants) {
    if (!c.documentId) continue;
    try {
      const current = await api.getDocument(c.documentId);
      const fields = combatSheetFields(current, c, system);
      if (!fields || current.campaignId !== campaignId) {
        errors.push(`${c.name} — проверьте карточку и систему кампании.`);
        continue;
      }
      saved.push(await api.updateDocument(current.id, { fields, expectedUpdatedAt: current.updatedAt }));
    } catch (error) {
      errors.push(error && typeof error === "object" && "status" in error && error.status === 409
        ? `${c.name} — карточка изменилась. Сверьте значения и повторите запись.`
        : `${c.name} — не удалось записать. Проверьте доступность карточки.`);
    }
  }
  return { saved, errors };
}
