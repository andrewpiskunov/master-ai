import {
  addCombatant, combatSheetFields, initialValue, MAX_CHAT_COMBATANTS, parseCombatReply, readSheet,
  type ActiveSystem, type Combatant, type CombatCard, type CombatState, type Document,
} from "@master-ai/shared";
import { waitForFields } from "../documents/field-saves.js";
import { api } from "../../api/client.js";

export function addFromChat(state: CombatState, reply: string, cards: CombatCard[], system?: ActiveSystem) {
  const found = parseCombatReply(reply);
  const existing = new Set(state.combatants.map((c) => c.name.toLowerCase()));
  let next = state;
  for (const item of found) {
    if (next.combatants.length >= MAX_CHAT_COMBATANTS) break;
    const name = item.name.toLowerCase();
    if (existing.has(name)) continue;
    existing.add(name);
    const matches = cards.filter((d) => d.title.trim().toLowerCase() === name);
    // По одному имени нельзя безопасно выбрать одну из двух разных карточек.
    const card = matches.length === 1 ? matches[0] : undefined;
    if (card && state.combatants.some((c) => c.documentId === card.id)) continue;
    next = addCombatant(next, crypto.randomUUID(), item, system, card);
  }
  return { next, found: found.length, added: next.combatants.length - state.combatants.length };
}

export function cardChanges(card: CombatCard, c: Combatant, system: ActiveSystem) {
  const fields = combatSheetFields({ ...card, fields: card.fields ?? {} }, c, system);
  if (!fields) return [];
  const before = readSheet(card.fields ?? {}, system.id);
  const after = readSheet(fields, system.id);
  return system.definition.tracks.flatMap((track) => {
    const { id, name } = track;
    return [id, id + "_max"].flatMap((key) => {
      if (before[key] === after[key]) return [];
      // Бой заполняет пустые счётчики нулями. Сброс уже записанного значения до нуля важен.
      if (key === id && before[key] == null && after[key] === 0 && initialValue(track, c.tracks[id].max) === 0) return [];
      return [{ key, label: id === key ? name : "Максимум · " + name, before: before[key], after: after[key] }];
    });
  });
}

export async function saveCombatCards(campaignId: string, system: ActiveSystem, participants: Combatant[], cards: CombatCard[], sessionId?: string) {
  const saved: Document[] = [];
  const refreshed: Document[] = [];
  const errors: string[] = [];
  if (sessionId) {
    try { await waitForFields(sessionId); }
    catch { return { saved, refreshed, errors: ["Сначала сохраните бой и проверьте шкалы."] }; }
  }
  for (const c of participants) {
    const current = cards.find((card) => card.id === c.documentId);
    if (!current?.fields || current.campaignId !== campaignId || current.updatedAt === undefined || c.systemId !== system.id) {
      errors.push(c.name + " — проверьте карточку и систему кампании.");
      continue;
    }
    const fields = combatSheetFields({ ...current, fields: current.fields }, c, system);
    if (!fields) {
      errors.push(c.name + " — у карточки нет листа.");
      continue;
    }
    try {
      saved.push(await api.updateDocument(current.id, {
        ...(sessionId && { combatSource: { sessionId, combatantId: c.id } }),
        fields: { sheet: { [system.id]: readSheet(fields, system.id) } }, expectedUpdatedAt: current.updatedAt, expectedSystemId: system.id,
      }));
    } catch (error) {
      if (error && typeof error === "object" && "status" in error && error.status === 409) {
        const latest = await api.getDocument(current.id).catch(() => undefined);
        if (latest?.campaignId === campaignId) refreshed.push(latest);
        const reason = error instanceof Error ? error.message : "карточка изменилась. Сверьте значения и повторите запись.";
        errors.push(c.name + " — " + reason);
      } else {
        errors.push(c.name + " — не удалось записать. Проверьте доступность карточки.");
      }
    }
  }
  return { saved, refreshed, errors };
}
