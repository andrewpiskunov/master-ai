import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  activeMode, combatChanges, newEntities, parseCombat, suggestionGroup, suggestionMode, SuggestionSchema, tableCue, tableScene,
  type Document, type LiveHint, type Suggestion, type SuggestionData, type SuggestionKind, type SuggestionSource,
  type SuggestionStatus, type TableAction, type TableObservation, type Utterance,
} from "@master-ai/shared";
import { suggestions } from "../db/schema.js";
import type { DocumentService } from "./documents.js";
import type { GameSystemService } from "./game-systems.js";
import type { CampaignService } from "./campaigns.js";
import type { LiveService } from "./live.js";
import { sameEvent } from "./live-response.js";
import { proseMirrorToText } from "./prosemirror-text.js";
import { ruleTokens } from "./russian-stemmer.js";
import { activeSystem } from "./system-context.js";

export type Candidate = { data: SuggestionData; reason?: string };
export type Moment = {
  source: SuggestionSource;
  // Мастер сам спросил: в чате — о чём угодно, кнопкой «Подсказать» или вопросом вслух — о проверке и ходе игры.
  // На такие ответы ограничения частоты не действуют.
  direct?: boolean;
  at?: string; now?: number;
};

// changed — список изменился, даже если новых карточек нет: дополнена или устарела прежняя.
export type Admitted = { fresh: Suggestion[]; changed: boolean };

const minute = 60_000;
// Если предложений слишком много, остаются те, что важнее в этот момент игры.
const order: SuggestionKind[] = ["combat", "encounter", "check", "entity", "music", "image", "idea", "card", "note", "pin"];
// Проверки ограничивает сам запрос к модели, факты собираются в одну карточку.
const unlimited = new Set<SuggestionKind>(["check", "note"]);
const perMoment = 3;

const stems = (text: string) => new Set(ruleTokens(text).map(({ stem }) => stem));
const isOpen = ({ status }: Suggestion) => status === "new" || status === "later";
const plain = (text: string) => text.toLowerCase().replaceAll("ё", "е").replace(/[\s\p{P}]+/gu, " ").trim();

// «Еремей» и «Еремея» дают основы, которые расходятся на букву. В коротких именах буква решает: «Лада» и «Лана».
const sameStem = (a: string, b: string) => a === b || Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) === 1 && (a.startsWith(b) || b.startsWith(a));

// «Еремей» и «Еремей Хромой» — одно лицо. Одного общего слова в длинных названиях мало.
export function sameName(left: string, right: string) {
  const [small, large] = [stems(left), stems(right)].sort((a, b) => a.size - b.size);
  return small.size ? [...small].every((stem) => [...large].some((other) => sameStem(stem, other))) : plain(left) === plain(right);
}
const person = (type: string) => type === "npc" || type === "pc";
const sameKind = (left: string, right: string) => left === right || person(left) && person(right);

function actionKey(action: TableAction) {
  return [action.kind, "target" in action ? plain(action.target) : "", "track" in action ? plain(action.track) : ""].join(":");
}

// Решает, что из увиденного показать мастеру. Повторы, отклонённое раньше и
// лишнее по частоте сюда не проходят. Выполняет решения SuggestionActions.
export class Director {
  private changes = 0;

  constructor(private db: BetterSQLite3Database, private deps: {
    documentsSvc: DocumentService; liveSvc: LiveService; campaignsSvc: CampaignService; systemsSvc: GameSystemService;
  }) {}

  private read(row: typeof suggestions.$inferSelect): Suggestion {
    return SuggestionSchema.parse({ ...row, data: JSON.parse(row.data), result: JSON.parse(row.result) });
  }

  list(sessionId: string, limit = 400): Suggestion[] {
    return this.db.select().from(suggestions).where(eq(suggestions.sessionId, sessionId))
      .orderBy(desc(suggestions.at), desc(sql`rowid`)).limit(limit).all().reverse().map((row) => this.read(row));
  }

