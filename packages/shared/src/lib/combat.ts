import { z } from "zod";
import { GameSystemFields, SystemTrackSchema, type GameSystem, type SystemTrack } from "../schemas/game-system.js";
import type { Document } from "../schemas/document.js";
import { readSheet, sheetSections, withSheet, type ActiveSystem, type Sheet } from "./sheet.js";

export type TrackValue = { value: number; max: number | null };
export type Combatant = {
  systemId: string | null;
  id: string;
  name: string;
  documentId: string | null;
  init: number;
  side: string;
  acted: boolean;
  conditions: string;
  tracks: Record<string, TrackValue>;
};
export type CombatState = {
  turnOrder: GameSystem["turnOrder"];
  systemId: string | null;
  round: number;
  // null — бой только собирают: ходит первый в списке, и новый участник с большей инициативой встаёт перед ним.
  turnId: string | null;
  combatants: Combatant[];
  // Сохраняем подписи и вид шкал, даже если исходной системы уже нет.
  trackDefinitions: SystemTrack[];
};
export type CombatCard = Pick<Document, "id" | "title" | "type"> & Partial<Pick<Document, "fields" | "campaignId" | "updatedAt">>;
type Order = GameSystem["turnOrder"]["kind"];

const hp: SystemTrack = { id: "hp", name: "Хиты", kind: "number", max: null, direction: "down", atLimit: "" };
const fallback = { tracks: [hp], turnOrder: { kind: "initiative" as const, description: "Ходы в порядке убывания инициативы." } };

export function combatRules(system?: ActiveSystem) {
  return system?.definition ?? fallback;
}

export function initialValue(track: SystemTrack, max: number | null) {
  return track.direction === "down" ? max ?? 0 : 0;
}

export function clampTrack(value: number, max: number | null): number {
  return Math.max(0, Math.min(max ?? Infinity, Number.isFinite(value) ? Math.trunc(value) : 0));
}

export function atLimit(track: SystemTrack, { value, max }: TrackValue) {
  return track.direction === "down" ? value === 0 : max !== null && value === max;
}

const number = z.number().finite().int().safe().optional().catch(undefined);
const text = z.string().trim().min(1).optional().catch(undefined);
const trackData = z.object({ value: number, max: number.nullable() });
const participant = z.object({
  name: z.string().trim().min(1),
  id: text, documentId: text, side: text, init: number, hp: number, maxHp: number,
  conditions: z.string().catch(""), acted: z.boolean().catch(false),
  tracks: z.record(z.unknown()).catch({}),
});
const savedCombat = z.object({
  systemId: text.nullable(), turnOrder: GameSystemFields.shape.turnOrder.optional().catch(undefined),
  round: number, turn: number, turnId: text, combatants: z.array(z.unknown()).catch([]),
  trackDefinitions: z.array(z.unknown()).catch([]),
});
type Participant = z.infer<typeof participant>;

function trackValue(track: SystemTrack, raw: unknown, sheet: Sheet = {}): TrackValue {
  const parsed = trackData.safeParse(typeof raw === "number" ? { value: raw } : raw);
  const data = parsed.success ? parsed.data : undefined;
  const personal = sheet[track.id + "_max"];
  const current = sheet[track.id];
  const limit = typeof personal === "number" ? personal : typeof current === "number" ? null : data?.max;
  const defaultMax = track.id === "hp" && current === undefined && data?.value === undefined && limit !== null ? 10 : null;
  const max = track.max ?? (limit && limit >= 1 ? Math.trunc(limit) : defaultMax);
  const value = typeof current === "number" ? current : data?.value ?? initialValue(track, max);
  return { max, value: clampTrack(value, max) };
}

function tracksOf(p: Participant, definitions: SystemTrack[], sheet?: Sheet) {
  const data = { ...p.tracks };
  if (data.hp === undefined && (p.hp !== undefined || p.maxHp !== undefined)) {
    data.hp = { value: p.hp, max: p.maxHp ?? p.hp };
  }
  return Object.fromEntries(definitions.map((t) => [t.id, trackValue(t, data[t.id], sheet)]));
}

function ordered(list: Combatant[], order: Order): Combatant[] {
  if (order === "initiative") return [...list].sort((a, b) => b.init - a.init);
  if (order === "sides") {
    const sides = [...new Set(list.map((c) => c.side))];
    return sides.flatMap((side) => list.filter((c) => c.side === side));
  }
  return list;
}

