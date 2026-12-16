import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { readSheet, withSheet, type Document, type ImageAttachment, type NewDocument } from "@master-ai/shared";
import { campaigns, documentImages, documents, images, links } from "../db/schema.js";
import { textToDoc } from "./proposals.js";
import { proseMirrorToText } from "./prosemirror-text.js";

type DocumentRow = typeof documents.$inferSelect;

export class DocumentConflictError extends Error {
  constructor(message = "Документ изменён. Откройте сравнение заново.") { super(message); }
}

// updatedAt служит версией для условного сохранения, включая несколько правок
// за одну миллисекунду и перевод системных часов назад.
export function nextDocumentUpdatedAt(previous: string): string {
  const previousTime = Date.parse(previous);
  const now = Date.now();
  return new Date(Number.isFinite(previousTime) ? Math.max(now, previousTime + 1) : now).toISOString();
}

function toDocument(row: DocumentRow): Document {
  return {
    ...row,
    contentJson: JSON.parse(row.contentJson),
    fields: JSON.parse(row.fields),
    avatar: null,
  };
}

export class DocumentService {
  constructor(private db: BetterSQLite3Database) {}

  // Read only metadata in one query for the whole list. Avatar pointers in freeform
  // fields are trusted only when the image belongs to this document's gallery/campaign.
  private withAvatars(rows: DocumentRow[]): Document[] {
    if (!rows.length) return [];
    const gallery = this.db.select({ documentId: documentImages.documentId, id: images.id, name: images.name, mimeType: images.mimeType })
      .from(documentImages).innerJoin(documents, eq(documents.id, documentImages.documentId))
      .innerJoin(images, and(eq(images.id, documentImages.imageId), eq(images.campaignId, documents.campaignId)))
      .where(inArray(documentImages.documentId, rows.map((row) => row.id)))
      .orderBy(asc(images.createdAt), asc(images.id)).all();
    const byDocument = new Map<string, ImageAttachment[]>();
    for (const { documentId, ...image } of gallery) {
      const attached = byDocument.get(documentId) ?? [];
      attached.push(image as ImageAttachment);
      byDocument.set(documentId, attached);
    }
    return rows.map((row) => {
      const doc = toDocument(row);
      const attached = byDocument.get(doc.id) ?? [];
      doc.avatar = attached.find((image) => image.id === doc.fields.avatarImageId) ?? attached[0] ?? null;
      return doc;
    });
  }

  private indexFts(row: { id: string; campaignId: string; type: string; title: string; contentJson: string }): void {
    const body = proseMirrorToText(JSON.parse(row.contentJson));
    this.db.run(sql`DELETE FROM documents_fts WHERE doc_id = ${row.id}`);
    this.db.run(
      sql`INSERT INTO documents_fts (doc_id, campaign_id, type, title, body) VALUES (${row.id}, ${row.campaignId}, ${row.type}, ${row.title}, ${body})`,
    );
  }

