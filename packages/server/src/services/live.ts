import { randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  LiveSceneSchema, LiveSettingsSchema,
  type LiveEvent, type LiveScene, type LiveSettings, type LiveState, type Utterance,
} from "@master-ai/shared";
import { liveEvents, liveScenes, utterances } from "../db/schema.js";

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

  addUtterance(utterance: Omit<Utterance, "id" | "speaker" | "relevant">): Utterance {
    const row: Utterance = { ...utterance, id: randomUUID(), speaker: null, relevant: null };
    this.db.insert(utterances).values(row).run();
    return row;
  }

  patchUtterance(sessionId: string, id: string, patch: Partial<Pick<Utterance, "speaker" | "relevant" | "text">>): Utterance | undefined {
    return this.db.update(utterances).set(patch)
      .where(and(eq(utterances.id, id), eq(utterances.sessionId, sessionId))).returning().get() as Utterance | undefined;
  }

  events(sessionId: string): LiveEvent[] {
    return this.db.select().from(liveEvents).where(eq(liveEvents.sessionId, sessionId)).orderBy(asc(liveEvents.at)).all();
  }

  addEvent(event: Omit<LiveEvent, "id">): LiveEvent {
    return this.db.insert(liveEvents).values({ ...event, id: randomUUID() }).returning().get();
  }

  state(sessionId: string): LiveState {
    return {
      settings: this.settings(sessionId), scene: this.scene(sessionId),
      utterances: this.utterances(sessionId), events: this.events(sessionId),
    };
  }
}
