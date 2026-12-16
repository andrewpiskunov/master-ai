import type { FastifyError, FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { SpeechSourceSchema, SpeechUpdateSchema, UtteranceSchema } from "@master-ai/shared";
import { SpeechClient, SpeechError } from "../services/speech.js";
import { isSpeechNoise } from "../services/speech-filter.js";
import { bytesPerSecond, makeWav, maxSpeechBytes, readPcm, wavError } from "../services/speech-wav.js";
import type { RouteDependencies } from "./dependencies.js";

const id = z.string().min(1).max(100);
const sessionParams = z.object({ id });
const itemParams = sessionParams.extend({ utteranceId: id });
const timestamp = z.string().datetime().transform((value) => new Date(value).toISOString());
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const fragment = z.object({
  source: SpeechSourceSchema, startedAt: timestamp, endedAt: timestamp,
  fragmentId: z.string().uuid(), epoch: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().safe()),
  fingerprint: fingerprintSchema,
  characterId: id.optional(),
  level: z.string().trim().min(1).pipe(z.coerce.number().min(0).max(1)).optional(),
}).strict().refine((value) => value.endedAt > value.startedAt &&
  (value.characterId ? value.source === "table" && value.level !== undefined : value.level === undefined));
const clearQuery = z.object({ scene: z.literal("1").optional() }).strict();
const patch = UtteranceSchema.pick({ speaker: true, text: true, relevant: true }).extend({
  text: z.string().trim().min(1).max(4_000),
  speaker: z.string().trim().min(1).max(120).nullable(),
}).partial().strict().refine((value) => Object.keys(value).length > 0);
const missingSession = { error: "Сессия не найдена. Обновите страницу." };
const missingItem = { error: "Реплика не найдена. Обновите страницу." };
const noSettings = "Укажите сервер в настройках распознавания речи.";

function connection(reply: FastifyReply) {
  const controller = new AbortController();
  reply.raw.once("close", () => controller.abort());
  return controller;
}

function errorMessage(error: unknown) {
  return error instanceof SpeechError ? error.message : "Не удалось распознать речь. Проверьте настройки сервера.";
}

type Dependencies = Pick<RouteDependencies, "liveSvc" | "documentsSvc" | "speechStore">;

export function registerSpeechRoutes(app: FastifyInstance, deps: Dependencies): void {
  // Двоичное тело и обработка ошибок ограничены маршрутами распознавания.
  app.register(async (speech) => registerRoutes(speech, deps));
}

