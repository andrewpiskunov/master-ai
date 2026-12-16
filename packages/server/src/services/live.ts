import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  LiveSceneSchema, LiveSettingsSchema, mergeGameLog, type Document,
  type LiveEvent, type LiveScene, type LiveSettings, type LiveState, type Utterance, type UtteranceResult,
} from "@master-ai/shared";
import { liveEvents, liveScenes, messages, utterances } from "../db/schema.js";
import { samePlayerSpeech, sameSpeech } from "./speech-filter.js";

type Speech = Omit<Utterance, "id" | "speaker" | "relevant"> & { speaker?: string | null };

// Хранение голосового режима: расшифровка, события и сводка сцены одной сессии.
// Распознаёт речь services/speech.ts, анализирует services/live-analysis.ts.
export class LiveService {
  constructor(private db: BetterSQLite3Database) {}

  private row(sessionId: string) {
    return this.db.select().from(liveScenes).where(eq(liveScenes.sessionId, sessionId)).get();
  }

  settings(sessionId: string): LiveSettings {
    return LiveSettingsSchema.parse(JSON.parse(this.row(sessionId)?.settings ?? "{}"));
  }

  scene(sessionId: string): LiveScene {
    return LiveSceneSchema.parse(JSON.parse(this.row(sessionId)?.scene ?? "{}"));
  }

  private save(sessionId: string, values: { settings?: string; scene?: string }) {
    const set = { ...values, updatedAt: new Date().toISOString() };
    this.db.insert(liveScenes).values({ sessionId, ...set }).onConflictDoUpdate({ target: liveScenes.sessionId, set }).run();
  }

  saveSettings(sessionId: string, settings: LiveSettings): void {
    this.save(sessionId, { settings: JSON.stringify(settings) });
  }

  saveScene(sessionId: string, scene: LiveScene): void {
    this.save(sessionId, { scene: JSON.stringify(scene) });
  }

  // Последние реплики в порядке разговора.
  utterances(sessionId: string, limit = 200): Utterance[] {
    return this.db.select().from(utterances).where(eq(utterances.sessionId, sessionId))
      .orderBy(desc(utterances.startedAt), desc(utterances.id)).limit(limit).all().reverse() as Utterance[];
  }

  transcriptPage(sessionId: string, query: {
    q?: string; speaker?: string; relevance?: "game" | "outside"; limit: number;
    direction?: "before" | "after"; at?: string; cursorId?: string; around?: string;
  }) {
    const u = utterances;
    const who = sql<string>`coalesce(${u.speaker}, case when ${u.source} = 'gm' then 'Мастер' else 'Игроки' end)`;
    const scope = eq(u.sessionId, sessionId);
    const speakers = this.db.selectDistinct({ name: who }).from(u).where(scope).orderBy(who).all().map((s) => s.name);
    const filter = and(scope,
      query.q ? sql`instr(speech_fold(${u.text}), speech_fold(${query.q})) > 0` : undefined,
      query.speaker ? eq(who, query.speaker) : undefined,
      query.relevance === "outside" ? eq(u.relevant, false) : query.relevance === "game" ? sql`${u.relevant} is not 0` : undefined,
    );
    // Граница остаётся пригодной, даже если саму реплику уже удалили.
    const read = (forward: boolean, size: number, at?: string, id = "") => {
      const order = forward ? asc : desc;
      const boundary = forward
        ? sql`(${u.startedAt}, ${u.id}) > (${at}, ${id})`
        : sql`(${u.startedAt}, ${u.id}) < (${at}, ${id})`;
      const rows = this.db.select().from(u).where(and(filter, at ? boundary : undefined))
        .orderBy(order(u.startedAt), order(u.id)).limit(size + 1).all() as Utterance[];
      const more = rows.length > size;
      if (more) rows.pop();
      return { rows: forward ? rows : rows.reverse(), more };
    };
    if (query.around) {
      const half = Math.floor(query.limit / 2);
      let before = read(false, half, query.around);
      const after = read(true, query.limit - before.rows.length, query.around);
      if (before.more && !after.more && before.rows.length + after.rows.length < query.limit) {
        before = read(false, query.limit - after.rows.length, query.around);
      }
      return { speakers, lines: [...before.rows, ...after.rows], earlier: before.more, later: after.more };
    }
    const forward = query.direction === "after";
    const { rows, more } = read(forward, query.limit, query.at, query.cursorId);
    const edge = forward ? rows[0] : rows.at(-1);
    const back = !!query.at && read(!forward, 0, edge?.startedAt ?? query.at, edge?.id ?? query.cursorId).more;
    return { speakers, lines: rows, earlier: forward ? back : more, later: forward ? more : back };
  }

