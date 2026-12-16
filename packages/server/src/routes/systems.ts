import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MAX_SYSTEM_CORE } from "@master-ai/shared";
import { SystemError } from "../services/game-systems.js";
import { parseUpload } from "../services/book-upload.js";
import type { RouteDependencies } from "./dependencies.js";

const id = z.string().min(1).max(100);
const params = z.object({ id });
const query = z.object({ q: z.string().trim().min(1).max(500) });
const meta = z.object({ name: z.string().trim().min(1).max(120), edition: z.string().trim().max(120) }).strict();
const edit = meta.extend({ core: z.string().max(MAX_SYSTEM_CORE) });
const bookParams = params.extend({ bookId: id });
const upload = z.object({ name: z.string().trim().min(1).max(500).regex(/^[^\0\r\n]+$/) }).strict();
const save = z.object({ title: z.string().trim().min(1).max(300), excluded: z.array(id).default([]) }).strict();

export function registerSystemRoutes(app: FastifyInstance, { systemsSvc }: Pick<RouteDependencies, "systemsSvc">): void {
  app.get("/api/systems", () => systemsSvc.list());

  app.register(async (api) => {
    api.setErrorHandler((error, _req, reply) => {
      if (error instanceof SystemError) return reply.code(error.status).send({ error: error.message });
      const status = (error as { statusCode?: number }).statusCode;
      if (error instanceof z.ZodError || status === 400) {
        return reply.code(400).send({ error: "Проверьте название, длину полей и выбранные разделы." });
      }
      if (status === 413) return reply.code(413).send({ error: "Слишком много данных. Разделите книгу на части." });
      if (status === 415) return reply.code(415).send({ error: "Проверьте формат файла или запроса." });
      return reply.code(500).send({ error: "Не удалось сохранить данные. Проверьте свободное место и повторите попытку." });
    });

    api.post("/api/systems", (req, reply) => reply.code(201).send(systemsSvc.create(meta.parse(req.body))));
    api.put("/api/systems/:id", (req) => systemsSvc.update(params.parse(req.params).id, edit.parse(req.body)));
    api.delete("/api/systems/:id", (req) => {
      systemsSvc.delete(params.parse(req.params).id);
      return { deleted: true };
    });

    const books = "/api/systems/:id/books";
    api.get(books + "/:bookId", (req) => {
      const { id, bookId } = bookParams.parse(req.params);
      return systemsSvc.book(id, bookId);
    });
    api.put(books + "/:bookId", { bodyLimit: 8 * 1024 * 1024 }, (req) => {
      const { id, bookId } = bookParams.parse(req.params);
      const { title, excluded } = save.parse(req.body);
      return systemsSvc.saveBook(id, bookId, title, excluded);
    });
    api.delete(books + "/:bookId", (req) => {
      const { id, bookId } = bookParams.parse(req.params);
      systemsSvc.deleteBook(id, bookId);
      return { deleted: true };
    });

    api.register(async (uploads) => {
      let busy = false;
      uploads.removeContentTypeParser("text/plain");
      uploads.addContentTypeParser(/^(application\/(octet-stream|pdf)|text\/(plain|markdown))(?:\s*;|$)/i,
        (_req, payload, done) => done(null, payload));
      uploads.post(books, async (req, reply) => {
        const stream = z.instanceof(Readable).parse(req.body);
        if (busy) {
          stream.resume();
          throw new SystemError(409, "Уже читается другая книга. Дождитесь окончания загрузки.");
        }
        busy = true;
        const abort = new AbortController();
        const onClose = () => abort.abort();
        reply.raw.once("close", onClose);
        try {
          const { id } = params.parse(req.params);
          const { name } = upload.parse(req.query);
          const length = z.coerce.number().int().nonnegative().optional().parse(req.headers["content-length"]);
          if (!systemsSvc.ready(id)) throw new SystemError(404, "Выберите доступную систему.");
          const { info, sections, pageCount } = await parseUpload(name, stream, length, abort.signal);
          abort.signal.throwIfAborted();
          const draft = systemsSvc.addDraft(id, { ...info, pageCount }, sections);
          // Пока SQLite сохраняет разделы, событие обрыва соединения может ждать в очереди.
          const discard = () => systemsSvc.discardDraft(id, draft.id);
          reply.raw.once("close", discard);
          reply.raw.once("finish", () => reply.raw.off("close", discard));
          return reply.code(201).send(draft);
        } finally {
          reply.raw.off("close", onClose);
          stream.resume();
          busy = false;
        }
      });
    });
  });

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
