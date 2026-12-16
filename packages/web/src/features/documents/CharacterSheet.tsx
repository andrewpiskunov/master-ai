import { useState } from "react";
import { readSheet, sheetEntries, sheetSections, type ActiveSystem, type Document, type Sheet } from "@master-ai/shared";
import { TrackControl } from "./TrackControl.js";

type Card = Pick<Document, "type" | "fields">;

export function SheetSummary({ doc, system }: { doc: Card; system?: ActiveSystem }) {
  if (!system) return null;
  const entries = sheetEntries(doc, system);
  if (!entries.length) return null;
  return <section className="sheet-summary">
    <strong>Лист · {system.definition.meta.name}</strong>
    <dl>{entries.map(({ label, text, long }, index) => <div key={index} className={long ? "sheet-wide" : ""}>
      <dt>{label}</dt><dd>{text}</dd>
    </div>)}</dl>
  </section>;
}

export function CharacterSheet({ doc, system, onChange, status }: {
  doc: Card;
  system: ActiveSystem;
  onChange: (sheet: Sheet) => void;
  status: string;
}) {
  const { definition } = system;
  const sections = sheetSections(doc.type, definition);
  const values = readSheet(doc.fields, system.id);
  const [open, setOpen] = useState(() => sheetEntries(doc, system).length > 0);
  if (!sections.length) return null;
  const fields = sections.flatMap((s) => s.fields);
  const ids = new Set(fields.map((f) => f.id));
  const tracks = new Map(definition.tracks.map((t) => [t.id, t]));
  function update(patch: Record<string, Sheet[string] | null>) {
    const next = { ...values };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === "") delete next[key];
      else next[key] = value;
    }
    onChange(next);
  }
  return <details className="character-sheet" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>Лист · {definition.meta.name}<span role="status" className="muted">{status}</span></summary>
    {open && sections.map((section, index) => <fieldset key={index}>
      <legend>{section.title}</legend>
      <div className="sheet-fields">
        {section.fields.map(({ id, type, label, options }) => {
          const value = values[id];
          const track = tracks.get(id);
          if (id.endsWith("_max") && tracks.has(id.slice(0, -4))) return null;
          if (track) {
            const key = id + "_max";
            const max = values[key];
            const editableMax = track.max === null && (ids.has(key) || track.kind !== "number" || typeof max === "number");
            return <TrackControl key={id} track={track} value={typeof value === "number" ? value : null}
              max={track.max ?? (typeof max === "number" && max > 0 ? max : null)} editableMax={editableMax}
              onChange={(v) => update({ [id]: v.value, ...(editableMax ? { [key]: v.max } : {}) })} />;
          }
          if (type === "checkbox") return <label key={id} className="sheet-check">
            <input type="checkbox" checked={value === true} onChange={(e) => update({ [id]: e.target.checked })} />{label}
          </label>;
          const text = value === undefined ? "" : String(value);
          return <label key={id} className={type === "longtext" ? "sheet-wide" : "sheet-" + type}>
            {label}
            {type === "longtext" ? <textarea rows={2} value={text} onChange={(e) => update({ [id]: e.target.value })} />
              : type === "select" ? <select value={text} onChange={(e) => update({ [id]: e.target.value })}>
                <option value="">—</option>
                {options?.map((option) => <option key={option}>{option}</option>)}
              </select>
              : <input type={type} value={text} onChange={(e) => update({
                [id]: type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value,
              })} />}
          </label>;
        })}
      </div>
    </fieldset>)}
  </details>;
}
