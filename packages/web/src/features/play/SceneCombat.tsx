import { useState } from "react";
import {
  addCombatant, getDocumentType, initialValue, readSheet, type ActiveSystem, type CombatCard, type CombatState, type Document,
} from "@master-ai/shared";
import { pmText } from "../../lib/prosemirror-text.js";

export function cardNames(cards: CombatCard[]) {
  const groups = new Map<string, CombatCard[]>();
  const labels = new Map<string, string>();
  for (const card of cards) {
    const key = card.title.trim().toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(card);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((card, i) => {
      const detail = "contentJson" in card ? pmText(card.contentJson).trim().replace(/\s+/g, " ").slice(0, 40) : "";
      const type = card.type === "pc" ? "герой" : card.type === "npc" ? "NPC" : getDocumentType(card.type)?.label;
      labels.set(card.id, [card.title, type, detail, "№" + (i + 1)].filter(Boolean).join(" · "));
    });
  }
  return (card: CombatCard) => labels.get(card.id) ?? card.title;
}

export function cardTracks(doc: Document, combat: CombatState, system?: ActiveSystem) {
  const fighter = combat.combatants.find((c) => c.documentId === doc.id);
  const sheet = system && readSheet(doc.fields, system.id);
  const tracks = fighter ? combat.trackDefinitions : system?.definition.tracks ?? [];
  const values = tracks.flatMap((track, i) => {
    const current = fighter?.tracks[track.id];
    if (i && current && current.value === initialValue(track, current.max)) return [];
    const value = fighter ? current?.value : sheet?.[track.id];
    const max = fighter ? current?.max : track.max ?? sheet?.[track.id + "_max"];
    if (typeof value !== "number") return [];
    return [track.name + " " + value + (typeof max === "number" ? "/" + max : "")];
  });
  return { source: fighter ? "Бой" : values.length ? "Лист" : "Карточка", values };
}

export function SceneCombat({ ids, documents, combat, system, add, cancel }: {
  ids: string[]; documents: Document[]; combat: CombatState; system?: ActiveSystem;
  add: (next: CombatState) => void; cancel: () => void;
}) {
  const [skipped, setSkipped] = useState<string[]>([]);
  const [sides, setSides] = useState<Record<string, string>>({});
  const cards = documents.filter((d) => d.type === "pc" || d.type === "npc");
  const nameOf = cardNames(cards);
  // Модель часто не называет героев в сцене, а в бой они вступают почти всегда.
  const hero = (d: Document) => d.type === "pc" && d.status !== "retired" && d.status !== "deceased";
  const present = cards.filter((d) => ids.includes(d.id) || hero(d));
  const rows = present.map((card) => {
    const existing = combat.combatants.find((c) => c.documentId === card.id);
    const side = existing?.side ?? sides[card.id] ?? (card.type === "pc" ? "Герои" : "Противники");
    const { source, values } = cardTracks(card, combat, system);
    return { card, existing, side, source, values, name: nameOf(card) };
  });
  const selected = rows.filter(({ card, existing }) => !existing && !skipped.includes(card.id));
  const mismatch = combat.systemId !== (system?.id ?? null);
  function confirm() {
    let next = combat;
    for (const { card, side } of selected) {
      next = addCombatant(next, crypto.randomUUID(), { name: card.title, side }, system, card);
    }
    add(next);
  }
  return <section className="live-stack live-roster" aria-label="Участники сцены">
    <strong>Кто вступает в бой?</strong>
    {!rows.length && <span>В кампании нет героев, а в сцене никто не отмечен. Добавьте участников в трекере.</span>}
    {rows.map(({ card, name, existing, side, source, values }) => <div key={card.id} className="live-row">
      <label><input type="checkbox" disabled={!!existing} checked={!!existing || !skipped.includes(card.id)}
        onChange={(e) => setSkipped(e.target.checked ? skipped.filter((id) => id !== card.id) : [...skipped, card.id])} />
        {name}</label>
      <input list="combat-sides" aria-label={"Сторона · " + name} value={side} disabled={!!existing || skipped.includes(card.id)}
        maxLength={80} onChange={(e) => setSides({ ...sides, [card.id]: e.target.value })} />
      <small className="muted">{existing ? "Уже в бою" : source} · {values.join(", ") || "Шкалы не заданы"}</small>
    </div>)}
    {mismatch && <span role="alert">Бой идёт по другой системе. Откройте трекер.</span>}
    <div className="live-row">
      {selected.length && !mismatch
        ? <button type="button" onClick={confirm} disabled={selected.some(({ side }) => !side.trim())}>Добавить выбранных</button>
        : <button type="button" onClick={() => add(combat)}>Открыть трекер</button>}
      <button type="button" className="btn-ghost" onClick={cancel}>Отмена</button>
    </div>
  </section>;
}
