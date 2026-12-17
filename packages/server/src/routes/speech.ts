import type { FastifyError, FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { SpeechModelSchema, SpeechSourceSchema, SpeechUpdateSchema, speechLanguages, UtteranceSchema } from "@master-ai/shared";
import { SpeechClient, SpeechError } from "../services/speech.js";
import { formatSpeechQuotes, isSpeechNoise } from "../services/speech-filter.js";
import { bytesPerSecond, makeWav, maxSpeechBytes, readPcm, wavError } from "../services/speech-wav.js";
import type { RouteDependencies } from "./dependencies.js";
import { registerLocalSpeechRoutes } from "./local-speech.js";

const id = z.string().min(1).max(100);
const sessionParams = z.object({ id });
const itemParams = sessionParams.extend({ utteranceId: id });
const timestamp = z.string().datetime().transform((value) => new Date(value).toISOString());
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const epochSchema = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().safe());
const preview = z.object({ epoch: epochSchema, fingerprint: fingerprintSchema }).strict();
const fragment = z.object({
  source: SpeechSourceSchema, startedAt: timestamp, endedAt: timestamp,
  fragmentId: z.string().uuid(), epoch: epochSchema,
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
const noSettings = "Выберите речевую модель.";

function connection(reply: FastifyReply) {
  const controller = new AbortController();
  reply.raw.once("close", () => controller.abort());
  return controller;
}

function errorMessage(error: unknown) {
  return error instanceof SpeechError ? error.message : "Не удалось распознать речь. Проверьте настройки речи.";
}

type Dependencies = Pick<RouteDependencies, "liveSvc" | "documentsSvc" | "speechStore" | "directorSvc" | "suggestionActions">;

export function registerSpeechRoutes(app: FastifyInstance, deps: Dependencies): void {
  // Двоичное тело и обработка ошибок ограничены маршрутами распознавания.
  app.register(async (speech) => registerRoutes(speech, deps));
}

function registerRoutes(app: FastifyInstance, { liveSvc, documentsSvc, speechStore, directorSvc, suggestionActions }: Dependencies) {
  const client = new SpeechClient();
  const pending = new Map<AbortController, string>();
  app.addContentTypeParser("audio/wav", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  app.setErrorHandler<FastifyError>((error, _req, reply) => {
    if (error instanceof SpeechError) return reply.code(409).send({ error: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send({ error: "Проверьте выбор модели и языка." });
    if (error.statusCode === 413) return reply.code(413).send({ error: "Слишком большой запрос. Отправьте не более 60 секунд речи." });
    if (error.statusCode === 415) return reply.code(415).send({ error: wavError });
    if (error.statusCode === 400) return reply.code(400).send({ error: "Проверьте формат запроса." });
    return reply.code(500).send({ error: "Не удалось обработать запрос. Обновите страницу и повторите." });
  });

  registerLocalSpeechRoutes(app, speechStore);
  app.get("/api/speech", () => speechStore.view());
  app.patch("/api/speech", (req) => {
    const change = z.union([
      z.object({ model: SpeechModelSchema }).strict(),
      z.object({ language: z.string().refine((value) => Object.hasOwn(speechLanguages, value)) }).strict(),
    ]).parse(req.body);
    return "language" in change ? speechStore.language(change.language) : speechStore.select(change.model);
  });
  app.put("/api/speech", async (req, reply) => {
    const result = SpeechUpdateSchema.safeParse(req.body);
    if (!result.success) return reply.code(400).send({ error: "Проверьте адрес HTTP или HTTPS, путь с /, модель и ключ API." });
    const candidate = speechStore.candidate(result.data);
    const { signal } = connection(reply);
    try {
      await client.transcribe(candidate, makeWav(Buffer.alloc(bytesPerSecond)), "", signal);
    } catch (error) {
      return reply.code(422).send({ error: errorMessage(error) });
    }
    signal.throwIfAborted();
    return speechStore.save(candidate);
  });
  app.post("/api/speech/prepare", async (req, reply) => {
    const { fingerprint } = z.object({ fingerprint: fingerprintSchema }).strict().parse(req.body);
    const config = speechStore.config();
    if (!config || !("recognize" in config) || fingerprint !== speechStore.fingerprint()) {
      return reply.code(409).send({ error: "Получатель звука изменился. Выберите речевую модель заново." });
    }
    await client.transcribe(config, undefined, "", connection(reply).signal);
    return { ok: true };
  });

  const path = "/api/documents/:id/live/utterances";
  // Короткое окно с микрофона мастера. Не ставим прогнозы в очередь за
  // обычными запросами. Внешние провайдеры этих фрагментов не получают.
  app.post("/api/documents/:id/live/preview", { bodyLimit: bytesPerSecond * 3 + 1024 }, async (req, reply) => {
    const { id } = sessionParams.parse(req.params);
    const { epoch, fingerprint } = preview.parse(req.query);
    const session = documentsSvc.get(id);
    if (session?.type !== "session") return reply.code(404).send(missingSession);
    const config = speechStore.config("gigaam-v4");
    if (!config || !("recognize" in config) || client.localBusy || session.status === "played") return {};
    if (fingerprint !== speechStore.fingerprint()) return reply.code(409).send({ error: "Получатель звука изменился." });
    const options = liveSvc.settings(id);
    if (!options.music || options.earlyMusic === false || liveSvc.epoch(id) !== epoch) return {};
    const pcm = Buffer.isBuffer(req.body) && readPcm(req.body);
    if (!pcm || pcm.length > bytesPerSecond * 3) return reply.code(400).send({ error: wavError });
    const controller = connection(reply);
    pending.set(controller, id);
    try {
      const text = await client.transcribe(config, pcm, "", controller.signal);
      if (controller.signal.aborted || !documentsSvc.get(id) || liveSvc.epoch(id) !== epoch ||
        text.length > 4000 || isSpeechNoise(text, "")) return {};
      return liveSvc.previewMusic(id, text);
    } catch { return {}; }
    finally { pending.delete(controller); }
  });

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
    const config = speechStore.config();
    if (!config) return reply.code(400).send({ error: noSettings });
    const local = "recognize" in config;
    const prompt = local ? "" : speechStore.prompt(session);
    const controller = connection(reply);
    pending.set(controller, session.id);
    let text: string;
    try {
      text = await client.transcribe(config, local ? pcm.data : makeWav(pcm.data), prompt, controller.signal);
      controller.signal.throwIfAborted();
    } catch (error) {
      const saved = liveSvc.fragmentResult(session.id, epoch, fragmentId);
      if (saved) return saved;
      return reply.code(error instanceof SpeechError && error.permanent ? 422 : 502).send({ error: errorMessage(error) });
    } finally {
      pending.delete(controller);
    }
    if (local) text = formatSpeechQuotes(text);
    if (text.length > 4_000) return reply.code(422).send({ error: "Ответ слишком длинный. Проверьте модель распознавания." });
    if (isSpeechNoise(text, prompt)) return { skipped: "noise", utterance: null, replacedIds: [] };
    if (documentsSvc.get(session.id)?.type !== "session") return reply.code(404).send(missingSession);
    // Пока распознавали звук, карточку могли удалить. Подпись всё равно останется.
    if (character && !documentsSvc.get(character.id)) phrase.characterId = undefined;
    const result = liveSvc.saveSpeech({ ...phrase, speaker, sessionId: session.id, text }, epoch, fragmentId);
    const line = result.utterance;
    if (!line) return result;
    const { fresh, changed } = directorSvc.heard(session, { id: line.id, text: line.text, at: line.startedAt, source: "speech", own: line.source === "table", line }, result);
    suggestionActions.automate(session, fresh);
    return changed ? { ...result, suggested: true } : result;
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
    directorSvc.forgetSpeech(id);
    for (const [controller, sessionId] of pending) {
      if (sessionId === id) controller.abort();
    }
    return { deleted: true, epoch: liveSvc.epoch(id) };
  });
}