  create(input: NewDocument): Document {
    const now = new Date().toISOString();
    const row: DocumentRow = {
      id: randomUUID(),
      campaignId: input.campaignId,
      type: input.type,
      title: input.title,
      status: input.status ?? null,
      contentJson: JSON.stringify(input.contentJson ?? null),
      fields: JSON.stringify(input.fields ?? {}),
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(documents).values(row).run();
    this.indexFts(row);
    return toDocument(row);
  }

  listByCampaign(campaignId: string): Document[] {
    const rows = this.db
      .select()
      .from(documents)
      .where(eq(documents.campaignId, campaignId))
      .all();
    return this.withAvatars(rows);
  }

  get(id: string): Document | undefined {
    const row = this.db
      .select()
      .from(documents)
      .where(eq(documents.id, id))
      .get();
    return row ? this.withAvatars([row])[0] : undefined;
  }

  nextSession(session: Document) {
    const id = session.fields.nextSessionId;
    const next = typeof id === "string" ? this.get(id) : undefined;
    return next?.type === "session" && next.campaignId === session.campaignId ? next : undefined;
  }

  finishSession(original: Document, { summary, seed }: { summary: string; seed: string }) {
    return this.db.transaction(() => {
      const id = original.id;
      const session = this.get(id);
      if (session?.type !== "session" || session.campaignId !== original.campaignId ||
        !this.db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, original.campaignId)).get()) return;
      const existing = this.nextSession(session);
      if (existing) return existing;
      if (session.fields.summary !== original.fields.summary && typeof session.fields.summary === "string") {
        summary = session.fields.summary;
      }
      // Номер следующей сессии — максимум по всем сессиям кампании: поле sessionNumber,
      // а для сессий без него (созданных ИИ/вручную) — число из названия «Сессия N…».
      const sessionNum = (d: { title: string; fields?: Record<string, unknown> }): number => {
        if (typeof d.fields?.sessionNumber === "number") return d.fields.sessionNumber;
        const m = /^сессия\s+(\d+)/i.exec(d.title.trim());
        return m ? Number(m[1]) : 0;
      };
      const sessions = this.listByCampaign(session.campaignId).filter((d) => d.type === "session");
      // Сессии без номера (авторские названия вроде «Испытание Шпигельгрунда») дают 0 —
      // страхуемся количеством сессий, чтобы следующая после такой не стала «Сессией 1».
      const nextNum = Math.max(sessions.length, ...sessions.map(sessionNum)) + 1;
      const md = [
        "## Цель сессии", "",
        "## Что было в прошлый раз", summary || "",
        "## Запланированные моменты", seed || "",
        "## NPC и локации", "",
        "## Заметки и что доделать", "",
      ].join("\n");

      const created = this.create({
        campaignId: session.campaignId,
        type: "session",
        title: `Сессия ${nextNum}`,
        contentJson: textToDoc(md),
        fields: { sessionNumber: nextNum, prevSessionId: id },
      });
      this.update(id, { status: "played", fields: { summary, nextSessionId: created.id } }, session.updatedAt);
      return created;
    });
  }

  update(
    id: string,
    patch: Partial<Pick<Document, "type" | "title" | "status" | "contentJson" | "fields">>,
    expectedUpdatedAt?: string,
    expectedFields?: Document["fields"],
    expectedSystemId?: string,
  ): Document | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    if (expectedSystemId !== undefined) {
      const campaign = this.db.select({ systemId: campaigns.systemId }).from(campaigns).where(eq(campaigns.id, existing.campaignId)).get();
      if (campaign?.systemId !== expectedSystemId) throw new DocumentConflictError("Система кампании изменилась. Обновите страницу и проверьте лист.");
    }
    let patchedFields = patch.fields;
    if (expectedSystemId && patchedFields?.sheet !== undefined) {
      const original = readSheet(existing.fields, expectedSystemId);
      const current = { ...original };
      const incoming = readSheet(patchedFields, expectedSystemId);
      if (expectedFields) {
        const base = readSheet(expectedFields, expectedSystemId);
        for (const key of new Set([...Object.keys(base), ...Object.keys(incoming)])) {
          if (base[key] === incoming[key]) continue;
          // Значение шкалы и её предел нельзя объединять независимо.
          const pair = key.endsWith("_max") ? key.slice(0, -4) : key + "_max";
          if (original[key] !== base[key] || original[pair] !== base[pair]) throw new DocumentConflictError();
          if (incoming[key] === undefined) delete current[key];
          else current[key] = incoming[key];
        }
      }
      const merged = withSheet(existing.fields, expectedSystemId, expectedFields ? current : incoming);
      patchedFields = { ...patchedFields, sheet: merged.sheet ?? null };
    }
    // Версия могла измениться из-за независимой правки. Сравниваем только ключи, которые мастер видел и меняет.
    if (expectedFields && patch.fields && expectedUpdatedAt !== undefined) {
      for (const key of Object.keys(patch.fields)) {
        if (key === "sheet" && expectedSystemId) continue;
        if (!isDeepStrictEqual(existing.fields[key], expectedFields[key])) throw new DocumentConflictError();
      }
      if (Object.keys(patch).every((key) => key === "fields")) expectedUpdatedAt = existing.updatedAt;
    }
    if (expectedUpdatedAt !== undefined && existing.updatedAt !== expectedUpdatedAt) throw new DocumentConflictError();
    // Аватар меняется только через отдельный маршрут.
    if (patchedFields !== undefined) {
      patchedFields = { ...existing.fields, ...patchedFields };
      if (patchedFields.sheet === null) delete patchedFields.sheet;
      delete patchedFields.avatarImageId;
      if (typeof existing.fields.avatarImageId === "string") patchedFields.avatarImageId = existing.fields.avatarImageId;
      // Отложенное сохранение листа может прийти уже после автосохранения текста.
      if (typeof existing.fields.contentUpdatedAt === "string") patchedFields.contentUpdatedAt = existing.fields.contentUpdatedAt;
    }
    const updates: Partial<DocumentRow> = { updatedAt: nextDocumentUpdatedAt(existing.updatedAt) };
    if (patch.type !== undefined) updates.type = patch.type;
    if (patch.title !== undefined) updates.title = patch.title;
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.contentJson !== undefined) {
      updates.contentJson = JSON.stringify(patch.contentJson);
      // Отметка времени изменения именно контента (fields.contentUpdatedAt) — по ней
      // помощник «старит» свои предложения; правки статусов/тегов её не трогают.
      const contentChanged = updates.contentJson !== JSON.stringify(existing.contentJson);
      const baseFields = patchedFields ?? existing.fields;
      updates.fields = JSON.stringify(contentChanged ? { ...baseFields, contentUpdatedAt: updates.updatedAt } : baseFields);
    } else if (patchedFields !== undefined) {
      updates.fields = JSON.stringify(patchedFields);
    }
    const result = this.db.update(documents).set(updates).where(expectedUpdatedAt === undefined
      ? eq(documents.id, id)
      : and(eq(documents.id, id), eq(documents.updatedAt, expectedUpdatedAt))).run();
    if (!result.changes) {
      if (expectedUpdatedAt !== undefined && this.get(id)) throw new DocumentConflictError();
      return undefined;
    }
    const updated = this.get(id);
    if (updated && (patch.type !== undefined || patch.title !== undefined || patch.contentJson !== undefined)) {
      this.indexFts({
        id: updated.id,
        campaignId: updated.campaignId,
        type: updated.type,
        title: updated.title,
        contentJson: JSON.stringify(updated.contentJson),
      });
    }
    return updated;
  }

  // Удаляет документ вместе с его связями, беседой ассистента и записью в полнотекстовом индексе.
  delete(id: string): boolean {
    if (!this.get(id)) return false;
    this.db.transaction(() => {
      this.db.run(sql`DELETE FROM documents_fts WHERE doc_id = ${id}`);
      this.db.delete(links).where(or(eq(links.fromDocId, id), eq(links.toDocId, id))).run();
      this.db.run(sql`DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE document_id = ${id})`);
      this.db.run(sql`DELETE FROM conversations WHERE document_id = ${id}`);
      this.db.delete(documentImages).where(eq(documentImages.documentId, id)).run();
      this.db.delete(documents).where(eq(documents.id, id)).run();
    });
    return true;
  }
}
