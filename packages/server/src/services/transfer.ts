import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import {
  CampaignSchema, FastLlmSettingsSchema, GameSystemSchema, ImageAttachmentSchema, ImageUploadSchema, LiveEventSchema, ProposalTargetSchema,
  LlmProviderSchema, PublicLlmSettingsSchema, RealismSchema, UtteranceSchema, WorkshopImageAttachmentResultSchema, MAX_MESSAGE_IMAGES,
} from "@master-ai/shared";
import { audioLinks, campaigns, conversations, documentImages, documents, gameSystems, images, links, liveEvents, llmUsage, messages, proposals, utterances } from "../db/schema.js";
import { addFileHashes, campaignAudio, localFileHashes, matchTracks, transferAudio } from "./audio-transfer.js";
import type { AudioService } from "./audio.js";
import { proseMirrorToText } from "./prosemirror-text.js";
import { validateImage } from "./media.js";
import { CampaignService } from "./campaigns.js";
import { GameSystemService } from "./game-systems.js";
import { repairImageNames } from "../db/image-names.js";

export const TRANSFER_FORMAT = "master-ai-campaign";
export const TRANSFER_VERSION = 1;

const Row = z.object({ id: z.string().min(1) }).passthrough();
// В адресе подключения тоже может быть пароль или ключ в параметрах запроса.
const endpoint = z.string().url().refine((value) => {
  const url = URL.parse(value);
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
});
const settings = PublicLlmSettingsSchema.omit({ hasApiKey: true }).extend({
  fast: FastLlmSettingsSchema.strict().optional(),
  baseUrl: endpoint.optional(),
}).strict();

const TransferSchema = z.object({
  format: z.literal(TRANSFER_FORMAT),
  version: z.literal(TRANSFER_VERSION),
  exportedAt: z.string().optional(),
  systemDefinition: GameSystemSchema.optional().catch(undefined),
  ...transferAudio,
  campaign: z.object({
    name: z.string().min(1),
    system: z.string().nullable().optional(),
    systemId: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    realism: RealismSchema.optional(),
    llmProvider: LlmProviderSchema.optional(),
    llmSettings: settings.optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    cover: ImageAttachmentSchema.nullable().optional(),
  }).passthrough(),
  documents: z.array(Row).default([]),
  conversations: z.array(Row).default([]),
  messages: z.array(Row).default([]),
  proposals: z.array(Row).default([]),
  links: z.array(Row).default([]),
  llmUsage: z.array(Row).default([]),
  utterances: z.array(UtteranceSchema.refine((u) => Date.parse(u.endedAt) > Date.parse(u.startedAt))).optional(),
  liveEvents: z.array(LiveEventSchema).optional(),
  images: z.array(ImageUploadSchema.extend({ id: z.string().min(1), createdAt: z.string().optional() })).default([]),
  documentImages: z.array(z.object({ documentId: z.string().min(1), imageId: z.string().min(1) })).default([]),
});
export type CampaignTransfer = z.infer<typeof TransferSchema>;

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const num = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const jsonStr = (v: unknown, fallback: string): string => (v === undefined ? fallback : JSON.stringify(v));

export class TransferService {
  constructor(private db: BetterSQLite3Database) {}

  async exportWithAudio(campaignId: string, transcript: boolean, dir: string) {
    const data = this.export(campaignId, transcript);
    if (data) await addFileHashes(data.audioTracks, dir);
    return data;
  }

