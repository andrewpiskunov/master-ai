import { createHash } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import {
  isLocalSpeechServer, SpeechModelSchema, SpeechUpdateSchema,
  type SpeechModel, type LocalModel, type Document, type SpeechSettingsView, type SpeechUpdate,
} from "@master-ai/shared";
import { appSettings, conversations, documents, links, messages } from "../db/schema.js";
import type { LocalSpeech } from "./local-speech.js";
import { SpeechError, type SpeechConfig } from "./speech.js";

const preferences = z.object({
  active: SpeechModelSchema.nullable(), language: z.string(), cloud: SpeechUpdateSchema.nullable(),
});
type Preferences = z.infer<typeof preferences>;

const combatSchema = z.object({ combatants: z.array(z.object({ name: z.string() })) });

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export class SpeechStore {
  constructor(private db: BetterSQLite3Database, readonly localSpeech?: LocalSpeech) {}

  private read(): Preferences {
    const row = this.db.select().from(appSettings).where(eq(appSettings.key, "speech")).get();
    if (!row) return { active: null, language: "ru", cloud: null };
    const value = JSON.parse(row.value);
    // В прежнем формате здесь хранился только совместимый сервис.
    if ("settings" in value) {
      const cloud = SpeechUpdateSchema.parse(value);
      return { active: "cloud", language: cloud.settings.language, cloud };
    }
    return preferences.parse(value);
  }

  private write(value: Preferences) {
    const set = { value: JSON.stringify(value), updatedAt: new Date().toISOString() };
    this.db.insert(appSettings).values({ key: "speech", ...set }).onConflictDoUpdate({ target: appSettings.key, set }).run();
  }

  // Все встроенные модели обрабатывают звук у одного получателя.
  fingerprint({ active, cloud, language } = this.read()): string | null {
    if (!active) return null;
    if (active === "cloud") return cloud && hash(JSON.stringify(cloud.settings));
    if (!this.localSpeech || this.localSpeech.problem(active, language)) return null;
    return hash("local-speech");
  }

  config(onlyLocal?: LocalModel): SpeechConfig | null {
    const { active, language, cloud } = this.read();
    if (onlyLocal && active !== onlyLocal) return null;
    const local = this.localSpeech;
    if (active === "cloud") return cloud;
    if (!active || !local) return null;
    return { recognize: (pcm, signal) => local.run(active, language, pcm, signal) };
  }

  view(): SpeechSettingsView {
    const prefs = this.read();
    const { active, language, cloud } = prefs;
    return {
      active, language, settings: cloud?.settings ?? null, hasApiKey: !!cloud?.apiKey,
      fingerprint: this.fingerprint(prefs),
      local: active === "cloud" ? !!cloud && isLocalSpeechServer(new URL(cloud.settings.baseUrl)) : !!active,
      models: this.localSpeech?.catalog(language) ?? [], progress: this.localSpeech?.progress,
      unavailable: this.localSpeech?.unavailable,
    };
  }

  candidate({ settings, apiKey }: SpeechUpdate): SpeechUpdate {
    const { cloud, language } = this.read();
    // Даже на одном компьютере другой порт может обслуживать постороннее приложение.
    if (apiKey === undefined && cloud && new URL(cloud.settings.baseUrl).origin === new URL(settings.baseUrl).origin) {
      apiKey = cloud.apiKey;
    }
    return { settings: { ...settings, language }, apiKey };
  }

  save(cloud: SpeechUpdate) {
    const { language } = this.read();
    this.write({ active: "cloud", language, cloud: { ...cloud, settings: { ...cloud.settings, language } } });
    return this.view();
  }

  private local() {
    if (!this.localSpeech) throw new SpeechError("Нет локального распознавания.");
    return this.localSpeech;
  }

  select(active: SpeechModel | null) {
    const prefs = this.read();
    if (active === "cloud") {
      if (!prefs.cloud) throw new SpeechError("Сначала настройте сервис.");
    } else if (active) {
      const problem = this.local().problem(active, prefs.language);
      if (problem) throw new SpeechError(problem);
    }
    this.write({ ...prefs, active });
    return this.view();
  }

  language(language: string) {
    const prefs = this.read();
    prefs.language = language;
    if (prefs.cloud) prefs.cloud.settings.language = language;
    if (prefs.active && prefs.active !== "cloud" && !this.localSpeech?.compatible(prefs.active, language)) {
      prefs.active = null;
    }
    this.write(prefs);
    return this.view();
  }

  install(model: LocalModel) {
    const local = this.local();
    local.install(model, this.read().language, () => {
      const prefs = this.read();
      if (!this.fingerprint(prefs) && local.compatible(model, prefs.language)) this.select(model);
    });
  }

  async remove(model: LocalModel) {
    await this.local().remove(model);
    if (this.read().active === model) this.select(null);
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