function registerRoutes(app: FastifyInstance, { liveSvc, documentsSvc, speechStore }: Dependencies) {
  const client = new SpeechClient();
  const pending = new Map<AbortController, string>();
  app.addContentTypeParser("audio/wav", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  app.setErrorHandler<FastifyError>((error, _req, reply) => {
    if (error.statusCode === 413) return reply.code(413).send({ error: "Слишком большой запрос. Отправьте не более 60 секунд речи." });
    if (error.statusCode === 415) return reply.code(415).send({ error: wavError });
    if (error.statusCode === 400) return reply.code(400).send({ error: "Проверьте формат запроса." });
    return reply.code(500).send({ error: "Не удалось обработать запрос. Обновите страницу и повторите." });
  });

  app.get("/api/speech", () => speechStore.view());
  app.put("/api/speech", (req, reply) => {
    if (speechStore.localSpeech?.managed) return reply.code(409).send({ error: "Для изменения адреса выберите «Другой сервер»." });
    const result = SpeechUpdateSchema.safeParse(req.body);
    if (!result.success) return reply.code(400).send({ error: "Проверьте адрес HTTP или HTTPS, путь с /, модель, язык и ключ API." });
    return speechStore.save(result.data);
  });

  app.post("/api/speech/test", async (req, reply) => {
    const probe = z.object({ fingerprint: fingerprintSchema }).strict().optional().safeParse(req.body);
    if (!probe.success) return reply.code(400).send({ error: "Обновите настройки речи и повторите проверку." });
    const current = speechStore.fingerprint();
    if (current && probe.data && probe.data.fingerprint !== current) {
      return reply.code(409).send({ error: "Получатель звука изменился. Проверьте адрес." });
    }
    const { signal } = connection(reply);
    let start = performance.now();
    const ms = () => Math.round(performance.now() - start);
    try {
      const config = await speechStore.ensureRunning(signal);
      if (!config) return { ok: false, ms: 0, message: noSettings };
      start = performance.now();
      await client.transcribe(config, makeWav(Buffer.alloc(bytesPerSecond)), "", signal);
      return { ok: true, ms: ms(), message: "Сервер распознавания ответил." };
    } catch (error) {
      return { ok: false, ms: ms(), message: errorMessage(error) };
    }
  });

  const path = "/api/documents/:id/live/utterances";
  // Помимо самой минуты PCM оставляем место для заголовка и служебных блоков.
  app.post(path, { bodyLimit: maxSpeechBytes + 65_536 }, async (req, reply) => {
    const params = sessionParams.safeParse(req.params);
    const query = fragment.safeParse(req.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: "Проверьте сессию, микрофон и время начала и конца фрагмента." });
    const pcm = z.instanceof(Buffer).transform(readPcm).safeParse(req.body);
    if (!pcm.success || !pcm.data) return reply.code(400).send({ error: wavError });
    if (pcm.data.length > maxSpeechBytes) return reply.code(413).send({ error: "Сократите фрагмент до 60 секунд." });
    const session = documentsSvc.get(params.data.id);
    if (session?.type !== "session") return reply.code(404).send(missingSession);
    const { epoch, fragmentId, fingerprint, ...phrase } = query.data;
    const previous = liveSvc.fragmentResult(session.id, epoch, fragmentId);
    if (previous?.skipped === "cleared") return previous;
    const current = speechStore.fingerprint();
    if (!current) return reply.code(400).send({ error: noSettings });
    if (current !== fingerprint) {
      return reply.code(409).send({ error: "Получатель звука изменился. Запись остановлена. Проверьте адрес и включите голос заново." });
    }
    if (previous) return previous;

    const character = phrase.characterId ? documentsSvc.get(phrase.characterId) : undefined;
    if (phrase.characterId && (character?.campaignId !== session.campaignId || character.type !== "pc")) {
      return reply.code(400).send({ error: "Выберите для микрофона персонажа игрока из этой кампании." });
    }
    const speaker = character ? character.title.trim().slice(0, 120) || "Персонаж игрока" : null;
    const prompt = speechStore.prompt(session);
    const controller = connection(reply);
    pending.set(controller, session.id);
    let text: string;
    try {
      const config = await speechStore.ensureRunning(controller.signal);
      if (!config) return reply.code(400).send({ error: noSettings });
      text = await client.transcribe(config, makeWav(pcm.data), prompt, controller.signal);
      controller.signal.throwIfAborted();
    } catch (error) {
      const saved = liveSvc.fragmentResult(session.id, epoch, fragmentId);
      if (saved) return saved;
      return reply.code(error instanceof SpeechError && error.permanent ? 422 : 502).send({ error: errorMessage(error) });
    } finally {
      pending.delete(controller);
    }
    if (text.length > 4_000) return reply.code(422).send({ error: "Ответ слишком длинный. Проверьте модель распознавания." });
    if (isSpeechNoise(text, prompt)) return { skipped: "noise", utterance: null, replacedIds: [] };
    if (documentsSvc.get(session.id)?.type !== "session") return reply.code(404).send(missingSession);
    // Пока распознавали звук, карточку могли удалить. Подпись всё равно останется.
    if (character && !documentsSvc.get(character.id)) phrase.characterId = undefined;
    return liveSvc.saveSpeech({ ...phrase, speaker, sessionId: session.id, text }, epoch, fragmentId);
  });

  app.patch(path + "/:utteranceId", (req, reply) => {
    const params = itemParams.safeParse(req.params);
    const change = patch.safeParse(req.body);
    if (!params.success || !change.success) return reply.code(400).send({ error: "Проверьте реплику. Введите текст до 4000 символов и имя до 120." });
    const { id, utteranceId } = params.data;
    if (documentsSvc.get(id)?.type !== "session") return reply.code(404).send(missingSession);
    return liveSvc.patchUtterance(id, utteranceId, {
      ...change.data, ...("speaker" in change.data && { speakerEdited: true }),
    }) ?? reply.code(404).send(missingItem);
  });

  app.delete(path + "/:utteranceId", (req, reply) => {
    const params = itemParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: "Проверьте адрес реплики." });
    const { id, utteranceId } = params.data;
    if (documentsSvc.get(id)?.type !== "session") return reply.code(404).send(missingSession);
    if (!liveSvc.deleteUtterance(id, utteranceId)) return reply.code(404).send(missingItem);
    return { deleted: true };
  });

  app.delete(path, (req, reply) => {
    const params = sessionParams.safeParse(req.params);
    const query = clearQuery.safeParse(req.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: "Проверьте адрес сессии и параметр очистки сводки." });
    const { id } = params.data;
    if (documentsSvc.get(id)?.type !== "session") return reply.code(404).send(missingSession);
    liveSvc.clearTranscript(id, query.data.scene === "1");
    for (const [controller, sessionId] of pending) {
      if (sessionId === id) controller.abort();
    }
    return { deleted: true, epoch: liveSvc.epoch(id) };
  });
}