  get(sessionId: string, id: string): Suggestion | undefined {
    const row = this.db.select().from(suggestions).where(and(eq(suggestions.sessionId, sessionId), eq(suggestions.id, id))).get();
    return row && this.read(row);
  }

  save(next: Suggestion): Suggestion {
    this.changes++;
    const { id, status, reason, data, result, decidedAt } = SuggestionSchema.parse(next);
    this.db.update(suggestions).set({ status, reason, decidedAt, data: JSON.stringify(data), result: JSON.stringify(result) })
      .where(eq(suggestions.id, id)).run();
    return next;
  }

  decide(suggestion: Suggestion, status: SuggestionStatus, result = suggestion.result): Suggestion {
    const decided = status === "new" || status === "later" ? null : new Date().toISOString();
    return this.save({ ...suggestion, status, result, decidedAt: decided });
  }

  // Мастер удалил расшифровку: в предложениях тоже не должно остаться цитат.
  forgetSpeech(sessionId: string) {
    this.db.transaction(() => {
      for (const item of this.list(sessionId, 10_000)) {
        if (item.source !== "speech") continue;
        if (isOpen(item)) {
          this.db.delete(suggestions).where(eq(suggestions.id, item.id)).run();
          continue;
        }
        const { data } = item;
        this.save({ ...item, reason: "", data: data.kind === "entity" ? { ...data, text: "", detail: "" }
          : data.kind === "image" ? { ...data, text: "Описание удалено вместе с расшифровкой", lineId: undefined } : data });
      }
    });
  }

  // Действия из ответа модели превращаем в предложения. Имена сверяем с кампанией. asked — сессия, какой её видела
  // модель: если с тех пор изменился бой, новые значения посчитаны от старых и не годятся.
  fromActions(session: Document, actions: TableAction[], { asked, facts = [], hints = [], at = new Date().toISOString() }: {
    asked: Document;
    facts?: { title: string; important: boolean; at: string; id?: string }[]; hints?: { hint: LiveHint; reason?: string }[];
    at?: string;
  }): Candidate[] {
    const result: Candidate[] = hints.map(({ hint, reason }) => ({ data: { kind: "check", hint }, reason }));
    const cards = this.deps.documentsSvc.listByCampaign(session.campaignId).filter((d) => d.type !== "session");
    const exact = (title: string) => cards.filter((d) => plain(d.title) === plain(title));
    const fighting = actions.filter((a) => ["track", "condition", "initiative", "next"].includes(a.kind));
    if (fighting.length && isDeepStrictEqual(session.fields.combat, asked.fields.combat)) {
      const changes = this.combatChanges(session, fighting);
      if (changes.length) result.push({ data: { kind: "combat", actions: fighting, changes } });
    }
    const items = facts.map((fact) => ({ ...fact, id: fact.id ?? randomUUID() }));
    for (const action of actions) {
      if (action.kind === "encounter" && action.names.length) result.push({ data: { kind: "encounter", names: action.names } });
      if (action.kind === "music") result.push({ data: { kind: "music", scene: action.scene, moods: [] } });
      if (action.kind === "illustrate") result.push({ data: { kind: "image", text: action.text } });
      if (action.kind === "idea") result.push({ data: { kind: "idea", title: action.title, options: action.options } });
      if (action.kind === "record") items.push({ id: randomUUID(), title: action.text, at, important: false });
      if (action.kind === "create") result.push({ data: { kind: "entity", type: action.type, title: action.title, text: action.text, detail: action.detail ?? "" } });
      if (action.kind === "pin" || action.kind === "update") {
        let found = exact(action.title);
        if (!found.length && action.kind === "update") found = cards.filter((d) => sameName(d.title, action.title));
        if (found.length !== 1) continue;
        const [{ id: documentId, title }] = found;
        result.push({ data: action.kind === "pin" ? { kind: "pin", documentId, title } : { kind: "card", documentId, title, text: action.text } });
      }
    }
    if (items.length) result.push({ data: { kind: "note", items } });
    return result;
  }

