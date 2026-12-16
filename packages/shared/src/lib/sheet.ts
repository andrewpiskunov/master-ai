import type { GameSystem, SheetSection } from "../schemas/game-system.js";
import type { Document } from "../schemas/document.js";

export type ActiveSystem = { id: string; definition: GameSystem };
export type Sheet = Record<string, string | number | boolean>;
type Fields = Document["fields"];

function record(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

export function readSheet(fields: Fields, systemId: string): Sheet {
  const values = record(record(fields.sheet)[systemId]);
  return Object.fromEntries(Object.entries(values).filter(([, value]) =>
    typeof value === "boolean" || Number.isFinite(value) || (typeof value === "string" && value !== ""))) as Sheet;
}

export function withSheet(fields: Fields, systemId: string, values: Sheet): Fields {
  const sheet = { ...record(fields.sheet) };
  if (Object.keys(values).length) sheet[systemId] = values;
  else delete sheet[systemId];
  const next = { ...fields };
  if (Object.keys(sheet).length) next.sheet = sheet;
  else delete next.sheet;
  return next;
}

export function sheetSections(type: string, definition: GameSystem): SheetSection[] {
  if (type !== "pc" && type !== "npc") return [];
  const sections = definition.sheets[type];
  if (!sections.length) return [];
  // У системы могут быть шкалы без явного места на листе. После боя их тоже нужно видеть.
  const ids = new Set(sections.flatMap((s) => s.fields.map((f) => f.id)));
  const extra = definition.tracks.filter((track) => !ids.has(track.id))
    .map(({ id, name }) => ({ id, label: name, type: "number" as const }));
  return extra.length ? [...sections, { title: "Шкалы", fields: extra }] : sections;
}

export function sheetEntries(doc: Pick<Document, "type" | "fields">, system: ActiveSystem) {
  const values = readSheet(doc.fields, system.id);
  const tracks = system.definition.tracks;
  return sheetSections(doc.type, system.definition).flatMap((s) => s.fields.flatMap((field) => {
    const value = values[field.id];
    if (value === undefined || (typeof value === "string" && !value.trim())) return [];
    if (tracks.some((t) => field.id === t.id + "_max" && typeof values[t.id] === "number")) return [];
    const track = tracks.find((t) => t.id === field.id);
    const max = track && (track.max ?? values[field.id + "_max"]);
    const text = typeof value === "boolean" ? (value ? "да" : "нет")
      : typeof max === "number" ? `${value} из ${max}` : String(value);
    return [{ label: field.label, text, long: field.type === "longtext" }];
  }));
}

export function sheetPrompt(doc: Pick<Document, "type" | "fields">, system?: ActiveSystem): string {
  if (!system || !doc.fields?.sheet) return "";
  const parts = sheetEntries(doc, system).sort((a, b) => Number(a.long) - Number(b.long))
    .map(({ label, text }) => `${label}: ${text.replace(/\s+/g, " ").trim()}`);
  if (!parts.length) return "";
  const result = "\n\nЛист персонажа: " + parts.join("; ");
  return result.length > 2000 ? result.slice(0, 1999) + "…" : result;
}

export type SheetPreview = {
  sourceId: string;
  targetId: string;
  revision: string;
  cards: { id: string; title: string; pairs: string[]; skipped: string[] }[];
};

function transferFields(type: string, system: ActiveSystem) {
  const fields = new Map(sheetSections(type, system.definition).flatMap((s) => s.fields.map((f) => [f.id, f] as const)));
  for (const track of system.definition.tracks) {
    const id = track.id + "_max";
    if (fields.has(track.id) && track.max === null && !fields.has(id)) {
      fields.set(id, { id, label: "Максимум · " + track.name, type: "number" });
    }
  }
  return fields;
}

export function sheetTransfer(doc: Pick<Document, "type" | "fields">, from: ActiveSystem, to: ActiveSystem) {
  const source = readSheet(doc.fields, from.id);
  const target = readSheet(doc.fields, to.id);
  const oldFields = transferFields(doc.type, from);
  const newFields = transferFields(doc.type, to);
  const pairs: string[] = [];
  const skipped: string[] = [];
  const values: Sheet = {};
  for (const [id, value] of Object.entries(source)) {
    const old = oldFields.get(id);
    const field = newFields.get(id);
    const track = from.definition.tracks.find((t) => t.id === id || t.id + "_max" === id);
    const next = to.definition.tracks.find((t) => t.id === id || t.id + "_max" === id);
    let reason = "";
    if (!old || !field) reason = "нет соответствующего поля";
    else if (target[id] !== undefined || (track && (target[track.id] !== undefined || target[track.id + "_max"] !== undefined))) {
      reason = "уже заполнено";
    } else if (old.type !== field.type || !!track !== !!next ||
        typeof value !== (field.type === "number" ? "number" : field.type === "checkbox" ? "boolean" : "string")) {
      reason = "разные типы";
    } else if (field.type === "select" && !field.options?.includes(String(value))) reason = "нет такого варианта";
    else if (track && next) {
      const current = source[track.id];
      const max = track.max ?? source[track.id + "_max"];
      if (track.kind !== next.kind || track.direction !== next.direction || track.id !== next.id) reason = "разные шкалы";
      else if (track.max !== next.max || (max !== undefined && (typeof max !== "number" || max < 1)) ||
          (typeof current === "number" && (current < 0 || (typeof max === "number" && current > max)))) reason = "несовместимые пределы";
    }
    const label = (old?.label ?? id) + " → " + (field?.label ?? "—");
    if (reason) skipped.push(label + " · " + reason);
    else {
      values[id] = value;
      pairs.push(label + " · " + (typeof value === "boolean" ? value ? "да" : "нет" : value));
    }
  }
  return { pairs, skipped, values: { ...target, ...values } };
}
