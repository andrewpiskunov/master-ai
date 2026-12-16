import type { FastifyInstance, FastifyReply } from "fastify";
import { LiveSettingsSchema } from "@master-ai/shared";
import { z } from "zod";
import { LiveAnalysisService } from "../services/live-analysis.js";
import type { RouteDependencies } from "./dependencies.js";

const params = z.object({ id: z.string().min(1).max(100) });
const eventParams = params.extend({ eventId: z.string().uuid() });
const patch = z.object({ title: z.string().trim().min(1).max(200).transform((s) => s.replace(/\s+/g, " ")), important: z.boolean() })
  .partial().strict().refine((value) => Object.keys(value).length > 0);
const body = z.object({ force: z.boolean().optional() }).strict().default({});
const settings = LiveSettingsSchema.strict();
const path = "/api/documents/:id/live";

// Живой анализ сессии: сцена, события, подсказки.
export function registerLiveRoutes(app: FastifyInstance, deps: Pick<RouteDependencies,
  "brainstormSvc" | "liveSvc" | "documentsSvc" | "campaignsSvc" | "conversationsSvc" | "systemsSvc" | "llmFor" | "trackUsage">): void {
  const { liveSvc, documentsSvc } = deps;
  const analysis = new LiveAnalysisService(deps);
  function session(raw: unknown, reply: FastifyReply) {
    const parsed = params.safeParse(raw);
    if (!parsed.success) {
      reply.code(400).send({ error: "Проверьте адрес сессии." });
      return;
    }
    const doc = documentsSvc.get(parsed.data.id);
    if (doc?.type === "session") return doc;
    reply.code(404).send({ error: "Сессия не найдена. Обновите страницу." });
  }

  app.get(path, (req, reply) => {
    const doc = session(req.params, reply);
    if (doc) return liveSvc.state(doc.id);
  });

  app.get(path + "/recap-log", (req, reply) => {
    const doc = session(req.params, reply);
    if (doc) return deps.brainstormSvc.sessionLog(doc);
  });

  app.put(path + "/settings", (req, reply) => {
    const doc = session(req.params, reply);
    if (!doc) return;
    const parsed = settings.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте настройки и интервал от 10 до 300 секунд." });
    liveSvc.saveSettings(doc.id, parsed.data);
    return parsed.data;
  });

  app.post(path + "/analyze", async (req, reply) => {
    const doc = session(req.params, reply);
    if (!doc) return;
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте параметры запуска анализа." });
    const abort = new AbortController();
    const onClose = () => abort.abort();
    reply.raw.once("close", onClose);
    try {
      return await analysis.analyze(doc, parsed.data.force, abort.signal);
    } finally {
      reply.raw.off("close", onClose);
    }
  });

  app.patch(path + "/events/:eventId", (req, reply) => {
    if (!session(req.params, reply)) return;
    const ids = eventParams.safeParse(req.params);
    const changes = patch.safeParse(req.body);
    if (!ids.success || !changes.success) return reply.code(400).send({ error: "Проверьте событие, заголовок и отметку важности." });
    const updated = liveSvc.patchEvent(ids.data.id, ids.data.eventId, changes.data);
    return updated ?? reply.code(404).send({ error: "Событие не найдено. Обновите журнал." });
  });

  app.delete(path + "/events/:eventId", (req, reply) => {
    if (!session(req.params, reply)) return;
    const ids = eventParams.safeParse(req.params);
    if (!ids.success) return reply.code(400).send({ error: "Проверьте адрес события." });
    if (!liveSvc.deleteEvent(ids.data.id, ids.data.eventId)) return reply.code(404).send({ error: "Событие не найдено. Обновите журнал." });
    return { deleted: true };
  });
}