  combatChanges(session: Document, actions: TableAction[]) {
    const systemId = this.deps.campaignsSvc.get(session.campaignId)?.systemId;
    const system = activeSystem(this.deps.systemsSvc, systemId);
    return combatChanges(parseCombat(session.fields.combat, system), actions).changes.slice(0, 12);
  }

  // Три отказа подряд значат, что сейчас не до этого. Даём передышку, но не навсегда.
  private tired(previous: Suggestion[], kind: SuggestionKind, now: number) {
    const last = previous.filter((s) => s.decidedAt && s.status !== "expired" && !s.result.auto &&
      suggestionGroup(s.data.kind) === suggestionGroup(kind))
      .sort((a, b) => b.decidedAt!.localeCompare(a.decidedAt!)).slice(0, 3);
    return last.length === 3 && last.every((s) => s.status === "dismissed") && now - Date.parse(last[0].decidedAt!) < 10 * minute;
  }

  admit(session: Document, candidates: Candidate[], { source, direct = false, now = Date.now(), at = new Date(now).toISOString() }: Moment): Admitted {
    if (!candidates.length || session.status === "played") return { fresh: [], changed: false };
    const settings = this.deps.liveSvc.settings(session.id);
    const fresh: Suggestion[] = [];
    const before = this.changes;
    const sorted = [...candidates].sort((a, b) => order.indexOf(a.data.kind) - order.indexOf(b.data.kind));
    let left = perMoment;
    this.db.transaction(() => {
      for (const { data, reason = "" } of sorted) {
        const asked = direct && (source === "chat" || data.kind === "check" || data.kind === "idea");
        const mode = (asked ? suggestionMode : activeMode)(settings, suggestionGroup(data.kind));
        if (mode === "off") continue;
        const previous = this.list(session.id);
        if (!asked && this.tired(previous, data.kind, now)) continue;
        const limited = !asked && !unlimited.has(data.kind);
        if (limited && left <= 0) continue;
        const placed = this.place(session, data, previous, { direct: asked, now, auto: mode === "auto" });
        if (!placed) continue;
        const auto = mode === "auto" && data.kind === "music";
        const item: Suggestion = {
          id: randomUUID(), sessionId: session.id, at, source, reason: reason.slice(0, 300), data: placed,
          status: auto ? "accepted" : "new", result: auto ? { auto } : {}, decidedAt: auto ? at : null,
        };
        this.db.insert(suggestions).values({ ...item, data: JSON.stringify(item.data), result: JSON.stringify(item.result) }).run();
        fresh.push(item);
        if (limited) left--;
      }
    });
    return { fresh, changed: !!fresh.length || this.changes !== before };
  }