  // Экспорт кампании целиком. Ключ API нейросети НЕ выгружается — секреты не должны
  // утекать в файл; после импорта его нужно ввести заново.
  export(campaignId: string, transcript = false): CampaignTransfer | undefined {
    const campaign = this.db.select().from(campaigns).where(eq(campaigns.id, campaignId)).get();
    if (!campaign) return undefined;
    const docs = this.db.select().from(documents).where(eq(documents.campaignId, campaignId)).all();
    const convs = this.db.select().from(conversations).where(eq(conversations.campaignId, campaignId)).all();
    const convIds = convs.map((c) => c.id);
    const msgs = convIds.length
      ? this.db.select().from(messages).where(inArray(messages.conversationId, convIds)).all()
      : [];
    const props = this.db.select().from(proposals).where(eq(proposals.campaignId, campaignId)).all();
    const lnks = this.db.select().from(links).where(eq(links.campaignId, campaignId)).all();
    const usage = this.db.select().from(llmUsage).where(eq(llmUsage.campaignId, campaignId)).all();
    const media = this.db.select().from(images).where(eq(images.campaignId, campaignId)).all();
    const docMedia = docs.length
      ? this.db.select().from(documentImages).where(inArray(documentImages.documentId, docs.map((d) => d.id))).all()
      : [];
    const cover = media.find((image) => image.id === campaign.coverImageId);
    const sessions = docs.filter((d) => d.type === "session").map((d) => d.id);

    const llmSettings = PublicLlmSettingsSchema.omit({ hasApiKey: true }).parse(JSON.parse(campaign.llmSettings));
    if (!endpoint.safeParse(llmSettings.baseUrl).success) delete llmSettings.baseUrl;
    return {
      format: TRANSFER_FORMAT,
      ...(z.string().uuid().safeParse(campaign.systemId).success && campaign.systemId
        ? { systemDefinition: new GameSystemService(this.db).ready(campaign.systemId) } : {}),
      version: TRANSFER_VERSION,
      ...campaignAudio(this.db, campaignId),
      exportedAt: new Date().toISOString(),
      campaign: {
        name: campaign.name,
        system: campaign.system,
        systemId: campaign.systemId,
        description: campaign.description,
        realism: RealismSchema.parse(campaign.realism),
        llmProvider: LlmProviderSchema.parse(campaign.llmProvider),
        llmSettings,
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        cover: cover ? { id: cover.id, name: cover.name, mimeType: cover.mimeType as "image/png" | "image/jpeg" | "image/webp" } : null,
      },
      documents: docs.map((d) => ({ ...d, contentJson: JSON.parse(d.contentJson), fields: JSON.parse(d.fields) })),
      conversations: convs,
      messages: msgs.map((m) => {
        const meta = JSON.parse(m.meta);
        // Незавершённое предложение привязано к этой сессии и может содержать локальный путь.
        if (meta && typeof meta === "object") delete meta.imageReview;
        return { ...m, meta };
      }),
      proposals: props.map((p) => ({ ...p, fields: JSON.parse(p.fields) })),
      links: lnks,
      llmUsage: usage,
      images: media,
      documentImages: docMedia,
      ...(transcript ? {
        utterances: this.db.select().from(utterances).where(inArray(utterances.sessionId, sessions))
          .orderBy(utterances.startedAt).all().map((row) => UtteranceSchema.parse(row)),
        liveEvents: this.db.select().from(liveEvents).where(inArray(liveEvents.sessionId, sessions)).orderBy(liveEvents.at).all(),
      } : {}),
    };
  }

  async importWithAudio(raw: unknown, audio: AudioService) {
    const data = TransferSchema.parse(raw);
    const hashes = await localFileHashes(this.db, data.audioTracks, audio.dir);
    return this.restore(data, matchTracks(this.db, data.audioTracks, hashes, audio));
  }

  import(raw: unknown) {
    const data = TransferSchema.parse(raw);
    return this.restore(data, matchTracks(this.db, data.audioTracks, new Map()));
  }

