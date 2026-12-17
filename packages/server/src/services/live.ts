import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  describesEncounter, LiveSceneSchema, LiveSettingsSchema, mergeGameLog, tableScene, tableStatements, type Document,
  type LiveEvent, type LiveScene, type LiveSettings, type LiveState, type TableObservation, type Utterance, type UtteranceResult,
} from "@master-ai/shared";
import { liveEvents, liveScenes, messages, utterances } from "../db/schema.js";
import { samePlayerSpeech, sameSpeech } from "./speech-filter.js";
import { readSituation } from "./situations.js";
import { tableContext } from "./table-context.js";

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

  private save(sessionId: string, values: { settings?: string; scene?: string; notesAt?: string }) {
    const set = { ...values, updatedAt: new Date().toISOString() };
    this.db.insert(liveScenes).values({ sessionId, ...set }).onConflictDoUpdate({ target: liveScenes.sessionId, set }).run();
  }

  saveSettings(sessionId: string, settings: LiveSettings): void {
    const lastAutoImage = this.lastAutoImage(sessionId);
    this.save(sessionId, { settings: JSON.stringify({ ...settings, lastAutoImage }) });
  }

  // Внутреннюю отметку нельзя сбросить сохранением настроек в другой вкладке.
  lastAutoImage(sessionId: string): number | undefined {
    const { lastAutoImage } = JSON.parse(this.row(sessionId)?.settings ?? "{}");
    return typeof lastAutoImage === "number" ? lastAutoImage : undefined;
  }

  markAutoImage(sessionId: string): void {
    this.save(sessionId, { settings: JSON.stringify({ ...this.settings(sessionId), lastAutoImage: Date.now() }) });
  }

  saveScene(sessionId: string, scene: LiveScene): void {
    this.save(sessionId, { scene: JSON.stringify(scene) });
  }

  conversationOf(sessionId: string): string | undefined {
    return this.db.get<{ id: string } | undefined>(sql`SELECT id FROM conversations WHERE document_id = ${sessionId} LIMIT 1`)?.id;
  }

  // Записи, которые мастер сам добавил в журнал после прошлого анализа. Ответы
  // модели и действия персонажей уже разобраны вместе с чатом.
  newNotes(sessionId: string, since: string): { id: string; at: string; text: string }[] {
    const conversation = this.conversationOf(sessionId);
    if (!conversation) return [];
    const after = this.row(sessionId)?.notesAt ?? "";
    return this.db.all<{ id: string; at: string; text: string }>(sql`
      SELECT id, created_at AS at, json_extract(meta, '$.log.title') AS text FROM messages
      WHERE conversation_id = ${conversation} AND role = 'user' AND created_at > ${after} AND created_at >= ${since}
        AND CASE WHEN json_valid(meta) THEN json_type(meta, '$.log.title') = 'text' AND json_type(meta, '$.actorKind') IS NULL END
      ORDER BY created_at, rowid LIMIT 20`);
  }

  markNotes(sessionId: string, at: string): void {
    this.save(sessionId, { notesAt: at });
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

  // Гипотеза из незаконченной речи не меняет ни журнал, ни сводку. Для
  // раннего перехода нужны признаки в самой фразе, без догадок о её предыстории.
  previewMusic(sessionId: string, text: string): TableObservation {
    const { context, documents } = tableContext(this.db, sessionId, text);
    const { cue, details } = readSituation(text, "", context, this.scene(sessionId));
    if (!cue || cue.moment === "combat_end") return {};
    return { signal: cue.key, ...(cue.danger !== undefined && { details }), ...(documents.length && { documents }) };
  }

  patchUtterance(sessionId: string, id: string, patch: Partial<Pick<Utterance, "speaker" | "speakerEdited" | "relevant" | "text">>): Utterance | undefined {
    return this.db.update(utterances).set(patch)
      .where(and(eq(utterances.id, id), eq(utterances.sessionId, sessionId))).returning().get() as Utterance | undefined;
  }

  fragmentResult(sessionId: string, epoch: number, fragmentId: string): UtteranceResult | undefined {
    if (this.epoch(sessionId) !== epoch) return { utterance: null, skipped: "cleared", replacedIds: [] };
    const saved = this.db.select().from(utterances)
      .where(and(eq(utterances.sessionId, sessionId), eq(utterances.fragmentId, fragmentId))).get();
    if (saved) {
      const event = this.db.select().from(liveEvents).where(and(eq(liveEvents.sessionId, sessionId), eq(liveEvents.id, saved.id))).get();
      const { lastSignal: last, documents, details } = this.scene(sessionId);
      return { utterance: saved as Utterance, skipped: null, replacedIds: [],
        ...(last?.id === saved.id && { signal: last.key, documents }),
        ...(details?.id === saved.id && { details }), ...(event && { event }) };
    }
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
      const result: UtteranceResult = { utterance, skipped: null, replacedIds: copies };
      const { cue, repeat, observation } = live.observe(sessionId, utterance.id, text, endedAt, startedAt, input);
      if (cue && !repeat && live.settings(sessionId).journal) {
        // Тот же id позволяет восстановить ответ после сетевого сбоя без второй записи.
        result.event = tx.insert(liveEvents).values({ id: utterance.id, sessionId, at: startedAt,
          title: cue.title, important: !!cue.important || cue.moment !== "scene_change" }).returning().get();
      }
      return { ...result, ...observation };
    });
  }

  // Запись уже есть в чате. Её не нужно копировать в live_events.
  observeMessage(session: Document, message: { id: string; createdAt: string }, text: string): TableObservation {
    if (session.type !== "session" || session.status === "played" || !text.trim()) return {};
    return this.observe(session.id, message.id, text.slice(-4000), message.createdAt).observation;
  }

  private observe(sessionId: string, id: string, text: string, at: string, start = at, speech?: Speech) {
    const scene = this.scene(sessionId);
    const last = scene.lastSignal;
    const observation: TableObservation = {};
    if (last && last.at > at || scene.details?.at && scene.details.at > at) return { observation };
    const since = new Date(Date.parse(start) - 15_000).toISOString();
    const recent = this.db.select({
      text: utterances.text, start: utterances.startedAt, end: utterances.endedAt, source: utterances.source,
      actor: utterances.characterId, relevant: utterances.relevant, missed: utterances.missed,
    }).from(utterances).where(and(
      eq(utterances.sessionId, sessionId), gte(utterances.startedAt, since), lte(utterances.endedAt, start),
      sql`${utterances.id} <> ${id}`,
    )).orderBy(desc(utterances.startedAt)).limit(10).all();
    // Восстанавливаем незавершённое высказывание с того же входа. У другого
    // говорящего заимствуем только контекст, без склейки фраз.
    let prefix = "";
    let boundary = Date.parse(start);
    if (speech) for (const row of recent) {
      if (row.source !== speech.source || row.actor !== (speech.characterId ?? null)) continue;
      const gap = boundary - Date.parse(row.end);
      if (gap < 0 || gap > 1500 || row.relevant === false || row.missed || (last && row.end <= last.at)) break;
      const tail = row.text.trim().split(/[.?!;\n]/).at(-1)!.trim();
      if (!tail) break;
      // ASR не всегда ставит точку. После заметной паузы переносим лишь
      // короткую часть фразы либо окончание с союзом или предлогом.
      if (gap > 900 && tail.split(/\s+/).length > 3 && !/\s(?:если|не|в|во|к|ко|на|до|за|из|у|и|что)$/iu.test(tail)) break;
      prefix = (tail + " " + prefix).trim().split(/\s+/).slice(-9).join(" ");
      boundary = Date.parse(row.start);
      if (tail !== row.text.trim() || boundary < Date.parse(start) - 5000) break;
    }
    const statement = tableStatements(prefix + " " + text);
    const { context, documents, conversation, present, placeId } = tableContext(this.db, sessionId, statement);
    // Учитываем реплики игрового чата по времени наряду с речью, но не
    // склеиваем их с микрофоном и не берём за факт текст ответов модели.
    const typed = conversation ? this.db.all<{ start: string; text: string }>(sql`
      SELECT created_at AS start, substr(content, -1000) AS text FROM messages
      WHERE conversation_id = ${conversation} AND role = 'user' AND id <> ${id}
        AND created_at BETWEEN ${since} AND ${start}
        AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.actorKind') IN ('master','pc','npc') END
      ORDER BY created_at DESC, rowid DESC LIMIT 6`) : [];
    const topics = [...typed, ...recent.filter((r) => !r.missed && r.relevant !== false)]
      .sort((a, b) => b.start.localeCompare(a.start)).slice(0, 6).reverse().map((r) => r.text);
    const { cue, details } = readSituation(text, prefix, {
      ...context, recent: topics, previous: scene.scene,
      journal: this.recentEventTitles(sessionId, conversation ?? "", 3),
    }, scene);
    if (details) observation.details = { ...details, id, at };
    if (!cue) {
      const current = { ...scene, details: observation.details ?? scene.details };
      if (present.length && describesEncounter(statement)) {
        // Без перехода сообщаем плееру только о подтверждённом присутствии.
        // Обсуждение персонажа не должно запускать его тему.
        observation.documents = present;
        current.documents = [...new Set([...present, ...scene.documents])].slice(0, 20);
      }
      if (observation.details || observation.documents) this.saveScene(sessionId, current);
      return { observation };
    }
    const moved = (placeId && !scene.documents.includes(placeId)) ||
      (details?.site && details.site !== scene.details?.site);
    const repeat = !moved && last?.key === cue.key && scene.scene === cue.scene && Date.parse(at) - Date.parse(last.at) < 30_000;
    observation.signal = cue.key;
    observation.documents = [...new Set([...documents, ...(moved ? [] : scene.documents)])].slice(0, 20);
    this.saveScene(sessionId, {
      ...tableScene(cue, observation.documents), details: observation.details,
      summary: repeat ? scene.summary : [scene.summary, cue.title].filter(Boolean).join(". ").slice(-600),
      lastSignal: repeat ? last : { key: cue.key, id, at },
    });
    return { observation, cue, repeat };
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
          scene: clearSummary ? sql`json_remove(json_set(${liveScenes.scene}, '$.summary', ''), '$.lastSignal', '$.details')`
            : sql`json_remove(${liveScenes.scene}, '$.lastSignal', '$.details')`,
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
    // У каждой ленты свой индекс. Берём хвост каждой отдельно и только
    // потом сортируем общую выборку, не перебирая весь журнал на каждую фразу.
    const rows = this.db.all<{ title: string }>(sql`
      SELECT title FROM (
        SELECT * FROM (
          SELECT title, at, 1 AS source, rowid AS position FROM live_events WHERE session_id = ${sessionId}
          ORDER BY at DESC, rowid DESC LIMIT ${limit}
        )
        UNION ALL
        SELECT * FROM (
          SELECT json_extract(meta, '$.log.title'), created_at, 0, rowid FROM messages
          WHERE conversation_id = ${conversationId}
            AND CASE WHEN json_valid(meta) THEN json_type(meta, '$.log.title') = 'text' END
          ORDER BY created_at DESC, rowid DESC LIMIT ${limit}
        )
      ) ORDER BY at DESC, source DESC, position DESC LIMIT ${limit}`);
    return rows.map((row) => row.title);
  }

  // Правки истории доступны в журнале, но не должны переключать текущую сцену.
  // Граница по времени остаётся даже после удаления, чтобы запоздавший разбор
  // исходной фразы не восстановил отменённое событие.
  private correctScene(sessionId: string, id: string, title?: string) {
    const last = this.scene(sessionId).lastSignal;
    if (last?.id !== id) return {};
    this.saveScene(sessionId, LiveSceneSchema.parse({ lastSignal: { ...last, key: "dismissed" } }));
    return { table: title ? this.observe(sessionId, id, title, last.at).observation : {} };
  }

  patchEvent(sessionId: string, id: string, patch: Partial<Pick<LiveEvent, "title" | "important">>) {
    return this.db.transaction((tx) => {
      const where = and(eq(liveEvents.sessionId, sessionId), eq(liveEvents.id, id));
      const old = tx.select().from(liveEvents).where(where).get();
      if (!old) return;
      const updated = tx.update(liveEvents).set(patch).where(where).returning().get()!;
      return updated.title === old.title ? updated : { ...updated, ...new LiveService(tx).correctScene(sessionId, id, updated.title) };
    });
  }

  deleteEvent(sessionId: string, id: string) {
    return this.db.transaction((tx) => {
      const deleted = tx.delete(liveEvents).where(and(eq(liveEvents.sessionId, sessionId), eq(liveEvents.id, id))).run().changes;
      if (deleted) return { deleted: true, ...new LiveService(tx).correctScene(sessionId, id) };
    });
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

  saveAnalysis(sessionId: string, scene: LiveScene | undefined, changes: Utterance[], events: Omit<LiveEvent, "id">[],
    transition?: { index: number; key: string }, journal = true) {
    return this.db.transaction((tx) => {
      const live = new LiveService(tx);
      // Если журнал ведёт мастер, факты получают номера, но остаются предложением.
      const saved = events.map((event): LiveEvent => journal ? live.addEvent(event) : { ...event, id: randomUUID() });
      const fact = transition && saved[transition.index];
      if (scene) live.saveScene(sessionId, fact ? {
        ...scene, details: scene.details && { ...scene.details, at: fact.at, id: fact.id },
        lastSignal: { key: transition.key, id: fact.id, at: fact.at },
      } : scene);
      const updated = changes.map(({ id, relevant, speaker }) => live.patchUtterance(sessionId, id, { relevant, speaker })!);
      return { utterances: updated, events: saved };
    });
  }

  // Факт из предложения уже получил номер, когда прозвучал. По нему повтор не создаёт вторую запись.
  restoreEvent(event: LiveEvent): LiveEvent {
    return this.db.insert(liveEvents).values(event).returning().get();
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