  selectedLines(sessionId: string, ids: string[]): Utterance[] {
    if (!ids.length) return [];
    return this.db.select().from(utterances)
      .where(and(eq(utterances.sessionId, sessionId), inArray(utterances.id, ids)))
      .orderBy(asc(utterances.startedAt), asc(utterances.id)).all() as Utterance[];
  }

  addUtterance(utterance: Speech, fragmentId?: string): Utterance {
    const row: Utterance = { speaker: null, ...utterance, id: randomUUID(), relevant: null };
    return this.db.insert(utterances).values({ ...row, fragmentId }).returning().get() as Utterance;
  }

  patchUtterance(sessionId: string, id: string, patch: Partial<Pick<Utterance, "speaker" | "speakerEdited" | "relevant" | "text">>): Utterance | undefined {
    return this.db.update(utterances).set(patch)
      .where(and(eq(utterances.id, id), eq(utterances.sessionId, sessionId))).returning().get() as Utterance | undefined;
  }

  fragmentResult(sessionId: string, epoch: number, fragmentId: string): UtteranceResult | undefined {
    if (this.epoch(sessionId) !== epoch) return { utterance: null, skipped: "cleared", replacedIds: [] };
    const saved = this.db.select().from(utterances)
      .where(and(eq(utterances.sessionId, sessionId), eq(utterances.fragmentId, fragmentId))).get();
    if (saved) return { utterance: saved as Utterance, skipped: null, replacedIds: [] };
  }

  saveSpeech(input: Speech, epoch: number, fragmentId: string): UtteranceResult {
    const { sessionId, source, startedAt, endedAt, text } = input;
    const before = new Date(Date.parse(startedAt) - 1500).toISOString();
    const after = new Date(Date.parse(endedAt) + 1500).toISOString();
    return this.db.transaction((tx) => {
      const live = new LiveService(tx);
      const previous = live.fragmentResult(sessionId, epoch, fragmentId);
      if (previous) return previous;
      const nearby = tx.select({
        id: utterances.id, text: utterances.text, start: utterances.startedAt, end: utterances.endedAt,
        source: utterances.source, characterId: utterances.characterId, level: utterances.level, edited: utterances.speakerEdited,
      }).from(utterances).where(and(
        eq(utterances.sessionId, sessionId),
        lte(utterances.startedAt, after), gte(utterances.endedAt, before),
      )).all();
      const copies: string[] = [];
      for (const row of nearby) {
        const overlap = row.start < endedAt && row.end > startedAt;
        if (row.source !== source) {
          if (!sameSpeech(row.text, text, overlap)) continue;
          if (source !== "gm" || row.edited) return { utterance: null, skipped: "echo", replacedIds: [] };
        } else {
          if (!overlap || (input.characterId ?? null) === row.characterId) continue;
          // Личный микрофон точнее общего: у его реплики уже есть имя. Между личными решает громкость.
          const personal = !!input.characterId && !!row.characterId;
          if (!(personal ? samePlayerSpeech : sameSpeech)(row.text, text)) continue;
          const better = personal ? (input.level ?? 0) > (row.level ?? 0) : !!input.characterId;
          if (row.edited || !better) return { utterance: null, skipped: "echo", replacedIds: [] };
        }
        copies.push(row.id);
      }
      if (copies.length) tx.delete(utterances).where(inArray(utterances.id, copies)).run();
      const utterance = live.addUtterance(input, fragmentId);
      return { utterance, skipped: null, replacedIds: copies };
    });
  }

  deleteUtterance(sessionId: string, id: string): boolean {
    return this.db.delete(utterances).where(and(eq(utterances.sessionId, sessionId), eq(utterances.id, id))).run().changes > 0;
  }

  epoch(sessionId: string): number {
    return this.row(sessionId)?.epoch ?? 0;
  }

  clearTranscript(sessionId: string, clearSummary = false): void {
    this.db.transaction((tx) => {
      tx.delete(utterances).where(eq(utterances.sessionId, sessionId)).run();
      const updatedAt = new Date().toISOString();
      tx.insert(liveScenes).values({ sessionId, epoch: 1, updatedAt })
        .onConflictDoUpdate({ target: liveScenes.sessionId, set: {
          epoch: sql`${liveScenes.epoch} + 1`, updatedAt,
          ...(clearSummary && { scene: sql`json_set(${liveScenes.scene}, '$.summary', '')` }),
        } }).run();
    });
  }

