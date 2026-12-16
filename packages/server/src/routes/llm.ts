import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { CompleteInputSchema, type LlmRuntimeConfig } from "@master-ai/shared";
import { buildSystemContext } from "../services/system-context.js";
import { textOnly } from "../llm/resolve.js";
import { listModels } from "../llm/openai.js";
import type { RouteDependencies } from "./dependencies.js";

export function registerLlmRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "cliProvider" | "llmFor" | "trackUsage" | "usageSvc" | "campaignsSvc">): void {
  const { cliProvider, llmFor, trackUsage, usageSvc, campaignsSvc } = deps;
  app.get("/api/llm/config", (): LlmRuntimeConfig => ({ cli: cliProvider }));

  // Модели, доступные по сохранённому ключу: из них мастер выбирает в настройках кампании.
  app.get("/api/campaigns/:id/llm-models", async (req, reply) => {
    const { id } = req.params as { id: string };
    const config = campaignsSvc.llmConfig(id);
    if (!config) return reply.code(404).send({ error: "Кампания не найдена." });
    const { apiKey, baseUrl } = config.llmSettings;
    if (!apiKey?.trim()) return { models: [] };
    try {
      return { models: await listModels({ apiKey: apiKey.trim(), baseUrl }) };
    } catch {
      return reply.code(502).send({ error: "Сервис не отдал список моделей. Проверьте ключ и Base URL или впишите название сами." });
    }
  });

  app.post("/api/llm/complete", { bodyLimit: 64 * 1024 * 1024 }, (req, reply) => {
    const parsed = CompleteInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });
    reply.type("text/plain; charset=utf-8");
    const { campaignId, fast } = parsed.data;
    const core = campaignId ? buildSystemContext(campaignsSvc.systems, campaignsSvc.get(campaignId)?.systemId) : "";
    if (core) parsed.data.system = (parsed.data.system ?? "") + core;
    const llm = fast ? llmFor(campaignId, "fast") : textOnly(llmFor(campaignId));
    return Readable.from(llm.complete(parsed.data, trackUsage(campaignId, fast ? "quick" : "tools")));
  });

  app.get("/api/campaigns/:id/llm-usage", (req) => {
    const { id } = req.params as { id: string };
    return usageSvc.statsByCampaign(id);
  });

  // Итоговая статистика расхода по всему сайту (все кампании).
  app.get("/api/llm-usage", () => usageSvc.statsGlobal((id) => campaignsSvc.get(id)?.name));

}
