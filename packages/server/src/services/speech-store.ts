import { createHash } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import {
  isLocalSpeechServer, SpeechUpdateSchema, type Document, type SpeechSettingsView, type SpeechUpdate,
} from "@master-ai/shared";
import { appSettings, conversations, documents, links, messages } from "../db/schema.js";
import type { LocalSpeech } from "./local-speech.js";

const combatSchema = z.object({ combatants: z.array(z.object({ name: z.string() })) });

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export class SpeechStore {
  constructor(private db: BetterSQLite3Database, readonly localSpeech?: LocalSpeech) {}

  async ensureRunning(signal: AbortSignal) {
    return this.localSpeech?.managed ? this.localSpeech.ensureRunning(signal) : this.config();
  }

  // По отпечатку запись узнаёт, что звук пойдёт другому получателю. Берём только публичные поля.
  // Встроенный сервер после сбоя занимает новый порт, но получатель прежний, и игру прерывать нельзя.
  fingerprint(): string | null {
    if (this.localSpeech?.managed) return this.localSpeech.installed ? hash("local-speech") : null;
    const config = this.config();
    return config && hash(JSON.stringify(config.settings));
  }

  config(): SpeechUpdate | null {
    if (this.localSpeech?.managed) return this.localSpeech.config();
    const row = this.db.select().from(appSettings).where(eq(appSettings.key, "speech")).get();
    return row ? SpeechUpdateSchema.parse(JSON.parse(row.value)) : null;
  }

  view(): SpeechSettingsView {
    const config = this.config();
    return {
      ...(this.localSpeech && { managed: this.localSpeech.managed }),
      settings: config?.settings ?? null,
      fingerprint: this.fingerprint(),
      local: this.localSpeech?.managed || (!!config && isLocalSpeechServer(new URL(config.settings.baseUrl))),
      hasApiKey: !!config?.apiKey,
    };
  }

  save({ settings, apiKey }: SpeechUpdate): SpeechSettingsView {
    const previous = this.config();
    // Даже на одном компьютере другой порт может обслуживать постороннее приложение.
    if (apiKey === undefined && previous && new URL(previous.settings.baseUrl).origin === new URL(settings.baseUrl).origin) {
      apiKey = previous.apiKey;
    }
    const set = { value: JSON.stringify({ settings, apiKey }), updatedAt: new Date().toISOString() };
    this.db.insert(appSettings).values({ key: "speech", ...set }).onConflictDoUpdate({ target: appSettings.key, set }).run();
    return this.view();
  }

  prompt(session: Document): string {
    const { id, campaignId, fields } = session;
    const combat = combatSchema.safeParse(fields.combat);
    const names = combat.success ? combat.data.combatants.map((c) => c.name) : [];
    const priority = new Set(Array.isArray(fields.pins) ? fields.pins : []);
    const refs = this.db.select().from(links).where(and(eq(links.campaignId, campaignId),
      or(eq(links.fromDocId, id), eq(links.toDocId, id)))).all();
    for (const ref of refs) priority.add(ref.fromDocId === id ? ref.toDocId : ref.fromDocId);
    // Сначала ограничиваем чтение с конца, иначе для пустого чата SQLite просматривает все сообщения базы.
    const recent = this.db.select({ chat: messages.conversationId, meta: messages.meta })
      .from(messages).orderBy(sql`rowid DESC`).limit(64).as("recent");
    const actors = this.db.select({ id: sql<string>`CASE WHEN json_valid(${recent.meta}) THEN json_extract(${recent.meta}, '$.actorId') END` })
      .from(recent).innerJoin(conversations, eq(recent.chat, conversations.id)).where(eq(conversations.documentId, id)).all();
    for (const actor of actors) priority.add(actor.id);

    const cards = this.db.select({ id: documents.id, title: documents.title, type: documents.type }).from(documents)
      .where(and(eq(documents.campaignId, campaignId), inArray(documents.type, ["pc", "npc", "location", "faction", "item"]))).all();
    const rank = (card: typeof cards[number]) => priority.has(card.id) ? 0 : card.type === "pc" ? 1 : 2;
    cards.sort((a, b) => rank(a) - rank(b));
    return speechPrompt([...names, ...cards.map((d) => d.title)]);
  }
}

export function speechPrompt(names: string[]): string {
  const seen = new Set<string>();
  let prompt = "";
  // У Whisper 224 токена контекста. Без BPE оцениваем кириллицу по два символа
  // на токен, латиницу по четыре, разделители отдельно. Имена не обрезаем.
  let budget = 220;
  for (const raw of names) {
    const name = raw.replace(/\s+/g, " ").trim();
    if (!name || name.length > 800 || seen.has(name.toLowerCase())) continue;
    const piece = prompt ? ", " + name : name;
    if (prompt.length + piece.length > 800) continue;
    let cost = 0;
    for (const char of piece) cost += /[a-z]/i.test(char) ? 0.25 : /[а-яё]/i.test(char) ? 0.5 : 1;
    if (Math.ceil(cost) > budget) continue;
    budget -= Math.ceil(cost);
    seen.add(name.toLowerCase());
    prompt += piece;
  }
  return prompt;
}
