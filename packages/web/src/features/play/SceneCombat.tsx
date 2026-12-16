import { useState } from "react";
import {
  addCombatant, getDocumentType, initialValue, readSheet, tableSystem, type ActiveSystem, type CombatCard, type CombatState, type Document,
} from "@master-ai/shared";
import { Button, Switch } from "../../ui/Controls.js";
import { pmText } from "../../lib/prosemirror-text.js";
import { encounterCards, spokenInitiative, type InitiativeReply } from "./spoken-combat.js";
import { rollDice } from "./dice.js";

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

export function cardTracks(doc: CombatCard, combat: CombatState, system?: ActiveSystem) {
  const fighter = combat.combatants.find((c) => c.documentId === doc.id);
  const sheet = system && readSheet(doc.fields ?? {}, system.id);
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

export function SceneCombat({ ids, documents, combat, system, add, cancel, busy, hidden, names = [], description = "", replies = [], localEncounter }: {
  ids: string[]; documents: Document[]; combat: CombatState; system?: ActiveSystem;
  description?: string; replies?: InitiativeReply[]; busy?: boolean; hidden?: boolean; names?: string[]; localEncounter?: boolean;
  add: (next: CombatState) => void; cancel: () => void;
}) {
  const [skipped, setSkipped] = useState<string[]>([]);
  const [sides, setSides] = useState<Record<string, string>>({});
  const [scores, setScores] = useState<Record<string, string>>({});
  const [answered, setAnswered] = useState<string>();
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [additional, setAdditional] = useState<string[]>([]);
  if (hidden) return null;
  const initiative = combat.turnOrder.kind === "initiative" && tableSystem(system?.id).initiative;
  const cards = documents.filter((d) => d.type === "pc" || d.type === "npc");
  const { counts, extra } = encounterCards(cards, description, names);
  const candidates = localEncounter && counts.size ? [] : ids;
  const nameOf = cardNames(cards);
  // Модель часто не называет героев в сцене, а в бой они вступают почти всегда.
  const hero = (d: Document) => d.type === "pc" && d.status !== "retired" && d.status !== "deceased";
  const present = [...cards.filter((d) => d.status !== "retired" && d.status !== "deceased" &&
    (candidates.includes(d.id) || hero(d) || counts.has(d.id) || additional.includes(d.id))), ...extra];
  const others = cards.filter((c) => c.type === "npc" && !present.includes(c) && c.status !== "deceased" && c.status !== "retired");
  const { scores: spoken, unassigned } = spokenInitiative(present, replies);
  const rows = present.map((card) => {
    const temporary = extra.includes(card);
    const existing = combat.combatants.find((c) => c.documentId === card.id || (temporary && !c.documentId && c.name.replace(/ \d+$/, "") === card.title));
    const side = existing?.side ?? sides[card.id] ?? (card.type === "pc" ? "Герои" : "Противники");
    const { source, values } = cardTracks(card, combat, system);
    const bonus = initiative && initiative(card);
    const score = existing?.init ?? scores[card.id] ?? spoken.get(card.id) ?? "";
    const count = amounts[card.id] ?? counts.get(card.id) ?? 1;
    return { card, temporary, existing, side, source, values, name: nameOf(card), bonus, score, count };
  });
  const selected = rows.filter(({ card, existing }) => !existing && !skipped.includes(card.id));
  const waiting = selected.filter((r) => r.score === "");
  const mismatch = combat.systemId !== (system?.id ?? null);
  function confirm() {
    let next = combat;
    for (const { card, side, score, count, temporary } of selected) {
      for (let i = 1; i <= count; i++) {
        const name = temporary && count > 1 ? card.title + " " + i : card.title;
        next = addCombatant(next, crypto.randomUUID(), { name, side, init: initiative ? Number(score) : undefined }, system, temporary ? undefined : card);
      }
    }
    add(next);
  }
  const npcRolls = selected.filter((r) => r.card.type === "npc" && r.bonus && r.score === "");
  const invalid = selected.some(({ side, count, score }) => !side.trim() || !Number.isInteger(count) || count < 1 || count > 20 ||
    (initiative && (score === "" || !Number.isSafeInteger(Number(score)))));
  return <section className="live-stack live-roster table-actions ui-panel" aria-label="Участники сцены">
    <strong>{initiative ? "У кого какая инициатива?" : "Кто вступает в бой?"}</strong>
    {initiative && <small>Назовите имя и итог броска или заполните поля. Одинаковые NPC ходят группой.</small>}
    {initiative && unassigned && answered !== unassigned.id && !!waiting.length && <div className="live-row">
      <strong>Чья инициатива · {unassigned.value}?</strong>
      {waiting.map(({ card, name }) => <Button key={card.id} disabled={busy} onClick={() => {
        setScores({ ...scores, [card.id]: String(unassigned.value) });
        setAnswered(unassigned.id);
      }}>{name}</Button>)}
      <Button variant="link" onClick={() => setAnswered(unassigned.id)}>Пропустить</Button>
    </div>}
    {!rows.length && <span>В кампании нет героев, а в сцене никто не отмечен. Добавьте участников в трекере.</span>}
    {rows.map(({ card, temporary, name, existing, side, source, values, score, count, bonus }) => <div key={card.id} className="live-row">
      <Switch label={name} disabled={!!existing} checked={!!existing || !skipped.includes(card.id)}
        onChange={(checked) => setSkipped(checked ? skipped.filter((id) => id !== card.id) : [...skipped, card.id])} />
      <span>{name}</span>
      <input list="combat-sides" aria-label={"Сторона · " + name} value={side} disabled={!!existing || skipped.includes(card.id)}
        maxLength={80} onChange={(e) => setSides({ ...sides, [card.id]: e.target.value })} />
      {card.type === "npc" && !existing && <label className="live-number">×
        <input type="number" min={1} max={20} aria-label={"Количество · " + name}
          disabled={skipped.includes(card.id)} value={count || ""} onChange={(e) => setAmounts({ ...amounts, [card.id]: Number(e.target.value) })} />
      </label>}
      {initiative && <input aria-label={"Инициатива · " + name} type="number" className="scene-initiative" value={score}
        disabled={!!existing || skipped.includes(card.id)} placeholder="Иниц." onChange={(e) => setScores({ ...scores, [card.id]: e.target.value })} />}
      <small className="muted">{existing ? "Уже в бою" : temporary ? "Без карточки" : source} · {values.join(", ") || "Шкалы не заданы"}
        {bonus && card.type === "npc" && " · d20" + (bonus.bonus >= 0 ? "+" : "") + bonus.bonus + " (" + bonus.source + ")"}
        {!existing && spoken.has(card.id) && scores[card.id] === undefined && " · из речи"}
      </small>
    </div>)}
    {!!others.length && <select aria-label="Добавить NPC в состав" value="" onChange={(e) => setAdditional([...additional, e.target.value])}>
      <option value="" disabled>Добавить NPC из карточек…</option>
      {others.map((c) => <option key={c.id} value={c.id}>{nameOf(c)}</option>)}
    </select>}
    {mismatch && <span role="alert">Бой идёт по другой системе. Откройте трекер.</span>}
    <div className="live-row">
      {selected.length && !mismatch
        ? <Button variant="primary" onClick={confirm} disabled={invalid || busy}>Добавить выбранных</Button>
        : <Button disabled={busy} onClick={() => add(combat)}>Открыть трекер</Button>}
      {initiative && !!npcRolls.length && <Button onClick={() => {
        const next = { ...scores };
        for (const { card, bonus } of npcRolls) {
          if (bonus) next[card.id] = String(rollDice("d20")!.total + bonus.bonus);
        }
        setScores(next);
      }}>Бросить инициативу NPC</Button>}
      <Button variant="link" disabled={busy} onClick={cancel}>Отмена</Button>
    </div>
  </section>;
}
