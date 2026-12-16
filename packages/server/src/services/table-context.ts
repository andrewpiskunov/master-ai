import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { audioKeywords, parseCombat, tableCue, tableDestination, type AudioScene, type LiveScene, type TableContext } from "@master-ai/shared";
import { ruleTokens } from "./russian-stemmer.js";

type Card = { id: string; type: string; title: string; body: string };
const textTerms = (text: string) => new Set(ruleTokens(text).map(({ stem }) => stem).filter((s) => s.length >= 2).slice(-40));
const nameTerms = (title: string) => ruleTokens(title).map(({ stem }) => stem).filter((s) => s.length >= 2 && /\p{L}/u.test(s));
const named = (name: string[], terms: Set<string>) => name.length > 0 && name.every((stem) => terms.has(stem));

// Смена состава важна и внутри той же сцены. Перестановка карточек и
// уточнение сводки не отменяют уже подготовленное действие.
export function sceneKey({ scene, lastSignal, documents }: LiveScene) {
  const state = [scene, lastSignal?.id, lastSignal?.key, [...documents].sort()];
  return createHash("sha256").update(JSON.stringify(state)).digest("base64url");
}

export function situationContext({ details }: LiveScene) {
  if (!details) return;
  const { focus, activity, place, weather, time, danger, important } = details;
  return {
    place, activity: tableCue(activity)?.title, latest: tableCue(focus)?.title, danger, important,
    weather: tableCue(weather)?.title, time: tableCue(time)?.title,
  };
}

// Описание может быть узнаваемо без названия. Запрашиваем редкие детали по
// индексу и перепроверяем основы целых слов, чтобы отбросить совпадения префиксов.
function describedLocation(db: BetterSQLite3Database, campaign: string, terms: Set<string>) {
  const details = [...terms].filter((s) => s.length >= 4 && /\p{L}/u.test(s));
  if (details.length < 3) return;
  const query = details.map((s) => '"' + s + '"*').join(" OR ");
  const hits = db.all<Card>(sql`
    SELECT doc_id AS id, type, title, substr(body, 1, 1000) AS body FROM documents_fts
    WHERE campaign_id = ${campaign} AND type = 'location' AND documents_fts MATCH ${"body: (" + query + ")"}
    ORDER BY bm25(documents_fts) LIMIT 12`);
  const ranked = hits.map((card) => {
    const body = new Set(ruleTokens(card.body).map((w) => w.stem));
    return { card, hits: details.filter((word) => body.has(word)).length };
  }).sort((a, b) => b.hits - a.hits);
  if (ranked[0]?.hits >= 3 && ranked[0].hits !== ranked[1]?.hits) return ranked[0].card;
}

// Подбираем карточки только из текущей кампании. Достаточно совпадения основ
// имени во фразе, но одного общего слова в длинном названии недостаточно.
export function tableContext(db: BetterSQLite3Database, sessionId: string, text: string) {
  const session = db.get<{ campaign: string; combat: string | null; conversation: string | null }>(sql`
    SELECT d.campaign_id AS campaign, json_extract(d.fields, '$.combat') AS combat,
      (SELECT id FROM conversations WHERE document_id = d.id LIMIT 1) AS conversation
    FROM documents d WHERE d.id = ${sessionId}`);
  const terms = textTerms(text);
  const destination = tableDestination(text);
  const placesAtGoal = destination === text ? terms : textTerms(destination);
  const query = [...terms].map((s) => '"' + s + '"*').join(" OR ");
  const cards = query ? db.all<Card>(sql`
    SELECT doc_id AS id, type, title, substr(body, 1, 400) AS body FROM documents_fts
    WHERE campaign_id = ${session.campaign} AND type IN ('npc','pc','location','scene')
      AND documents_fts MATCH ${"title: (" + query + ")"}
    ORDER BY bm25(documents_fts) LIMIT 24`).filter((c) =>
      named(nameTerms(c.title), c.type === "location" ? placesAtGoal : terms)).slice(0, 20) : [];
  const places = cards.filter((c) => c.type === "location");
  const place = places.length > 1 ? undefined : places[0] ?? describedLocation(db, session.campaign, placesAtGoal);
  if (!places.length && place) cards.unshift(place);
  // Карточка описывает место и может содержать планы. Из неё берём тип
  // окружения. Начало боя и другие действия устанавливаем только по реплике.
  let location: AudioScene | undefined;
  if (place) {
    for (const word of (place.title + " " + place.body).split(/\s+/)) {
      location = audioKeywords(word).scene.find((s) => ["city", "dungeon", "tavern", "travel"].includes(s));
      if (location) break;
    }
  }
  const combat = session.combat && parseCombat(JSON.parse(session.combat)).combatants || [];
  const context: TableContext = { location, place: place?.title, combat: combat.length > 0 };
  const people = cards.filter((c) => c.type === "npc" || c.type === "pc");
  if (combat.length || people.length) {
    // Проверяем субъект каждого предложения и недавних реплик по одному
    // снимку трекера, без дополнительных обращений к базе.
    const fighters = combat.map((fighter) => ({ fighter, name: nameTerms(fighter.name) }));
    const actors = people.map((card) => ({ type: card.type, name: nameTerms(card.title) }));
    context.identify = (clause) => {
      const words = textTerms(clause);
      const found = fighters.filter((row) => named(row.name, words));
      if (!found.length) {
        const mentioned = actors.filter((row) => named(row.name, words));
        if (mentioned.length) return { side: mentioned.every((row) => row.type === "pc") ? "party" : undefined };
        return;
      }
      const { fighter } = found[0];
      if (found.some((c) => c.fighter.side !== fighter.side)) return {};
      const side = fighter.side === "Герои" ? "party" : fighter.side === "Противники" ? "enemy" : undefined;
      // Несколько одноимённых NPC могут быть всей стороной или только её частью.
      const mentioned = new Set(found.map((row) => row.fighter));
      const others = combat.some((c) => c.side === fighter.side && !mentioned.has(c) && c.tracks.hp?.value !== 0);
      return { side, others, last: !!side && found.length === 1 && !others };
    };
  }
  const present = people.filter((card) => !people.some((other) =>
    card.id !== other.id && card.title.toLowerCase() === other.title.toLowerCase())).map((c) => c.id);
  return { context, present, placeId: place?.id, documents: cards.slice(0, 20).map((c) => c.id), conversation: session.conversation };
}
