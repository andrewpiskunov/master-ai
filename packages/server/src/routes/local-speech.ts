import type { FastifyError, FastifyInstance } from "fastify";
import { z } from "zod";
import type { LocalSpeech } from "../services/local-speech.js";
import { choiceSchema, modelSchema } from "../services/local-speech-manifest.js";
import { SpeechError } from "../services/speech.js";

const path = "/api/local-speech";
const empty = z.object({}).strict();
const selection = z.object({ managed: z.boolean() }).strict();

export function registerLocalSpeechRoutes(app: FastifyInstance, service: LocalSpeech) {
  app.addHook("onReady", () => service.recover());
  app.addHook("preClose", () => service.close());
  app.register(async (local) => {
    local.setErrorHandler<FastifyError>((error, _req, reply) => {
      if (error instanceof SpeechError) return reply.code(409).send({ error: error.message });
      if (error instanceof z.ZodError || (error.statusCode && error.statusCode < 500)) {
        return reply.code(400).send({ error: "Проверьте выбор сервера и модели распознавания." });
      }
      return reply.code(500).send({ error: "Не удалось изменить распознавание. Проверьте доступ к папке приложения и повторите." });
    });
    local.addHook("preHandler", async (req) => { empty.parse(req.query); });
    local.get(path, () => service.status());
    local.put(path, async (req) => {
      await service.select(selection.parse(req.body).managed);
      return service.status();
    });
    local.post(path + "/install", async (req) => {
      service.install(choiceSchema.parse(req.body));
      return service.status();
    });
    local.delete(path + "/models/:model", async (req) => {
      const { model } = z.object({ model: modelSchema }).strict().parse(req.params);
      empty.optional().parse(req.body);
      await service.removeModel(model);
      return service.status();
    });
    const actions = [
      ["POST", "/cancel", () => service.cancel()],
      ["POST", "/start", () => service.start()],
      ["POST", "/stop", () => service.stop()],
      ["DELETE", "", () => service.remove()],
    ] as const;
    for (const [method, suffix, action] of actions) {
      local.route({ method, url: path + suffix, handler: async (req) => {
        empty.optional().parse(req.body);
        await action();
        return service.status();
      } });
    }
  });
}
