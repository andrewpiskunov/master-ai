import type { FastifyInstance } from "fastify";
import { extractLogBlock, fallbackLogTitle, ImageIdsSchema, sheetPrompt, stripChoicePrompts, stripLogFence, type MessageMeta } from "@master-ai/shared";
import { z } from "zod";
import { AssistantJobService } from "../services/assistant-jobs.js";
import { buildImageActionsContext, IMAGE_ACTIONS_PROMPT } from "../services/image-actions-context.js";
import { parseImageActions } from "../llm/parse-proposals.js";
import { buildGamePrompt } from "../services/game-prompt.js";
import { activeSystem, buildSystemContext } from "../services/system-context.js";
import { buildWorkshopContext } from "../services/workshop-context.js";
import type { RouteDependencies, IdParams } from "./dependencies.js";

const MessageMetaSchema = z.object({
  actorId: z.string().optional(),
  actorName: z.string().optional(),
  actorKind: z.enum(["pc", "npc", "master"]).optional(),
});
const AssistantStartSchema = z.object({
  message: z.string(),
  imageIds: ImageIdsSchema.optional(),
  // Промпт помощника документа. Игровой промпт сервер собирает сам.
  system: z.string().optional(),
  // Игровой чат режима игры: история префиксуется актором, ответ получает мету лога.
  mode: z.literal("game").optional(),
  meta: MessageMetaSchema.optional(),
}).refine((body) => body.message.trim().length > 0 || (body.imageIds?.length ?? 0) > 0, { message: "Напишите сообщение или прикрепите изображение" });

export function registerAssistantRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "campaignsSvc" | "documentsSvc" | "conversationsSvc" | "llmFor" | "trackUsage" | "mediaSvc" | "workshopImagesSvc" | "liveSvc">): void {
  const { campaignsSvc, documentsSvc, conversationsSvc, llmFor, trackUsage, mediaSvc, workshopImagesSvc, liveSvc } = deps;
  const assistantJobs = new AssistantJobService();
  app.addHook("onClose", () => assistantJobs.stopAll());

  // Генерация помощника документа выполняется на сервере фоновой задачей —
  // навигация или закрытие вкладки её не прерывают. Клиент опрашивает статус.
  app.post<IdParams>("/api/documents/:id/assistant", (req, reply) => {
    const { id } = req.params;
    const parsed = AssistantStartSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message });
    const doc = documentsSvc.get(id);
    if (!doc) return reply.code(404).send({ error: "документ не найден" });
    if (assistantJobs.status(id).running) return reply.code(409).send({ error: "Генерация по этому документу уже идёт" });

    const images = mediaSvc.getForCampaign(doc.campaignId, parsed.data.imageIds ?? []);
    const conv = conversationsSvc.getOrCreateForDocument(doc.campaignId, id);
    conversationsSvc.addMessage(conv.id, "user", parsed.data.message, { ...parsed.data.meta, ...(images.length ? { images } : {}) });
    // В LLM уходит только хвост беседы — полная история упирается в контекст модели.
    // Действия игрового чата префиксуются актором, чтобы ИИ видел, кто действует.
    // Ответы ИИ в игровом режиме уходят в историю без служебных log-блоков —
    // иначе модель имитирует паттерн «текст после log-блока» из своих прошлых ответов.
    const storedHistory = conversationsSvc.listMessages(conv.id);
    const history = storedHistory.filter((m) => m.content.trim() || m.meta?.images?.length).slice(-20).map((m) => ({
      role: m.role,
      ...(m.meta?.images?.length ? { images: mediaSvc.toLlmImages(doc.campaignId, m.meta.images) } : {}),
      content:
        m.role === "user" && m.meta?.actorName && m.meta.actorKind && m.meta.actorKind !== "master"
          ? `Действие (${m.meta.actorName}): ${m.content}`
          : m.role === "assistant" && parsed.data.mode === "game"
            ? stripChoicePrompts(stripLogFence(m.content))
            : m.content,
    })).filter((message) => message.content.trim() || message.images?.length);
    // Контроллер остановки: stop() обрывает генерацию у провайдера (CLI/HTTP) сразу.
    const abort = new AbortController();
    const currentDocuments = documentsSvc.listByCampaign(doc.campaignId);
    const campaign = campaignsSvc.get(doc.campaignId);
    const selected = activeSystem(campaignsSvc.systems, campaign?.systemId);
    const rules = buildSystemContext(campaignsSvc.systems, campaign?.systemId, storedHistory);
    const description = campaign?.description?.trim();
    // Веб-помощник документа обычно уже включил бриф в свой промпт.
    const brief = parsed.data.mode === "game" || (rules && description && !parsed.data.system?.includes(description)) ? description : undefined;
    const system = [
      parsed.data.mode === "game"
        ? buildGamePrompt({ session: doc, campaignName: campaign?.name ?? "", messages: storedHistory, documents: currentDocuments, hasSystem: !!rules, system: selected,
          events: liveSvc.events(id), summary: liveSvc.scene(id).summary })
        : parsed.data.system ?? sheetPrompt(doc, selected).trim(),
      brief ? `Бриф кампании (учитывай тон, жанр, мир и домашние правила):\n${brief}` : undefined,
      rules.trim(),
      parsed.data.mode === "game" ? buildWorkshopContext(currentDocuments, [], parsed.data.message, {}, "game", selected) : undefined,
      IMAGE_ACTIONS_PROMPT,
      buildImageActionsContext(currentDocuments, mediaSvc, storedHistory, doc.id),
    ].filter(Boolean).join("\n\n");
    const stream = llmFor(doc.campaignId).complete(
      { system, messages: history },
      { ...trackUsage(doc.campaignId, parsed.data.mode === "game" ? "game" : "assistant"), signal: abort.signal },
    );
    // Действие персонажа всегда порождает запись лога: из log-блока ответа,
    // а если ИИ его не вернул — с заголовком из первых слов действия.
    const isAction = parsed.data.mode === "game" && !!parsed.data.meta?.actorKind && parsed.data.meta.actorKind !== "master";
    const actionText = parsed.data.message;
    assistantJobs.start(id, stream, async (text) => {
      // Пока шла генерация, документ могли удалить — не создаём «висячий» ответ.
      if (documentsSvc.get(id)?.campaignId === doc.campaignId) {
        const { reply, imageAttachments: requests } = parseImageActions(text);
        let meta: MessageMeta | undefined;
        if (isAction) {
          const { log } = extractLogBlock(reply);
          meta = { log: log ?? { title: fallbackLogTitle(actionText), important: false } };
        }
        if (requests.length) {
          const imageAttachments = await workshopImagesSvc.attach(doc.campaignId, requests, abort.signal);
          meta = { ...meta, imageAttachments };
        }
        if (documentsSvc.get(id)?.campaignId === doc.campaignId) conversationsSvc.addMessage(conv.id, "assistant", reply, meta);
      }
    }, abort);
    return reply.code(202).send({ started: true });
  });

  app.get<IdParams>("/api/documents/:id/assistant", (req) => assistantJobs.status(req.params.id));

  app.post<IdParams>("/api/documents/:id/assistant/stop", (req, reply) => {
    if (!assistantJobs.stop(req.params.id)) return reply.code(404).send({ error: "генерация не идёт" });
    return reply.code(204).send();
  });

}
