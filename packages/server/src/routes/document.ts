import { isDeepStrictEqual } from "node:util";
import type { FastifyInstance } from "fastify";
import { DOCUMENT_TYPES, NewDocumentSchema, combatSheetFields, getDocumentType, parseCombat, readSheet } from "@master-ai/shared";
import { z } from "zod";
import { DocumentConflictError } from "../services/documents.js";
import type { RouteDependencies, IdParams } from "./dependencies.js";

const fields = z.object({
  sheet: z.record(z.record(z.union([z.number().finite(), z.string(), z.boolean()]))).nullable().optional(),
}).catchall(z.unknown());

const DocumentPatchSchema = z.object({
  type: z.string().optional(),
  title: z.string().min(1).optional(),
  status: z.string().nullable().optional(),
  contentJson: z.unknown().optional(),
  fields: fields.optional(),
  expectedUpdatedAt: z.string().optional(),
  expectedFields: fields.optional(),
  expectedSystemId: z.string().min(1).max(100).optional(),
  combatSource: z.object({ sessionId: z.string().min(1), combatantId: z.string().min(1) }).strict().optional(),
});


export function registerDocumentRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "campaignsSvc" | "documentsSvc">): void {
  const { campaignsSvc, documentsSvc } = deps;
  app.get("/api/document-types", () => DOCUMENT_TYPES);

  app.get<IdParams>("/api/campaigns/:id/documents", (req) => {
    const { id } = req.params;
    return documentsSvc.listByCampaign(id);
  });

  app.post("/api/documents", (req, reply) => {
    const parsed = NewDocumentSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });

    const typeDef = getDocumentType(parsed.data.type);
    if (!typeDef) return reply.code(400).send({ error: `unknown document type: ${parsed.data.type}` });

    const status = parsed.data.status;
    if (status != null && !typeDef.statuses.includes(status)) {
      return reply.code(400).send({ error: `invalid status "${status}" for type "${parsed.data.type}"` });
    }

    const campaign = campaignsSvc.get(parsed.data.campaignId);
    if (!campaign) return reply.code(404).send({ error: "campaign not found" });

    return reply.code(201).send(documentsSvc.create(parsed.data));
  });

  app.get<IdParams>("/api/documents/:id", (req, reply) => {
    const { id } = req.params;
    const doc = documentsSvc.get(id);
    if (!doc) return reply.code(404).send({ error: "not found" });
    return doc;
  });

  app.delete<IdParams>("/api/documents/:id", (req, reply) => {
    const { id } = req.params;
    if (!documentsSvc.delete(id)) return reply.code(404).send({ error: "документ не найден" });
    return reply.code(204).send();
  });

  app.patch<IdParams>("/api/documents/:id", (req, reply) => {
    const params = z.object({ id: z.string().min(1) }).safeParse(req.params);
    const parsed = DocumentPatchSchema.safeParse(req.body);
    if (!params.success || !parsed.success) return reply.code(400).send({ error: "Проверьте значения полей и версию документа." });

    const { id } = params.data;
    const existing = documentsSvc.get(id);
    if (!existing) return reply.code(404).send({ error: "not found" });

    // Новый тип (если меняется) должен быть известным.
    if (parsed.data.type != null && !getDocumentType(parsed.data.type)) {
      return reply.code(400).send({ error: `unknown document type: ${parsed.data.type}` });
    }
    const effectiveType = parsed.data.type ?? existing.type;
    const typeDef = getDocumentType(effectiveType);

    const { expectedUpdatedAt, expectedFields, expectedSystemId, combatSource, ...patch } = parsed.data;
    const protectedFields = patch.fields && ("combat" in patch.fields || "sheet" in patch.fields || "pins" in patch.fields);
    if ((expectedFields || expectedSystemId || protectedFields) && (expectedUpdatedAt === undefined || !patch.fields)) {
      return reply.code(400).send({ error: "Проверьте поля и версию документа." });
    }
    if (patch.fields?.sheet !== undefined && (!expectedSystemId ||
        Object.keys(patch.fields.sheet ?? {}).some((key) => key !== expectedSystemId))) {
      return reply.code(400).send({ error: "Укажите только лист текущей системы. Обновите страницу." });
    }
    if (combatSource) {
      if (!expectedSystemId || !patch.fields?.sheet || expectedFields) {
        return reply.code(400).send({ error: "Укажите лист, систему и версию карточки." });
      }
      const session = documentsSvc.get(combatSource.sessionId);
      const definition = campaignsSvc.systems.ready(expectedSystemId);
      const system = definition && { id: expectedSystemId, definition };
      const participant = session?.type === "session" && session.campaignId === existing.campaignId &&
        parseCombat(session.fields.combat, system).combatants.find((c) => c.id === combatSource.combatantId);
      const result = participant && system && combatSheetFields(existing, participant, system);
      if (!result || !isDeepStrictEqual(readSheet(result, expectedSystemId), readSheet(patch.fields, expectedSystemId))) {
        return reply.code(409).send({ error: "Бой или лист изменился. Обновите данные и проверьте шкалы." });
      }
    }
    if (patch.status != null) {
      if (typeDef && !typeDef.statuses.includes(patch.status)) {
        return reply.code(400).send({ error: `invalid status "${patch.status}" for type "${effectiveType}"` });
      }
    } else if (parsed.data.type != null && existing.status != null && typeDef && !typeDef.statuses.includes(existing.status)) {
      // Тип сменился, а прежний статус не подходит новому типу — сбрасываем.
      patch.status = null;
    }

    try {
      const updated = documentsSvc.update(id, patch, expectedUpdatedAt, expectedFields, expectedSystemId);
      if (!updated) return reply.code(404).send({ error: "not found" });
      return updated;
    } catch (error) {
      if (error instanceof DocumentConflictError) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });

}