  // Возвращает данные нового предложения. undefined — показывать нечего: повтор или дополнение к уже открытому.
  private place(session: Document, data: SuggestionData, previous: Suggestion[], { direct, now, auto }: {
    direct: boolean; now: number; auto: boolean;
  }): SuggestionData | undefined {
    const recent = (item: Suggestion, time: number) => now - Date.parse(item.at) < time;
    const expire = (items: Suggestion[]) => items.forEach((item) => this.decide(item, "expired"));
    const of = <K extends SuggestionKind>(kind: K) => previous.filter((item): item is Suggestion & { data: Extract<SuggestionData, { kind: K }> } => item.data.kind === kind);
    switch (data.kind) {
      case "combat": {
        const open = of("combat").filter(isOpen);
        if (open.some((s) => s.data.changes.join() === data.changes.join())) return;
        const keys = new Set(data.actions.map(actionKey));
        expire(open.filter((s) => s.data.actions.some((a) => keys.has(actionKey(a)))));
        return data;
      }
      case "encounter": {
        if (parseCombat(session.fields.combat).combatants.length) return;
        const names = (list: string[]) => list.map(plain).sort().join();
        if (of("encounter").some((s) => names(s.data.names) === names(data.names) && (isOpen(s) || !direct && recent(s, 10 * minute)))) return;
        expire(of("encounter").filter(isOpen));
        return data;
      }
      case "entity": {
        const known = this.deps.documentsSvc.listByCampaign(session.campaignId)
          .some((d) => sameKind(d.type, data.type) && sameName(d.title, data.title));
        if (known) return;
        const old = of("entity").filter((s) => sameKind(s.data.type, data.type) && sameName(s.data.title, data.title)).at(-1);
        if (!old || direct && !isOpen(old)) return data;
        // Отклонённого персонажа заново не предлагаем. Об открытом узнали больше — дополняем ту же карточку.
        if (isOpen(old)) {
          const [before, after] = [plain(old.data.text), plain(data.text)];
          const text = before.includes(after) ? old.data.text : after.includes(before) ? data.text : old.data.text + "\n" + data.text;
          this.save({ ...old, data: { ...old.data, text: text.slice(0, 2000), detail: data.detail || old.data.detail } });
        }
        return;
      }
      case "card": {
        const doc = this.deps.documentsSvc.get(data.documentId);
        if (!doc || plain(proseMirrorToText(doc.contentJson)).includes(plain(data.text))) return;
        const same = of("card").filter((s) => s.data.documentId === data.documentId);
        if (same.some((s) => sameEvent(s.data.text, data.text))) return;
        const open = same.filter(isOpen).at(-1);
        if (!open) return data;
        this.save({ ...open, data: { ...open.data, text: (open.data.text + "\n" + data.text).slice(0, 1000) } });
        return;
      }
      case "pin": {
        const pins = Array.isArray(session.fields.pins) ? session.fields.pins : [];
        if (pins.includes(data.documentId)) return;
        return of("pin").some((s) => s.data.documentId === data.documentId && (isOpen(s) || !direct)) ? undefined : data;
      }
      case "check": {
        const key = ({ title, check }: LiveHint) => title + " " + check;
        return of("check").some((s) => recent(s, direct ? minute : 10 * minute) && sameEvent(key(s.data.hint), key(data.hint))) ? undefined : data;
      }
      case "music": {
        // В автоматическом режиме сцену из речи плеер уже получил. Отдельно выполняем только просьбу из чата.
        if (auto) return direct ? data : undefined;
        const open = of("music").filter(isOpen);
        if (open.some((s) => s.data.scene === data.scene)) return;
        if (!direct && of("music").some((s) => s.data.scene === data.scene && recent(s, 10 * minute))) return;
        // Музыка прошлой сцены уже не нужна.
        expire(open);
        return data;
      }
      case "image": {
        const same = (text: string) => plain(text) === plain(data.text) || sameEvent(text, data.text);
        if (of("image").slice(-20).some((s) => same(s.data.text))) return;
        return !direct && of("image").some((s) => recent(s, 2 * minute)) ? undefined : data;
      }
      case "idea":
        if (of("idea").slice(-20).some((s) => sameEvent(s.data.title, data.title))) return;
        return !direct && of("idea").some((s) => recent(s, 3 * minute)) ? undefined : data;
      case "note": {
        const conversation = this.deps.liveSvc.conversationOf(session.id) ?? "";
        const known = this.deps.liveSvc.recentEventTitles(session.id, conversation, 12);
        for (const item of of("note").slice(-5)) known.push(...item.data.items.map((fact) => fact.title));
        const items = data.items.filter((fact) => {
          if (known.some((title) => sameEvent(title, fact.title))) return false;
          known.push(fact.title);
          return true;
        });
        if (!items.length) return;
        // Факты копятся в одной карточке, иначе они вытеснят остальные предложения.
        const open = of("note").filter((s) => s.status === "new").at(-1);
        // Автоматическая запись не должна утянуть в журнал то, что мастер ещё не решил.
        if (!auto && open && open.data.items.length + items.length <= 30) {
          this.save({ ...open, data: { ...open.data, items: [...open.data.items, ...items] } });
          return;
        }
        return { ...data, items };
      }
    }
  }

