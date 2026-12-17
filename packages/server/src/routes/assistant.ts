import type { FastifyInstance } from "fastify";
import {
  extractLogBlock, fallbackLogTitle, GameImageReviewSchema, ImageIdsSchema, sheetPrompt, stripChoicePrompts,
  stripLogFence, tableReply, type MessageMeta,
} from "@master-ai/shared";
import { z } from "zod";
import { AssistantJobService } from "../services/assistant-jobs.js";
import { buildImageActionsContext, IMAGE_ACTIONS_PROMPT } from "../services/image-actions-context.js";
import { parseImageActions } from "../llm/parse-proposals.js";
import { buildGamePrompt, gameActionPrompt } from "../services/game-prompt.js";
import { activeSystem, buildSystemContext } from "../services/system-context.js";
import { buildWorkshopContext } from "../services/workshop-context.js";
import { sceneKey } from "../services/table-context.js";
import type { RouteDependencies, IdParams } from "./dependencies.js";

const MessageMetaSchema = z.object({
  actorId: z.string().optional(),
  actorName: z.string().optional(),
  actorKind: z.enum(["pc", "npc", "master"]).optional(),
});
const imageDecision = z.object({ messageId: z.string().uuid(), approve: z.boolean() }).strict();
const AssistantStartSchema = z.object({
  message: z.string(),
  imageIds: ImageIdsSchema.optional(),
  // Промпт помощника документа. Игровой промпт сервер собирает сам.
  system: z.string().optional(),
  // Игровой чат режима игры: история префиксуется актором, ответ получает мету лога.
  mode: z.literal("game").optional(),
  meta: MessageMetaSchema.optional(),
}).refine((body) => body.message.trim().length > 0 || (body.imageIds?.length ?? 0) > 0, { message: "Напишите сообщение или прикрепите изображение" });

