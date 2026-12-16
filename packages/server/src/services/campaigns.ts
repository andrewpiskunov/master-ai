import { llmOrigin, readSheet, sheetTransfer, withSheet, type SheetPreview } from "@master-ai/shared";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { Campaign, CampaignPatch, ImageAttachment, LlmProviderKind, LlmSettings, NewCampaign } from "@master-ai/shared";
import { campaigns, documents, images, links, proposals, conversations, messages } from "../db/schema.js";
import { DocumentConflictError, DocumentService } from "./documents.js";
import { GameSystemService } from "./game-systems.js";

export class InvalidSystemError extends Error {}

type CampaignRow = typeof campaigns.$inferSelect;

// Полные настройки нейросети с ключом — только для обращений к провайдеру.
export interface CampaignLlmConfig {
  llmProvider: LlmProviderKind;
  llmSettings: LlmSettings;
}

// llm_settings хранится JSON-строкой — наружу отдаём распарсенный объект без ключа.
function toCampaign(row: CampaignRow, cover: ImageAttachment | null = null, updatedAt = row.updatedAt): Campaign {
  const { coverImageId: _coverImageId, ...campaign } = row;
  const { apiKey, ...llmSettings } = JSON.parse(row.llmSettings) as LlmSettings;
  return { ...campaign, cover, updatedAt, llmSettings: { ...llmSettings, ...(apiKey?.trim() ? { hasApiKey: true } : {}) } } as Campaign;
}

export class CampaignService {
  constructor(private db: BetterSQLite3Database, readonly systems = new GameSystemService(db)) {}

  private selectSystem(systemId: string | null, system: string | null) {
    if (systemId === null) return { systemId, system };
    const definition = this.systems.ready(systemId);
    if (!definition) throw new InvalidSystemError("Система недоступна. Выберите другую систему или снимите выбор.");
    return { systemId, system: system?.trim() ? system : definition.meta.name };
  }

  create(input: NewCampaign): Campaign {
    const now = new Date().toISOString();
    const row: CampaignRow = {
      id: randomUUID(),
      name: input.name,
      ...this.selectSystem(input.systemId ?? null, input.system ?? null),
      description: input.description ?? null,
      realism: input.realism ?? "balanced",
      llmProvider: "cli",
      llmSettings: "{}",
      createdAt: now,
      updatedAt: now,
      coverImageId: null,
    };
    this.db.insert(campaigns).values(row).run();
    return toCampaign(row);
  }

  list(): Campaign[] {
    return this.read();
  }

  get(id: string): Campaign | undefined {
    return this.read(id)[0];
  }

  llmConfig(id: string): CampaignLlmConfig | undefined {
    const row = this.db.select({ llmProvider: campaigns.llmProvider, llmSettings: campaigns.llmSettings })
      .from(campaigns).where(eq(campaigns.id, id)).get();
    return row && { llmProvider: row.llmProvider as LlmProviderKind, llmSettings: JSON.parse(row.llmSettings) as LlmSettings };
  }

  // Обложка — только явный выбор мастера. Список получает метаданные медиа и
  // максимальную дату документов одним запросом, без чтения их текста или байтов.
  private read(id?: string): Campaign[] {
    const activity = this.db.select({
      campaignId: documents.campaignId,
      updatedAt: sql<string>`max(${documents.updatedAt})`.as("latest_document_update"),
    }).from(documents).groupBy(documents.campaignId).as("document_activity");
    const rows = this.db.select({
      campaign: campaigns,
      cover: { id: images.id, name: images.name, mimeType: images.mimeType },
      updatedAt: sql<string>`max(${campaigns.updatedAt}, coalesce(${activity.updatedAt}, ${campaigns.updatedAt}))`,
    }).from(campaigns)
      .leftJoin(images, and(eq(images.id, campaigns.coverImageId), eq(images.campaignId, campaigns.id)))
      .leftJoin(activity, eq(activity.campaignId, campaigns.id))
      .where(id === undefined ? undefined : eq(campaigns.id, id)).all();
    return rows.map((row) => toCampaign(row.campaign, row.cover as ImageAttachment | null, row.updatedAt));
  }

  sheetPreview(id: string, sourceId: string, targetId: string): SheetPreview {
    return this.planTransfer(id, sourceId, targetId).preview;
  }

