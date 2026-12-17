import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ImageIdsSchema } from "@master-ai/shared";
import type { RouteDependencies, IdParams } from "./dependencies.js";

const NewMessageSchema = z.object({ role: z.enum(["user", "assistant"]), content: z.string(), imageIds: ImageIdsSchema.optional(), journal: z.boolean().optional() })
  .refine((body) => !body.journal || (body.role === "user" && !body.imageIds?.length && body.content.length <= 160),
    { message: "Для журнала нужен только заголовок до 160 символов." })
  .refine((body) => body.content.trim().length > 0 || (body.imageIds?.length ?? 0) > 0, { message: "Напишите сообщение или прикрепите изображение" });
const MessageMetaPatchSchema = z.object({
  log: z.object({ title: z.string().min(1), important: z.boolean() }).optional(),
});

export function registerConversationRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "documentsSvc" | "conversationsSvc" | "mediaSvc" | "liveSvc" | "directorSvc" | "suggestionActions">): void {
  const { documentsSvc, conversationsSvc, mediaSvc, liveSvc, directorSvc, suggestionActions } = deps;
  app.get("/api/campaigns/:id/conversation", (req) => {
    const { id } = req.params as { id: string };
    const conv = conversationsSvc.getOrCreateForCampaign(id);
    return conversationsSvc.listMessages(conv.id);
  });

  app.get<IdParams>("/api/documents/:id/conversation", (req, reply) => {
    const { id } = req.params;
    const doc = documentsSvc.get(id);
    if (!doc) return reply.code(404).send({ error: "документ не найден" });
    const conv = conversationsSvc.getOrCreateForDocument(doc.campaignId, id);
    return conversationsSvc.listMessages(conv.id);
  });

  // Очистка беседы ассистента документа («Очистить беседу» в помощнике).
  app.delete<IdParams>("/api/documents/:id/conversation", (req, reply) => {
    const { id } = req.params;
    const doc = documentsSvc.get(id);
    if (!doc) return reply.code(404).send({ error: "документ не найден" });
    conversationsSvc.clearForDocument(id);
    return reply.code(204).send();
  });

  app.post<IdParams>("/api/documents/:id/conversation/messages", (req, reply) => {
    const params = z.object({ id: z.string().min(1) }).safeParse(req.params);
    const parsed = NewMessageSchema.safeParse(req.body);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес документа." });
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0].message });
    const { id } = params.data;
    const doc = documentsSvc.get(id);
    if (!doc) return reply.code(404).send({ error: "документ не найден" });
    const images = mediaSvc.getForCampaign(doc.campaignId, parsed.data.imageIds ?? []);
    const conv = conversationsSvc.getOrCreateForDocument(doc.campaignId, id);
    const meta = parsed.data.journal ? { log: { title: parsed.data.content.trim(), important: false } }
      : images.length ? { images } : undefined;
    const saved = conversationsSvc.addMessage(conv.id, parsed.data.role, parsed.data.journal ? parsed.data.content.trim() : parsed.data.content, meta);
    if (parsed.data.journal && doc.type === "session") {
      const table = liveSvc.observeMessage(doc, saved, saved.content);
      suggestionActions.automate(doc, directorSvc.heard(doc, { id: saved.id, text: saved.content, at: saved.createdAt, source: "journal" }, table).fresh);
      return reply.code(201).send(conversationsSvc.updateMessageMeta(saved.id, { table }));
    }
    return reply.code(201).send(saved);
  });

  // Точечное обновление меты сообщения — переключение важности записи лога в режиме игры.
  app.patch("/api/messages/:id/meta", (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = MessageMetaPatchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });
    const updated = conversationsSvc.updateMessageMeta(id, parsed.data);
    if (!updated) return reply.code(404).send({ error: "сообщение не найдено" });
    return updated;
  });

}
