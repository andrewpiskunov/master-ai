import { useState } from "react";
import { ChevronDown, ChevronUp, Heart, Shield } from "lucide-react";
import { Row, Switch } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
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
  const dnd = system.id === "dnd5e";
  const [open, setOpen] = useState(() => !dnd && sheetEntries(doc, system).length > 0);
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
  const visible = fields.filter(({ id }) => !id.endsWith("_max") || !tracks.has(id.slice(0, -4)));
  const main = visible.filter(({ id }) => dnd ? id === "hp" || id === "ac" : tracks.has(id) || id === "ac");
  main.sort((a, b) => Number(b.id === "hp") - Number(a.id === "hp"));
  const abilities = dnd ? visible.filter(({ id }) => ["str", "dex", "con", "int", "wis", "cha"].includes(id)) : [];
  const rest = sections.map((section) => ({
    ...section, fields: section.fields.filter((field) => visible.includes(field) && !main.includes(field) && !abilities.includes(field)),
  })).filter((section) => section.fields.length);

  function fieldRow(field: typeof fields[number]) {
    const { id, label, type, options } = field;
    const value = values[id];
    const track = tracks.get(id);
    const text = value === undefined ? "" : String(value);
    const modifier = abilities.includes(field) && typeof value === "number" ? Math.floor((value - 10) / 2) : null;
    if (track) {
      const key = id + "_max";
      const max = values[key];
      const editableMax = track.max === null && (ids.has(key) || track.kind !== "number" || typeof max === "number");
      return <Row key={id}>
        {id === "hp" && <Heart size={16} />}
        <TrackControl track={track} value={typeof value === "number" ? value : null}
          max={track.max ?? (typeof max === "number" && max > 0 ? max : null)} editableMax={editableMax}
          onChange={(v) => update({ [id]: v.value, ...(editableMax ? { [key]: v.max } : {}) })} />
      </Row>;
    }
    return <Row key={id} className={"sheet-" + type}>
      {id === "ac" && <Shield size={16} />}
      <span>{label}</span>
      {type === "checkbox" ? <Switch label={label} checked={value === true} onChange={(checked) => update({ [id]: checked })} />
        : type === "longtext" ? <textarea aria-label={label} rows={2} value={text} onChange={(e) => update({ [id]: e.target.value })} />
        : type === "select" ? <Select ariaLabel={label} value={text} onChange={(v) => update({ [id]: v })}
          options={[{ value: "", label: "—" }, ...(options ?? []).map((item) => ({ value: item, label: item }))]} />
        : <input aria-label={label} type={type} value={text} placeholder="—" onChange={(e) => update({
          [id]: type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value,
        })} />}
      {modifier !== null && <b className="sheet-modifier">{modifier >= 0 ? "+" : ""}{modifier}</b>}
    </Row>;
  }

  return <section className="character-sheet ui-stack" aria-label="Лист персонажа">
    <div className="ui-col">
      <div className="ui-between">
        <h2>Лист персонажа</h2>
        <small>{definition.meta.name}</small>
      </div>
      {status && <small role="status">{status}</small>}
    </div>
    {!!main.length && <div className="ui-panel sheet-main">{main.map(fieldRow)}</div>}
    {!!abilities.length && <div className="ui-panel sheet-abilities">{abilities.map(fieldRow)}</div>}
    {!!rest.length && <button className="ui-button sheet-toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? "Свернуть лист" : "Все поля листа"}{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
    </button>}
    {open && rest.map((section, index) => <section key={index} className="ui-stack">
      <h3>{section.title}</h3>
      <div className="ui-panel">{section.fields.map(fieldRow)}</div>
    </section>)}
  </section>;
}
