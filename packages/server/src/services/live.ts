import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  LiveSceneSchema, LiveSettingsSchema,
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
    const rows = this.db.all<{ createdAt: string; title: string; important: number }>(sql`
      SELECT created_at AS createdAt, json_extract(meta, '$.log.title') AS title,
        json_extract(meta, '$.log.important') AS important
      FROM messages WHERE conversation_id = ${conversationId}
        AND CASE WHEN json_valid(meta) THEN json_type(meta, '$.log.title') = 'text' END
      ORDER BY created_at, rowid`);
    return rows.map(({ createdAt, title, important }) => ({ createdAt, meta: { log: { title, important: important === 1 } } }));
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
