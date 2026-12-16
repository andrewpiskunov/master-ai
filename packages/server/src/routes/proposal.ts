import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ProposalStatusSchema } from "@master-ai/shared";
import { ProposalConflict } from "../services/proposals.js";
import { DocumentConflictError } from "../services/documents.js";
import type { RouteDependencies } from "./dependencies.js";

const params = z.object({ id: z.string().min(1).max(100) });

export function registerProposalRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "proposalsSvc" | "documentsSvc">): void {
  const { proposalsSvc, documentsSvc } = deps;
  app.get("/api/campaigns/:id/proposals", (req, reply) => {
    const ids = params.safeParse(req.params);
    const query = z.object({ status: ProposalStatusSchema.optional() }).strict().safeParse(req.query);
    if (!ids.success || !query.success) return reply.code(400).send({ error: "Проверьте кампанию и статус предложений." });
    return proposalsSvc.listByCampaign(ids.data.id, query.data.status);
  });

  app.post("/api/proposals/:id/approve", (req, reply) => {
    const ids = params.safeParse(req.params);
    if (!ids.success) return reply.code(400).send({ error: "Проверьте адрес предложения." });
    try {
      return proposalsSvc.approve(ids.data.id, documentsSvc)
        ?? reply.code(409).send({ error: "Предложение уже обработано или удалено. Обновите страницу." });
    } catch (error) {
      if (error instanceof ProposalConflict || error instanceof DocumentConflictError) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });

  app.post("/api/proposals/:id/reject", (req, reply) => {
    const ids = params.safeParse(req.params);
    if (!ids.success) return reply.code(400).send({ error: "Проверьте адрес предложения." });
    const p = proposalsSvc.reject(ids.data.id);
    if (!p) return reply.code(404).send({ error: "предложение не найдено" });
    return p;
  });

}