  // Перевязываем id, чтобы импорт рядом с оригиналом не конфликтовал.
  private restore(data: CampaignTransfer, trackIds: Map<string, string>) {
    const now = new Date().toISOString();
    const campaignId = randomUUID();

    // Карты старый id → новый для документов и бесед.
    const docId = new Map<string, string>();
    for (const d of data.documents) docId.set(d.id, randomUUID());
    const convId = new Map<string, string>();
    const eventIds = new Map<string, string>();
    for (const c of data.conversations) convId.set(c.id, randomUUID());
    const imageRows = data.images.map((image) => ({
      id: randomUUID(), campaignId, ...validateImage(image), createdAt: image.createdAt ?? now, oldId: image.id,
    }));
    const imageByOldId = new Map(imageRows.map((image) => [image.oldId, image]));
    if (imageByOldId.size !== imageRows.length) throw new Error("Повторяются id изображений");
    const cover = data.campaign.cover ? imageByOldId.get(data.campaign.cover.id) : undefined;
    if (data.campaign.cover && !cover) throw new Error("Не найдено изображение обложки кампании");
    const mapDoc = (v: unknown): string | null => (typeof v === "string" ? docId.get(v) ?? null : null);

    const campaignRow = {
      id: campaignId,
      name: data.campaign.name,
      system: data.campaign.system ?? null,
      systemId: data.campaign.systemId && new GameSystemService(this.db).ready(data.campaign.systemId) ? data.campaign.systemId : null,
      description: data.campaign.description ?? null,
      realism: data.campaign.realism ?? "balanced",
      llmProvider: data.campaign.llmProvider ?? "cli",
      llmSettings: jsonStr(data.campaign.llmSettings, "{}"),
      createdAt: str(data.campaign.createdAt, now),
      updatedAt: data.campaign.updatedAt ?? data.campaign.createdAt ?? now,
      coverImageId: cover?.id ?? null,
    };

    return this.db.transaction((tx) => {
      const id = data.campaign.systemId;
      // Свою систему переносим под прежним UUID — к нему привязаны значения на листах.
      if (!campaignRow.systemId && id && z.string().uuid().safeParse(id).success && data.systemDefinition) {
        const inserted = tx.insert(gameSystems).values({
          id, definition: JSON.stringify(data.systemDefinition), createdAt: now, updatedAt: now,
        }).onConflictDoNothing().run();
        if (inserted.changes) campaignRow.systemId = id;
      }
      tx.insert(campaigns).values(campaignRow).run();
      for (const { oldId: _oldId, ...image } of imageRows) tx.insert(images).values(image).run();

      for (const d of data.documents) {
        // Ссылки на сессии в fields указывают на документы — перевязываем на новые id.
        const fields = { ...(d.fields as Record<string, unknown> | undefined ?? {}) };
        if ("prevSessionId" in fields) fields.prevSessionId = mapDoc(fields.prevSessionId) ?? undefined;
        if ("nextSessionId" in fields) fields.nextSessionId = mapDoc(fields.nextSessionId) ?? undefined;
        if (Array.isArray(fields.pins)) fields.pins = fields.pins.map(mapDoc).filter(Boolean);
        const combat = fields.combat;
        if (combat && typeof combat === "object" && "combatants" in combat && Array.isArray(combat.combatants)) {
          fields.combat = { ...combat, combatants: combat.combatants.map((c: unknown) =>
            c && typeof c === "object" && "documentId" in c ? { ...c, documentId: mapDoc(c.documentId) } : c) };
        }
        if ("avatarImageId" in fields) {
          const image = typeof fields.avatarImageId === "string" ? imageByOldId.get(fields.avatarImageId) : undefined;
          const attached = image && data.documentImages.some((ref) => ref.documentId === d.id && ref.imageId === image.oldId);
          if (attached) fields.avatarImageId = image.id;
          else delete fields.avatarImageId;
        }
        const row = {
          id: docId.get(d.id)!,
          campaignId,
          type: str(d.type, "note"),
          title: str(d.title, "(без названия)"),
          status: typeof d.status === "string" ? d.status : null,
          contentJson: jsonStr(d.contentJson, "null"),
          fields: JSON.stringify(fields),
          createdAt: str(d.createdAt, now),
          updatedAt: str(d.updatedAt, now),
        };
        tx.insert(documents).values(row).run();
        const body = proseMirrorToText(JSON.parse(row.contentJson));
        tx.run(sql`INSERT INTO documents_fts (doc_id, campaign_id, type, title, body) VALUES (${row.id}, ${campaignId}, ${row.type}, ${row.title}, ${body})`);
      }

      // Несколько копий файла могут совпасть с одним местным треком. Исключение имеет приоритет.
      const assignments = new Map<string, typeof audioLinks.$inferInsert>();
      for (const link of data.audioLinks) {
        const trackId = trackIds.get(link.trackId);
        const documentId = mapDoc(link.documentId);
        if (!trackId || (link.documentId !== null && !documentId)) continue;
        const key = trackId + "/" + (documentId ?? "");
        if (assignments.get(key)?.relation === "excluded") continue;
        assignments.set(key, { id: randomUUID(), campaignId, trackId, documentId, relation: link.relation });
      }
      for (const assignment of assignments.values()) tx.insert(audioLinks).values(assignment).run();

      const sessions = new Set(data.documents.filter((d) => d.type === "session").map((d) => d.id));
      function sessionId(id: string) {
        if (!sessions.has(id)) throw new Error("Не найдена сессия для расшифровки или события");
        return docId.get(id)!;
      }
      for (const u of data.utterances ?? []) {
        tx.insert(utterances).values({
          ...u, id: randomUUID(), sessionId: sessionId(u.sessionId), characterId: mapDoc(u.characterId),
          startedAt: new Date(u.startedAt).toISOString(), endedAt: new Date(u.endedAt).toISOString(),
        }).run();
      }
      for (const event of data.liveEvents ?? []) {
        const id = randomUUID();
        eventIds.set(event.id, id);
        tx.insert(liveEvents).values({ ...event, id, sessionId: sessionId(event.sessionId) }).run();
      }

      for (const c of data.conversations) {
        tx.insert(conversations).values({
          id: convId.get(c.id)!,
          campaignId,
          documentId: mapDoc(c.documentId),
          createdAt: str(c.createdAt, now),
        }).run();
      }

      for (const item of data.documentImages) {
        const documentId = mapDoc(item.documentId);
        const image = imageByOldId.get(item.imageId);
        if (!documentId || !image) throw new Error("Не найдена привязка изображения");
        tx.insert(documentImages).values({ documentId, imageId: image.id }).onConflictDoNothing().run();
      }

      for (const m of data.messages) {
        const cid = typeof m.conversationId === "string" ? convId.get(m.conversationId) : undefined;
        if (!cid) continue; // сообщение осиротевшей беседы — пропускаем
        const meta = m.meta && typeof m.meta === "object" && !Array.isArray(m.meta) ? { ...m.meta as Record<string, unknown> } : {};
        delete meta.imageReview;
        if ("actorId" in meta) meta.actorId = mapDoc(meta.actorId) ?? undefined;
        if (meta.table && typeof meta.table === "object" && "documents" in meta.table && Array.isArray(meta.table.documents)) {
          meta.table = { ...meta.table, documents: meta.table.documents.map(mapDoc).filter(Boolean).slice(0, 20) };
        }
        if (meta.images !== undefined) {
          const refs = z.array(ImageAttachmentSchema).max(MAX_MESSAGE_IMAGES).parse(meta.images);
          meta.images = refs.map((ref) => {
            const image = imageByOldId.get(ref.id);
            if (!image) throw new Error("Не найдено изображение сообщения");
            return { id: image.id, name: image.name, mimeType: image.mimeType };
          });
        }
        if (meta.imageAttachments !== undefined) {
          meta.imageAttachments = z.array(WorkshopImageAttachmentResultSchema).max(50).parse(meta.imageAttachments).flatMap((result) => {
            const documentId = mapDoc(result.documentId);
            if (!documentId) return []; // карточка могла быть удалена после прикрепления
            const image = result.image ? imageByOldId.get(result.image.id) : undefined;
            if (result.image && !image) throw new Error("Не найдено прикреплённое изображение мастерской");
            return [{ ...result, documentId, ...(image ? { image: { id: image.id, name: image.name, mimeType: image.mimeType } } : {}) }];
          });
        }
        const messageId = randomUUID();
        eventIds.set(m.id, messageId);
        tx.insert(messages).values({
          id: messageId,
          conversationId: cid,
          role: str(m.role, "user"),
          content: str(m.content),
          meta: JSON.stringify(meta),
          createdAt: str(m.createdAt, now),
        }).run();
      }

      for (const p of data.proposals) {
        const cid = typeof p.conversationId === "string" ? convId.get(p.conversationId) : undefined;
        if (!cid) continue;
        const binding = z.object({ proposalTarget: ProposalTargetSchema }).safeParse(p.fields);
        if (p.action === "update" && binding.success) {
          const target = binding.data.proposalTarget;
          target.documentId = mapDoc(target.documentId) ?? randomUUID();
          if (target.review) {
            target.review.sessionId = mapDoc(target.review.sessionId) ?? randomUUID();
            for (const change of target.review.changes) {
              for (const event of change.events) event.id = eventIds.get(event.id) ?? event.id;
            }
          }
          p.fields = binding.data;
        }
        tx.insert(proposals).values({
          id: randomUUID(),
          campaignId,
          conversationId: cid,
          type: str(p.type, "note"),
          title: str(p.title, "(без названия)"),
          content: str(p.content),
          fields: jsonStr(p.fields, "{}"),
          action: str(p.action, "create"),
          status: str(p.status, "pending"),
          createdAt: str(p.createdAt, now),
        }).run();
      }

      for (const l of data.links) {
        const from = mapDoc(l.fromDocId);
        const to = mapDoc(l.toDocId);
        if (!from || !to) continue; // связь на несуществующий документ
        tx.insert(links).values({ id: randomUUID(), campaignId, fromDocId: from, toDocId: to, kind: str(l.kind, "упоминает") }).run();
      }

      for (const u of data.llmUsage) {
        tx.insert(llmUsage).values({
          id: randomUUID(),
          campaignId,
          feature: str(u.feature, "other"),
          model: typeof u.model === "string" ? u.model : null,
          promptTokens: num(u.promptTokens),
          completionTokens: num(u.completionTokens),
          estimated: num(u.estimated) === 1 || u.estimated === true ? 1 : 0,
          provider: typeof u.provider === "string" ? u.provider : null,
          durationMs: typeof u.durationMs === "number" ? u.durationMs : null,
          createdAt: str(u.createdAt, now),
        }).run();
      }
      repairImageNames(tx, campaignId);
      const campaign = CampaignSchema.parse(new CampaignService(tx).get(campaignId));
      return { ...campaign, missingAudio: data.audioTracks.length - trackIds.size };
    });
  }
}
