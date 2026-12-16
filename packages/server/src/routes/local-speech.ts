import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LocalModelSchema } from "@master-ai/shared";
import type { SpeechStore } from "../services/speech-store.js";

const path = "/api/local-speech";
const selection = z.object({ model: LocalModelSchema }).strict();

export function registerLocalSpeechRoutes(app: FastifyInstance, store: SpeechStore) {
  const local = store.localSpeech;
  if (!local) return;
  app.addHook("preClose", () => local.close());
  app.post(path + "/install", (req) => {
    store.install(selection.parse(req.body).model);
    return store.view();
  });
  app.post(path + "/cancel", async () => {
    await local.cancel();
    return store.view();
  });
  app.delete(path + "/models/:model", async (req) => {
    await store.remove(selection.parse(req.params).model);
    return store.view();
  });
}