  events(sessionId: string): LiveEvent[] {
    return this.db.select().from(liveEvents).where(eq(liveEvents.sessionId, sessionId)).orderBy(asc(liveEvents.at), asc(sql`rowid`)).all();
  }

  logMessages(conversationId: string) {
    // Для итогов нужны отметки всего журнала, но не полный текст переписки.
    const rows = this.db.all<{ id: string; createdAt: string; title: string; important: number }>(sql`
      SELECT id, created_at AS createdAt, json_extract(meta, '$.log.title') AS title,
        json_extract(meta, '$.log.important') AS important
      FROM messages WHERE conversation_id = ${conversationId}
        AND CASE WHEN json_valid(meta) THEN json_type(meta, '$.log.title') = 'text' END
      ORDER BY created_at, rowid`);
    return rows.map(({ id, createdAt, title, important }) => ({ id, createdAt, meta: { log: { title, important: important === 1 } } }));
  }

  journal(session: Document, conversationId: string) {
    const legacy = session.fields.sessionLog;
    const manual = typeof legacy === "string" ? legacy.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    return [
      ...manual.map((title, i) => ({
        id: `manual-${i}`, at: "", title, source: "manual" as const, important: /^(?:★|-?\s*\[важно\])/i.test(title),
      })),
      ...mergeGameLog(this.logMessages(conversationId), this.events(session.id)),
    ];
  }

  lastMessages(conversationId: string, limit: number) {
    return this.db.select({ role: messages.role, content: messages.content }).from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.createdAt), desc(sql`rowid`)).limit(limit).all().reverse();
  }

  recentEventTitles(sessionId: string, conversationId: string, limit: number): string[] {
    // В чате между событиями может быть сколько угодно обычных сообщений.
    const rows = this.db.all<{ title: string }>(sql`
      SELECT title FROM (
        SELECT title, at, 1 AS source, rowid AS position FROM live_events WHERE session_id = ${sessionId}
        UNION ALL
        SELECT json_extract(meta, '$.log.title'), created_at, 0, rowid FROM messages
        WHERE conversation_id = ${conversationId}
          AND CASE WHEN json_valid(meta) THEN json_type(meta, '$.log.title') = 'text' END
      ) ORDER BY at DESC, source DESC, position DESC LIMIT ${limit}`);
    return rows.map((row) => row.title);
  }

  patchEvent(sessionId: string, id: string, patch: Partial<Pick<LiveEvent, "title" | "important">>): LiveEvent | undefined {
    return this.db.update(liveEvents).set(patch)
      .where(and(eq(liveEvents.sessionId, sessionId), eq(liveEvents.id, id))).returning().get();
  }

  deleteEvent(sessionId: string, id: string): boolean {
    return this.db.delete(liveEvents).where(and(eq(liveEvents.sessionId, sessionId), eq(liveEvents.id, id))).run().changes > 0;
  }

  expireUtterances(sessionId: string, since: string): Utterance[] {
    return this.db.update(utterances).set({ missed: true })
      .where(and(eq(utterances.sessionId, sessionId), isNull(utterances.relevant), eq(utterances.missed, false), lt(utterances.startedAt, since)))
      .returning().all() as Utterance[];
  }

  pendingCount(sessionId: string): number {
    return this.db.select({ total: count() }).from(utterances)
      .where(and(eq(utterances.sessionId, sessionId), isNull(utterances.relevant), eq(utterances.missed, false))).get()!.total;
  }

  recentUtterances(sessionId: string, since: string): Utterance[] {
    return this.db.select().from(utterances)
      .where(and(eq(utterances.sessionId, sessionId), gte(utterances.startedAt, since), eq(utterances.missed, false)))
      .orderBy(asc(utterances.startedAt), asc(utterances.id)).all() as Utterance[];
  }

  saveAnalysis(sessionId: string, scene: LiveScene | undefined, changes: Utterance[], events: Omit<LiveEvent, "id">[]) {
    return this.db.transaction((tx) => {
      const live = new LiveService(tx);
      if (scene) live.saveScene(sessionId, scene);
      const updated = changes.map(({ id, relevant, speaker }) => live.patchUtterance(sessionId, id, { relevant, speaker })!);
      return { utterances: updated, events: events.map((event) => live.addEvent(event)) };
    });
  }

  addEvent(event: Omit<LiveEvent, "id">): LiveEvent {
    return this.db.insert(liveEvents).values({ ...event, id: randomUUID() }).returning().get();
  }

  state(sessionId: string): LiveState {
    return {
      settings: this.settings(sessionId), scene: this.scene(sessionId),
      utterances: this.utterances(sessionId), events: this.events(sessionId), epoch: this.epoch(sessionId),
    };
  }
}
