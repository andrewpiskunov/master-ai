import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteDependencies } from "./dependencies.js";

const id = z.string().min(1).max(100);
const params = z.object({ id });
const query = z.object({ q: z.string().trim().min(1).max(500) });

export function registerSystemRoutes(app: FastifyInstance, { systemsSvc }: Pick<RouteDependencies, "systemsSvc">): void {
  app.get("/api/systems", () => systemsSvc.list());

  app.get("/api/systems/:id", (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте адрес системы." });
    return systemsSvc.get(parsed.data.id) ?? reply.code(404).send({ error: "Система не найдена. Обновите список систем." });
  });

  app.get("/api/systems/:id/rules", (req, reply) => {
    const parsed = params.safeParse(req.params);
    const search = query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте адрес системы." });
    if (!search.success) return reply.code(400).send({ error: "Введите запрос от 1 до 500 символов." });
    if (!systemsSvc.ready(parsed.data.id)) return reply.code(404).send({ error: "Выберите доступную систему." });
    return systemsSvc.hits(parsed.data.id, search.data.q);
  });

  app.get("/api/systems/:id/rules/:ruleId", (req, reply) => {
    const parsed = params.extend({ ruleId: id }).safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте адрес раздела." });
    return systemsSvc.rule(parsed.data.id, parsed.data.ruleId) ?? reply.code(404).send({ error: "Раздел не найден. Обновите оглавление." });
  });

  app.get("/api/systems/:id/definition", (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: "Проверьте адрес системы." });
    return systemsSvc.ready(parsed.data.id) ?? reply.code(404).send({ error: "Система недоступна. Проверьте выбор в настройках кампании." });
  });
}