export function registerAssistantRoutes(app: FastifyInstance, deps: Pick<RouteDependencies, "campaignsSvc" | "documentsSvc" | "conversationsSvc" | "llmFor" | "trackUsage" | "mediaSvc" | "workshopImagesSvc" | "liveSvc" | "directorSvc" | "suggestionActions">): void {
  const { campaignsSvc, documentsSvc, conversationsSvc, llmFor, trackUsage, mediaSvc, workshopImagesSvc, liveSvc, directorSvc, suggestionActions } = deps;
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
    const sent = conversationsSvc.addMessage(conv.id, "user", parsed.data.message, { ...parsed.data.meta, ...(images.length ? { images } : {}) });
    const gameMode = parsed.data.mode === "game" && doc.type === "session";
    const table = gameMode ? liveSvc.observeMessage(doc, sent, sent.content) : undefined;
    const scene = gameMode ? liveSvc.scene(id) : undefined;
    if (table) suggestionActions.automate(doc, directorSvc.heard(doc, { id: sent.id, text: sent.content, at: sent.createdAt, source: "chat" }, table).fresh);
    // В LLM уходит только хвост беседы — полная история упирается в контекст модели.
    // Действия игрового чата префиксуются актором, чтобы ИИ видел, кто действует.
    // Ответы ИИ в игровом режиме уходят в историю без служебных log-блоков —
    // иначе модель имитирует паттерн «текст после log-блока» из своих прошлых ответов.
    const storedHistory = conversationsSvc.listMessages(conv.id);
    const history = storedHistory.filter((m) => !m.meta?.table?.stale && (m.content.trim() || m.meta?.images?.length)).slice(-20).map((m) => ({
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
          events: liveSvc.events(id), scene })
        : parsed.data.system ?? sheetPrompt(doc, selected).trim(),
      brief ? `Бриф кампании (учитывай тон, жанр, мир и домашние правила):\n${brief}` : undefined,
      rules.trim(),
      parsed.data.mode === "game" ? buildWorkshopContext(currentDocuments, [], parsed.data.message, {}, "game", selected) : undefined,
      parsed.data.mode === "game" ? gameActionPrompt(selected?.id, gameMode ? liveSvc.settings(id) : undefined) : undefined,
      IMAGE_ACTIONS_PROMPT,
      gameMode ? "В игровой сессии imageAttachments применяются после отдельного подтверждения. " +
        "Используй их только для прямого запроса мастера на картинку, правку, аватар или прикрепление. " +
        "Сам не запускай генерацию. Для инициативного предложения кадра используй только illustrate в table." : undefined,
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
        const game = parsed.data.mode === "game" ? tableReply(text) : undefined;
        const { reply, imageAttachments: requests } = parseImageActions(game?.text ?? text);
        let meta: MessageMeta | undefined;
        if (isAction) {
          const { log } = extractLogBlock(reply);
          meta = { log: log ?? { title: fallbackLogTitle(actionText), important: false } };
        }
        // Один ответ не должен одновременно запросить прикрепление и
        // запустить автогенерацию иллюстрации по тому же описанию.
        const actions = game?.actions.filter((a) => !requests.length || a.kind !== "illustrate");
        if (requests.length && !gameMode) {
          const imageAttachments = await workshopImagesSvc.attach(doc.campaignId, requests, abort.signal);
          meta = { ...meta, imageAttachments };
        }
        const current = documentsSvc.get(id);
        if (current?.campaignId !== doc.campaignId) return;
        if (scene && (current.status === "played" || current.updatedAt !== doc.updatedAt ||
          sceneKey(scene) !== sceneKey(liveSvc.scene(id)))) {
          // Сохраняем текст для мастера. Не превращаем устаревшие выводы в факты следующей сцены.
          meta = { table: { stale: true } };
        }
        const saved = conversationsSvc.addMessage(conv.id, "assistant", reply, meta);
        if (scene && actions?.length) {
          // Ответ мог опоздать. Новый персонаж, правка карточки и факт остаются полезны, а музыка,
          // кадр и бой прошлой сцены — нет. Изменения боя сверяем с трекером, а не с версией документа.
          const same = sceneKey(scene) === sceneKey(liveSvc.scene(id));
          const useful = same ? actions : actions.filter(({ kind }) => kind === "create" || kind === "update" || kind === "record");
          suggestionActions.automate(current, directorSvc.admit(current, directorSvc.fromActions(current, useful, { asked: doc, at: saved.createdAt }),
            { source: "chat", direct: true, at: saved.createdAt }).fresh);
        }
        if (gameMode && !meta?.table?.stale && (meta?.log || requests.length)) {
          const observation = meta?.log && liveSvc.observeMessage(current, saved, meta.log.title);
          conversationsSvc.updateMessageMeta(saved.id, {
            ...(observation && { table: observation }),
            ...(requests.length && { imageReview: { version: doc.updatedAt, sceneKey: sceneKey(liveSvc.scene(id)), requests } }),
          });
        }
      }
    }, abort);
    return reply.code(202).send({ started: true, ...(table && { table }) });
  });

  app.get<IdParams>("/api/documents/:id/assistant", (req) => assistantJobs.status(req.params.id));

  app.post<IdParams>("/api/documents/:id/assistant/images", async (req, reply) => {
    const { id } = req.params;
    const parsed = imageDecision.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Укажите сообщение и решение мастера." });
    const doc = documentsSvc.get(id);
    if (doc?.type !== "session") return reply.code(404).send({ error: "Сессия не найдена." });
    const { messageId, approve } = parsed.data;
    const conv = conversationsSvc.getOrCreateForDocument(doc.campaignId, id);
    const message = conversationsSvc.listMessages(conv.id).find((m) => m.id === messageId && m.role === "assistant");
    if (!message) return reply.code(404).send({ error: "Ответ не найден в этой сессии." });
    const review = GameImageReviewSchema.safeParse(message.meta?.imageReview);
    if (!review.success) return reply.code(409).send({ error: "Предложение уже обработано. Обновите чат." });
    const { version, requests } = review.data;
    if (approve && (doc.status === "played" || version !== doc.updatedAt || review.data.sceneKey !== sceneKey(liveSvc.scene(id)))) {
      return reply.code(409).send({ error: "Сессия изменилась. Попросите новое предложение." });
    }
    // Убираем действие синхронно до первого await. Повторный клик или второе
    // окно не запустят тот же пакет. Клиент передаёт только решение.
    const accepted = conversationsSvc.updateMessageMeta(messageId, { imageReview: undefined });
    if (!approve || !accepted) return accepted;
    const imageAttachments = await workshopImagesSvc.attach(doc.campaignId, requests);
    return conversationsSvc.updateMessageMeta(messageId, { imageAttachments }) ?? accepted;
  });

  app.post<IdParams>("/api/documents/:id/assistant/stop", (req, reply) => {
    if (!assistantJobs.stop(req.params.id)) return reply.code(404).send({ error: "генерация не идёт" });
    return reply.code(204).send();
  });

}
