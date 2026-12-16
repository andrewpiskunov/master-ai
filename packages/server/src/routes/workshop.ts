import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ImageIdsSchema, WorkshopImageRequestsSchema, type Document } from "@master-ai/shared";
import { AssistantJobService } from "../services/assistant-jobs.js";
import { ProposalConflict } from "../services/proposals.js";
import type { RouteDependencies, IdParams } from "./dependencies.js";

const BrainstormBodySchema = z.object({ message: z.string(), imageIds: ImageIdsSchema.optional() })
  .refine((body) => body.message.trim().length > 0 || (body.imageIds?.length ?? 0) > 0, { message: "Напишите сообщение или прикрепите изображение" });

const reviewId = z.string().min(1).max(100);
const selection = z.object({
  eventIds: z.array(reviewId).min(1).max(500),
  utteranceIds: z.array(reviewId).max(100).default([]),
  signature: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export function registerWorkshopRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "campaignsSvc" | "documentsSvc" | "brainstormSvc" | "mediaSvc" | "workshopImagesSvc" | "conversationsSvc">): void {
  const { campaignsSvc, documentsSvc, brainstormSvc, mediaSvc, workshopImagesSvc, conversationsSvc } = deps;
  const workshopJobs = new AssistantJobService(); // фоновые генерации мастерской (ключ — id кампании)
  const synchronousJobs = new Set<string>();
  const generating = (id: string) => workshopJobs.status(id).running || synchronousJobs.has(id);
  app.addHook("onClose", () => workshopJobs.stopAll());

  app.post("/api/campaigns/:id/brainstorm", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = BrainstormBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });
    if (!campaignsSvc.get(id)) return reply.code(404).send({ error: "кампания не найдена" });
    if (generating(id)) return reply.code(409).send({ error: "Генерация мастерской уже идёт" });
    const images = mediaSvc.getForCampaign(id, parsed.data.imageIds ?? []);
    synchronousJobs.add(id);
    try { return await brainstormSvc.respond(id, parsed.data.message, images); }
    finally { synchronousJobs.delete(id); }
  });

  // Генерация мастерской фоновой задачей на сервере (как у помощника документа):
  // навигация и закрытие вкладки её не прерывают, клиент опрашивает статус.
  app.post("/api/campaigns/:id/brainstorm/start", (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = BrainstormBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });
    if (!campaignsSvc.get(id)) return reply.code(404).send({ error: "кампания не найдена" });
    if (generating(id)) return reply.code(409).send({ error: "Генерация мастерской уже идёт" });
    const images = mediaSvc.getForCampaign(id, parsed.data.imageIds ?? []);
    const abort = new AbortController();
    const { conversationId, stream, snapshot } = brainstormSvc.prepareRespond(id, parsed.data.message, abort.signal, images);
    workshopJobs.start(id, stream, async (full) => {
      // Пока шла генерация, кампанию могли удалить — не создаём «висячие» записи.
      if (campaignsSvc.get(id)) await brainstormSvc.finishRespond(id, conversationId, full, abort.signal, snapshot);
    }, abort);
    return reply.code(202).send({ started: true });
  });

  app.get("/api/campaigns/:id/brainstorm/status", (req) => workshopJobs.status((req.params as { id: string }).id));

  app.post("/api/campaigns/:id/brainstorm/new-topic", (req, reply) => {
    const { id } = req.params as { id: string };
    if (!campaignsSvc.get(id)) return reply.code(404).send({ error: "Кампания не найдена" });
    if (generating(id)) return reply.code(409).send({ error: "Дождитесь завершения генерации мастерской" });
    const conv = conversationsSvc.getOrCreateForCampaign(id);
    return reply.code(201).send(conversationsSvc.addMessage(conv.id, "assistant", "", { workshopTopicStart: true }));
  });

  app.post("/api/campaigns/:id/image-attachments", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!campaignsSvc.get(id)) return reply.code(404).send({ error: "Кампания не найдена" });
    const parsed = z.object({ attachments: WorkshopImageRequestsSchema, messageId: z.string().uuid().optional() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите от 1 до 50 изображений и целевые карточки" });
    const conv = parsed.data.messageId ? conversationsSvc.getOrCreateForCampaign(id) : undefined;
    const message = conv && conversationsSvc.listMessages(conv.id).find((m) => m.id === parsed.data.messageId && m.role === "assistant");
    if (parsed.data.messageId && !message) return reply.code(404).send({ error: "Сообщение мастерской не найдено" });
    const results = await workshopImagesSvc.attach(id, parsed.data.attachments);
    if (message) conversationsSvc.updateMessageMeta(message.id, { imageAttachments: results });
    return { results };
  });

  // Остановка генерации мастерской: сигнал обрывает CLI/HTTP, набранный текст сохраняется.
  app.post("/api/campaigns/:id/brainstorm/stop", (req, reply) => {
    if (!workshopJobs.stop((req.params as { id: string }).id)) return reply.code(404).send({ error: "генерация не идёт" });
    return reply.code(204).send();
  });

  app.get("/api/campaigns/:id/world", async (req) => {
    const { id } = req.params as { id: string };
    return brainstormSvc.worldSummary(id);
  });

  app.get("/api/campaigns/:id/consistency", async (req) => {
    const { id } = req.params as { id: string };
    return brainstormSvc.checkConsistency(id);
  });

  app.post("/api/documents/:id/card-review", async (req, reply) => {
    const params = z.object({ id: reviewId }).safeParse(req.params);
    const body = selection.safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "Выберите от 1 до 500 событий и не больше 100 реплик." });
    const session = documentsSvc.get(params.data.id);
    if (session?.type !== "session") return reply.code(404).send({ error: "Сессия не найдена. Обновите список документов." });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once("close", cancel);
    try {
      const request = brainstormSvc.prepareReview(session, body.data);
      if (!body.data.signature) return request.preview;
      if (request.preview.signature !== body.data.signature) {
        return reply.code(409).send({ error: "Данные изменились. Проверьте текст запроса заново." });
      }
      return await brainstormSvc.suggestEdits(request, controller.signal);
    } catch (error) {
      if (error instanceof ProposalConflict) return reply.code(409).send({ error: error.message });
      return reply.code(502).send({ error: "Не удалось получить правки. Проверьте модель кампании и повторите разбор." });
    } finally { reply.raw.off("close", cancel); }
  });

  // Завершить сессию и создать следующую: сводка ИИ → новая сессия с заполненным
  // «Что было в прошлый раз» и заделом на планируемые моменты.
  const finishing = new Map<string, Promise<Document | undefined>>();
  app.post<IdParams>("/api/documents/:id/next-session", async (req, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const session = documentsSvc.get(id);
    if (!session) return reply.code(404).send({ error: "Сессия не найдена. Обновите список документов." });
    if (session.type !== "session") return reply.code(400).send({ error: "Документ не является сессией." });
    const existing = documentsSvc.nextSession(session);
    if (existing) return existing;

    let job = finishing.get(id);
    const first = !job;
    if (!job) {
      job = brainstormSvc.sessionSummary(id)
        .then((result) => documentsSvc.finishSession(session, result))
        .finally(() => finishing.delete(id));
      finishing.set(id, job);
    }
    const next = await job;
    if (!next) return reply.code(404).send({ error: "Сессия или кампания больше недоступна. Обновите список документов." });
    return reply.code(first ? 201 : 200).send(next);
  });
}
