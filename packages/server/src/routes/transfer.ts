import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteDependencies } from "./dependencies.js";

export function registerTransferRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "sqlite" | "transferSvc" | "audioSvc">): void {
  const { sqlite, transferSvc, audioSvc } = deps;
  // Резервная копия базы одним файлом — «скачать бэкап» из управления кампанией.
  app.get("/api/backup", (_req, reply) => {
    if (!sqlite) return reply.code(503).send({ error: "Бэкап недоступен" });
    const stamp = new Date().toISOString().slice(0, 10);
    return reply
      .header("content-disposition", `attachment; filename="master-ai-${stamp}.sqlite"`)
      .type("application/octet-stream")
      .send(sqlite.serialize());
  });

  // Полный экспорт кампании одним JSON-файлом (документы, беседы, предложения, связи, статистика).
  app.get("/api/campaigns/:id/export-json", async (req, reply) => {
    const params = z.object({ id: z.string().min(1).max(100) }).safeParse(req.params);
    const query = z.object({ transcript: z.enum(["0", "1"]).optional() }).safeParse(req.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: "Проверьте адрес и параметры экспорта." });
    const data = await transferSvc.exportWithAudio(params.data.id, query.data.transcript === "1", audioSvc.dir);
    if (!data) return reply.code(404).send({ error: "кампания не найдена" });
    const slug = data.campaign.name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "campaign";
    reply.header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(`${slug}.master-ai.json`)}`);
    reply.type("application/json; charset=utf-8");
    return reply.send(JSON.stringify(data, null, 2));
  });

  // Импорт кампании из такого же JSON — создаёт НОВУЮ кампанию, id перевязываются.
  app.post("/api/campaigns/import-json", {
    bodyLimit: 512 * 1024 * 1024,
    errorHandler(error, _req, reply) {
      if (error.code === "FST_ERR_CTP_BODY_TOO_LARGE") return reply.code(413).send({ error: "Файл кампании больше 512 МиБ" });
      return reply.send(error);
    },
  }, async (req, reply) => {
    try {
      const created = await transferSvc.importWithAudio(req.body, audioSvc);
      return reply.code(201).send(created);
    } catch (error) {
      if (error instanceof z.ZodError && error.issues.some((i) => i.path[0] === "campaign" && String(i.path[1]).startsWith("llm"))) {
        return reply.code(400).send({ error: "Проверьте настройки нейросети в файле. Удалите ключи API и повторите импорт." });
      }
      return reply.code(400).send({ error: "Проверьте файл экспорта кампании MasterAI (master-ai-campaign, версия 1) и повторите импорт." });
    }
  });

}