  // Быстрый слой: что видно сразу после фразы, без обращения к модели.
  heard(session: Document, input: { id: string; text: string; at: string; source: "speech" | "chat" | "journal"; own?: boolean; line?: Utterance },
    table: TableObservation, now = Date.now()): Admitted {
    const { id, text, source, own, line } = input;
    const candidates: Candidate[] = [];
    const reason = text.slice(0, 300);
    const scene = this.deps.liveSvc.scene(session.id);
    const cue = table.signal && scene.lastSignal?.id === id ? tableCue(table.signal) : undefined;
    if (cue) {
      const { scene: place, moods } = tableScene(cue);
      if (place) candidates.push({ reason, data: { kind: "music", scene: place, moods, situation: cue.key } });
      if (source === "speech") candidates.push({ data: { kind: "note", items: [
        { id, title: cue.title, at: input.at, important: !!cue.important || cue.moment !== "scene_change" }] } });
      if (source !== "speech" && cue.illustrate && text.trim().split(/\s+/).length >= 5) {
        candidates.push({ data: { kind: "image", text: text.trim().slice(0, 1000) } });
      }
    }
    // О новых героях из своего чата мастер и так узнаёт из ответа ИИ.
    if (source !== "chat") for (const { type, title, text: said } of newEntities(text, { own })) {
      candidates.push({ data: { kind: "entity", type, title, text: said, detail: "" } });
    }
    const before = this.changes;
    const image = line && this.describe(session, line);
    if (image) candidates.push({ data: image });
    const extended = this.changes !== before;
    const { fresh, changed } = this.admit(session, candidates, { source, now });
    return { fresh, changed: changed || extended };
  }

  // Длинное описание поступает частями. Собираем непрерывную речь с одного входа
  // от фразы, открывшей вид, и дополняем то же предложение, пока мастер говорит.
  private describe(session: Document, line: Utterance): Extract<SuggestionData, { kind: "image" }> | undefined {
    if (line.source !== "gm") return;
    const signal = this.deps.liveSvc.scene(session.id).lastSignal;
    if (!signal || !tableCue(signal.key)?.illustrate) return;
    const since = new Date(Date.parse(line.startedAt) - 60_000).toISOString();
    const lines = this.deps.liveSvc.recentUtterances(session.id, since)
      .filter((u) => u.source === line.source && (u.characterId ?? null) === (line.characterId ?? null) && u.startedAt <= line.startedAt);
    const chain: Utterance[] = [];
    for (const u of lines.reverse()) {
      if (chain.length && Date.parse(chain[0].startedAt) - Date.parse(u.endedAt) > 900) return;
      chain.unshift(u);
      if (u.id === signal.id) break;
    }
    if (chain[0]?.id !== signal.id) return;
    const text = chain.map((u) => u.text.trim()).join(" ").slice(0, 1000);
    if (text.split(/\s+/).length < 5) return;
    const ids = new Set(chain.map((u) => u.id));
    const open = this.list(session.id).find((s) => s.data.kind === "image" && s.data.lineId && ids.has(s.data.lineId));
    if (!open) return { kind: "image", text, lineId: line.id };
    // Запущенную и отклонённую картинку продолжение фразы не возвращает.
    if (isOpen(open) && !open.result.image) this.save({ ...open, data: { kind: "image", text, lineId: line.id } });
  }

  // Факты, которые ждут записи в журнал. Модель не должна находить их второй раз.
  pendingFacts(sessionId: string): string[] {
    return this.list(sessionId, 60).flatMap((s) => s.data.kind === "note" && isOpen(s) ? s.data.items.map((fact) => fact.title) : []);
  }

  // О чём модели напоминать не надо.
  mentioned(sessionId: string): string[] {
    return this.list(sessionId, 60).filter((s) => s.status !== "expired").slice(-24).flatMap(({ data }) =>
      data.kind === "entity" || data.kind === "idea" || data.kind === "pin" ? [data.title]
        : data.kind === "check" ? [data.hint.title] : data.kind === "card" ? [data.title + ": " + data.text.slice(0, 60)] : []);
  }
}