  private planTransfer(id: string, sourceId: string, targetId: string) {
    if (this.get(id)?.systemId !== sourceId) throw new DocumentConflictError("Система изменилась. Обновите страницу.");
    const source = this.systems.ready(sourceId);
    const target = this.systems.ready(targetId);
    if (!source || !target || sourceId === targetId) throw new InvalidSystemError("Проверьте выбранные системы.");
    const rows = this.db.select({
      id: documents.id, title: documents.title, type: documents.type, fields: documents.fields, updatedAt: documents.updatedAt,
    }).from(documents).where(and(eq(documents.campaignId, id), inArray(documents.type, ["pc", "npc"]))).all();
    const changes = new Map<string, { updatedAt: string; fields: Record<string, unknown> }>();
    const cards = rows.flatMap(({ id, type, title, fields: raw, updatedAt }) => {
      const fields = JSON.parse(raw);
      if (!Object.keys(readSheet(fields, sourceId)).length) return [];
      const { pairs, skipped, values } = sheetTransfer({ type, fields },
        { id: sourceId, definition: source }, { id: targetId, definition: target });
      if (pairs.length) changes.set(id, { updatedAt, fields: withSheet(fields, targetId, values) });
      return [{ id, title, updatedAt, pairs, skipped }];
    });
    const revision = createHash("sha256").update(JSON.stringify([sourceId, targetId, source, target, cards])).digest("hex");
    return { preview: { sourceId, targetId, revision, cards }, changes };
  }

  update(id: string, patch: CampaignPatch): Campaign | undefined {
    if (patch.sheetTransfer) {
      const { sheetTransfer: transfer, ...changes } = patch;
      const targetId = changes.systemId;
      if (!targetId) throw new InvalidSystemError("Выберите новую систему.");
      return this.db.transaction(() => {
        const { sourceId, revision, selected } = transfer;
        const plan = this.planTransfer(id, sourceId, targetId);
        if (revision !== plan.preview.revision || selected.some((key) => !plan.changes.has(key))) {
          throw new DocumentConflictError("Листы изменились. Выберите систему заново и проверьте перенос.");
        }
        const docs = new DocumentService(this.db);
        for (const key of new Set(selected)) {
          const { fields, updatedAt } = plan.changes.get(key)!;
          docs.update(key, { fields }, updatedAt);
        }
        return this.update(id, changes);
      });
    }
    const campaign = this.get(id);
    if (!campaign) return undefined;
    const updates: Partial<CampaignRow> = {};
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.systemId !== undefined) {
      Object.assign(updates, this.selectSystem(patch.systemId, patch.system === undefined ? campaign.system : patch.system));
    } else if (patch.system !== undefined) updates.system = patch.system;
    if (patch.description !== undefined) updates.description = patch.description;
    if (patch.realism !== undefined) updates.realism = patch.realism;
    if (patch.llmProvider !== undefined) updates.llmProvider = patch.llmProvider;
    if (patch.llmSettings !== undefined) {
      const previous = this.llmConfig(id)?.llmSettings;
      const origin = llmOrigin(patch.llmSettings.baseUrl);
      const keepKey = origin && origin === llmOrigin(previous?.baseUrl);
      const { apiKey = keepKey ? previous?.apiKey : undefined, ...settings } = patch.llmSettings;
      updates.llmSettings = JSON.stringify({ ...settings, ...(apiKey?.trim() ? { apiKey: apiKey.trim() } : {}) });
    }
    if (Object.keys(updates).length) {
      updates.updatedAt = new Date().toISOString();
      this.db.update(campaigns).set(updates).where(eq(campaigns.id, id)).run();
    }
    return this.get(id);
  }

  // Удаляет кампанию и весь связанный контент (документы, связи, предложения,
  // беседа, сообщения, FTS-индекс) в одной транзакции.
  delete(id: string): boolean {
    if (!this.get(id)) return false;
    this.db.transaction(() => {
      const convIds = this.db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.campaignId, id))
        .all()
        .map((c) => c.id);
      if (convIds.length) {
        this.db.delete(messages).where(inArray(messages.conversationId, convIds)).run();
      }
      this.db.delete(conversations).where(eq(conversations.campaignId, id)).run();
      this.db.delete(proposals).where(eq(proposals.campaignId, id)).run();
      this.db.delete(links).where(eq(links.campaignId, id)).run();
      this.db.run(sql`DELETE FROM document_images WHERE document_id IN (SELECT id FROM documents WHERE campaign_id = ${id}) OR image_id IN (SELECT id FROM images WHERE campaign_id = ${id})`);
      this.db.delete(images).where(eq(images.campaignId, id)).run();
      this.db.delete(documents).where(eq(documents.campaignId, id)).run();
      this.db.run(sql`DELETE FROM documents_fts WHERE campaign_id = ${id}`);
      this.db.delete(campaigns).where(eq(campaigns.id, id)).run();
    });
    return true;
  }
}
