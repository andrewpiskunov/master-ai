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
