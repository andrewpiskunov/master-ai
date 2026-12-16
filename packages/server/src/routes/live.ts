import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteDependencies } from "./dependencies.js";

const params = z.object({ id: z.string().min(1).max(100) });

// Живой анализ сессии: сцена, события, подсказки.
export function registerLiveRoutes(app: FastifyInstance, { liveSvc, documentsSvc }: Pick<RouteDependencies, "liveSvc" | "documentsSvc">): void {
  app.get("/api/documents/:id/live", (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте адрес сессии." });
    if (documentsSvc.get(parsed.data.id)?.type !== "session") return reply.code(404).send({ error: "Сессия не найдена. Обновите страницу." });
    return liveSvc.state(parsed.data.id);
  });
}