export function parseCombat(raw: unknown, system?: ActiveSystem): CombatState {
  const result = savedCombat.safeParse(raw);
  const data = result.success ? result.data : savedCombat.parse({});
  const systemId = data.systemId === undefined ? system?.id ?? null : data.systemId;
  const sameSystem = systemId === (system?.id ?? null);
  const savedTracks = data.trackDefinitions.flatMap((item) => {
    const parsed = SystemTrackSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  const known = new Map<string, SystemTrack>([["hp", hp]]);
  for (const track of savedTracks) known.set(track.id, track);
  // При смене системы даже одноимённая шкала может иметь другой предел.
  const rules = sameSystem ? combatRules(system) : {
    tracks: savedTracks,
    turnOrder: data.turnOrder ?? fallback.turnOrder,
  };
  const definitions = new Map(rules.tracks.map((t) => [t.id, t]));
  const used = new Set<string>();
  const list: Combatant[] = [];
  let turnId = data.turnId;
  data.combatants.forEach((item, index) => {
    const parsed = participant.safeParse(item);
    if (!parsed.success) return;
    const p = parsed.data;
    let id = p.id ?? `legacy-${index}`;
    while (used.has(id)) id += "-";
    used.add(id);
    // В старой записи индекс относится к исходному массиву, до фильтрации и сортировки.
    if (!turnId && data.turn === index && (index > 0 || (data.round ?? 1) > 1)) turnId = id;
    const keys = Object.keys(p.tracks).filter((key) => /^[a-z][a-z0-9_]{0,59}$/.test(key));
    if (p.hp !== undefined || p.maxHp !== undefined) keys.push("hp");
    const tracks = [...rules.tracks];
    for (const key of new Set(keys)) {
      if (tracks.some((t) => t.id === key)) continue;
      const previous = known.get(key) ?? { ...hp, id: key, name: key };
      definitions.set(key, previous);
      tracks.push(previous);
    }
    list.push({ systemId, id, name: p.name, documentId: p.documentId ?? null, init: p.init ?? 0,
      side: p.side ?? "Противники", acted: p.acted, conditions: p.conditions, tracks: tracksOf(p, tracks) });
  });
  const combatants = ordered(list, rules.turnOrder.kind);
  return {
    systemId, turnOrder: rules.turnOrder, round: Math.max(1, data.round ?? 1), combatants,
    turnId: turnId && used.has(turnId) ? turnId : null,
    trackDefinitions: [...definitions.values()],
  };
}

export function currentTurn(state: CombatState): Combatant | undefined {
  return state.combatants.find((c) => c.id === state.turnId) ?? state.combatants[0];
}

export function changeCombatant(state: CombatState, id: string, patch: Partial<Combatant> | null, order: Order): CombatState {
  const list = state.combatants;
  const index = list.findIndex((c) => c.id === id);
  const next = patch ? list.map((c) => c.id === id ? { ...c, ...patch } : c) : list.filter((c) => c.id !== id);
  let turnId = state.turnId;
  if (!patch && turnId === id) {
    const sameSide = order === "sides" && next.find((c) => c.side === list[index].side);
    turnId = (sameSide || next[index] || next[0])?.id ?? null;
  }
  return { ...state, turnId, combatants: ordered(next, order) };
}

export function advanceTurn(state: CombatState, order: Order): CombatState {
  const list = state.combatants;
  if (!list.length) return state;
  if (order === "free") return { ...state, round: state.round + 1, combatants: list.map((c) => ({ ...c, acted: false })) };
  const index = list.indexOf(currentTurn(state)!);
  let next = index + 1;
  if (order === "sides") while (next < list.length && list[next].side === list[index].side) next++;
  return { ...state, round: state.round + Number(next === list.length), turnId: list[next % list.length].id };
}

export function addCombatant(state: CombatState, id: string, input: { name: string; init?: number; side?: string; tracks?: Record<string, unknown>; hp?: number },
  system?: ActiveSystem, card?: CombatCard): CombatState {
  if (state.systemId !== (system?.id ?? null)) return state;
  const parsed = participant.safeParse(input);
  if (!parsed.success) return state;
  const p = parsed.data;
  const rules = combatRules(system);
  const sheet = card && system ? readSheet(card.fields ?? {}, system.id) : {};
  const name = card?.title.trim() || p.name;
  let list = state.combatants;
  let numbered = name;
  if (card && list.some((c) => c.documentId === card.id)) {
    list = list.map((c) => c.documentId === card.id && c.name === name ? { ...c, name: name + " 1" } : c);
    let n = 2;
    while (list.some((c) => c.name === name + " " + n)) n++;
    numbered += " " + n;
  }
  const added = {
    systemId: state.systemId, id, name: numbered, documentId: card?.id ?? null, init: p.init ?? 0,
    side: p.side ?? (card?.type === "pc" ? "Герои" : "Противники"), acted: false,
    conditions: "", tracks: tracksOf(p, rules.tracks, sheet),
  };
  return { ...state, combatants: ordered([...list, added], rules.turnOrder.kind) };
}

export function combatSheetFields(doc: Pick<Document, "id" | "fields" | "type">, c: Combatant, system: ActiveSystem) {
  if (c.systemId !== system.id || !sheetSections(doc.type, system.definition).length || doc.id !== c.documentId) return;
  const sheet = readSheet(doc.fields, system.id);
  for (const track of system.definition.tracks) {
    const data = c.tracks[track.id];
    if (!data) continue;
    sheet[track.id] = data.value;
    const key = track.id + "_max";
    if (data.max === null) delete sheet[key];
    else if (track.max === null || data.max !== track.max || key in sheet) sheet[key] = data.max;
  }
  return withSheet(doc.fields, system.id, sheet);
}

export function combatPrompt(raw: unknown, system?: ActiveSystem) {
  const state = parseCombat(raw, system);
  if (!state.combatants.length) return "";
  const order = state.turnOrder.kind;
  const current = currentTurn(state)!;
  const turn = order === "free" ? "свободный порядок" : "ход — " + (order === "sides" ? current.side : current.name);
  const rows = state.combatants.map((c) => {
    const values = state.trackDefinitions.flatMap((t) => {
      const v = c.tracks[t.id];
      return v ? [`${t.name} ${v.value}${v.max === null ? "" : "/" + v.max}`] : [];
    });
    const details = [c.side, order === "initiative" && "инициатива " + c.init,
      order === "free" && (c.acted ? "сходил" : "ещё не ходил"), ...values, c.conditions].filter(Boolean);
    return c.name + (details.length ? " — " + details.join(", ") : "");
  });
  return `Бой (только для мастера, важнее листов): раунд ${state.round}, ${turn}. ${rows.join("; ")}`.replace(/\s+/g, " ").slice(0, 4000);
}

export function combatRosterPrompt(system?: ActiveSystem) {
  const { tracks, turnOrder } = combatRules(system);
  const order = turnOrder.kind === "initiative" ? { init: 0 } : turnOrder.kind === "sides" ? { side: "Герои" } : {};
  const example = { name: "Имя", ...order, tracks: Object.fromEntries(tracks.map((t) => [t.id, { value: initialValue(t, t.max), max: t.max }])) };
  return "Ты — ассистент мастера НРИ. Назови только тех, кто участвует в бою. Сохрани точные имена персонажей. " +
    `Порядок ходов: ${turnOrder.kind}. ${turnOrder.description} Шкалы: ${JSON.stringify(tracks)}. ` +
    `Верни только JSON ${JSON.stringify({ combatants: [example] })}. Неизвестные значения пропускай. Если боя нет, верни {"combatants":[]}.`;
}

export const MAX_COMBAT_REPLY = 64_000;
export const MAX_CHAT_COMBATANTS = 50;
const suggestedParticipant = participant.extend({
  name: z.string().trim().min(1).max(120),
  side: z.string().trim().max(80).optional(),
});

export function parseCombatReply(text: string) {
  if (text.length > MAX_COMBAT_REPLY) return [];
  const raw = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  try {
    const data = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    return savedCombat.parse(data).combatants.slice(0, MAX_CHAT_COMBATANTS).flatMap((item) => {
      const parsed = suggestedParticipant.safeParse(item);
      if (!parsed.success) return [];
      const { name, init, side, tracks, hp } = parsed.data;
      return [{ name, init, side, tracks, hp }];
    });
  } catch {
    return [];
  }
}
