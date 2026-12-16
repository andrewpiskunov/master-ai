import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ImageAttachment, LlmImage } from "@master-ai/shared";
import type { ImageGenerator } from "../llm/image-generation.js";
import type { DocumentService } from "../services/documents.js";
import { ImageGenerationJobService } from "../services/image-generation-jobs.js";
import type { CampaignService } from "../services/campaigns.js";
import type { LiveService } from "../services/live.js";
import { imageDocumentText } from "../services/system-context.js";
import type { IdParams } from "./dependencies.js";

const StartSchema = z.object({
  prompt: z.string().trim().min(1).max(10_000), sceneOnly: z.boolean().optional(), automatic: z.boolean().optional(),
});

export interface ImageGenerationRouteDependencies {
  campaignsSvc?: CampaignService;
  liveSvc?: LiveService;
  documentsSvc: Pick<DocumentService, "get">;
  mediaSvc: {
    importForDocument(documentId: string, image: LlmImage): ImageAttachment;
    listForDocument(documentId: string): ImageAttachment[];
  };
  imageGenerator: ImageGenerator;
  imageJobs?: ImageGenerationJobService;
}

export function registerImageGenerationRoutes(app: FastifyInstance, deps: ImageGenerationRouteDependencies): void {
  const { documentsSvc, mediaSvc, imageGenerator } = deps;
  const jobs = deps.imageJobs ?? new ImageGenerationJobService();
  app.addHook("onClose", () => jobs.stopAll());

  app.post<IdParams>("/api/documents/:id/image-generation", (request, reply) => {
    const document = documentsSvc.get(request.params.id);
    if (!document) return reply.code(404).send({ error: "Документ не найден" });
    const parsed = StartSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Опишите изображение: от 1 до 10 000 символов" });
    if (parsed.data.automatic) {
      if (!parsed.data.sceneOnly || document.type !== "session" || document.status === "played" ||
          !deps.liveSvc?.settings(document.id).autoImages) {
        return reply.code(409).send({ error: "Автогенерация для этой сессии выключена." });
      }
      if (Date.now() - (deps.liveSvc.lastAutoImage(document.id) ?? -Infinity) < 300_000) {
        return reply.code(429).send({ error: "Недавно уже создавали иллюстрацию. Можно запустить вручную." });
      }
    }
    const started = jobs.start(
      document.id,
      (signal) => imageGenerator.generate({
        document: { title: document.title, type: document.type, text: parsed.data.sceneOnly ? "" : imageDocumentText(document, deps.campaignsSvc) },
        prompt: parsed.data.prompt,
      }, { signal }),
      (image) => {
        // Navigation does not cancel a job; deleting its entity must prevent any
        // orphan media from being created when the generator eventually returns.
        if (documentsSvc.get(document.id)?.campaignId !== document.campaignId) return undefined;
        return mediaSvc.importForDocument(document.id, image);
      },
    );
    if (!started) return reply.code(409).send({ error: "Генерация изображения по этому документу уже идёт" });
    if (parsed.data.automatic) deps.liveSvc?.markAutoImage(document.id);
    return reply.code(202).send({ started: true });
  });

  app.get<IdParams>("/api/documents/:id/image-generation", (request, reply) => {
    if (!documentsSvc.get(request.params.id)) return reply.code(404).send({ error: "Документ не найден" });
    const status = jobs.status(request.params.id);
    if (status.image && !mediaSvc.listForDocument(request.params.id).some((image) => image.id === status.image!.id)) {
      const { image: _deleted, ...current } = status;
      return current;
    }
    return status;
  });

  app.post<IdParams>("/api/documents/:id/image-generation/stop", (request, reply) => {
    if (!documentsSvc.get(request.params.id)) return reply.code(404).send({ error: "Документ не найден" });
    jobs.stop(request.params.id);
    return reply.code(204).send();
  });
}
