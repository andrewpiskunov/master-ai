import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AudioBatchSchema, AudioIdSchema, AudioIdsSchema, AudioKindSchema, AudioLinkSchema, AudioLoudnessSchema, AudioPatchSchema,
  AudioSceneSchema, matchesAtmosphere, pickAudio, tableCue, type AudioSuggestion,
} from "@master-ai/shared";
import { AudioError, MAX_AUDIO_BYTES } from "../services/audio-files.js";
import { searchTracks, suggestScene, suggestTags } from "../services/audio-ai.js";
import { youtubeId } from "../services/audio-youtube.js";
import { readSituation } from "../services/situations.js";
import type { RouteDependencies } from "./dependencies.js";

type Dependencies = Pick<RouteDependencies, "audioSvc" | "campaignsSvc" | "documentsSvc" | "conversationsSvc" | "liveSvc" | "llmFor" | "trackUsage">;

const params = z.object({ id: AudioIdSchema });
const contentType = /^(audio\/[^;\s]+|application\/octet-stream)(?:\s*;|$)/i;
const uploadQuery = z.object({
  kind: AudioKindSchema.optional(),
  name: z.string().trim().min(1).max(500),
  energy: z.coerce.number().int().min(1).max(5).optional(),
  loudness: z.coerce.number().pipe(AudioLoudnessSchema).optional(),
}).strict();
const youtubeRequest = z.object({ url: z.string().trim().max(4096).transform(youtubeId) }).strict();
const tagRequest = z.object({ ids: AudioIdsSchema, campaignId: AudioIdSchema.optional() }).strict();
const sceneRequest = z.object({
  sessionId: AudioIdSchema, history: z.array(AudioIdSchema).max(5).default([]), previousScene: AudioSceneSchema.nullish(),
  combat: z.boolean().optional(), local: z.boolean().optional(),
}).strict();
const searchRequest = z.object({
  text: z.string().trim().min(1).max(500), campaignId: AudioIdSchema.optional(),
  ids: z.array(AudioIdSchema).min(1).max(40).optional(),
}).strict();
const linkRequest = z.object({
  trackId: AudioIdSchema,
  relation: AudioLinkSchema.shape.relation,
  documentId: AudioIdSchema.nullable().default(null),
}).strict().refine((l) => !l.documentId || l.relation === "pinned");

function byteRange(header: string, size: number) {
  const valid = z.string().regex(/^bytes=\d*-\d*$/i).safeParse(header);
  if (!valid.success) return null;
  const [first, last] = valid.data.slice(6).split("-");
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

async function sendAudio(req: FastifyRequest, reply: FastifyReply, { audioSvc }: Dependencies) {
  const track = audioSvc.get(params.parse(req.params).id);
  const handle = await open(audioSvc.filePath(track), "r").catch((error) => {
    if (error.code === "ENOENT") throw new AudioError(404, "Звуковой файл пропал. Восстановите папку audio или загрузите трек заново.");
    throw error;
  });
  let streaming = false;
  try {
    const { size } = await handle.stat();
    reply.header("Accept-Ranges", "bytes");
    const range = req.headers.range === undefined ? undefined : byteRange(req.headers.range, size);
    if (range === null) return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    if (range) reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
    reply.type(track.mimeType ?? "application/octet-stream").header("Content-Length", range ? range.end - range.start + 1 : size);
    if (req.method === "HEAD" || reply.raw.destroyed) return reply.send();
    const stream = handle.createReadStream(range);
    streaming = true;
    reply.raw.once("close", () => stream.destroy());
    return reply.send(stream);
  } finally {
    if (!streaming) await handle.close();
  }
}

export function registerAudioRoutes(app: FastifyInstance, deps: Dependencies): void {
  const { audioSvc, campaignsSvc, documentsSvc, conversationsSvc, liveSvc } = deps;
  const tracks = "/api/audio/tracks";
  const links = "/api/campaigns/:id/audio/links";

  function campaign(raw: unknown) {
    const { id } = params.parse(raw);
    if (!campaignsSvc.get(id)) throw new AudioError(404, "Кампания не найдена. Обновите страницу.");
    return id;
  }

  app.register(async (api) => {
    api.setErrorHandler((error, req, reply) => {
      if (error instanceof AudioError) return reply.code(error.status).send({ error: error.message });
      const status = (error as { statusCode?: number }).statusCode;
      if (error instanceof z.ZodError || status === 400) {
        return reply.code(400).send({ error: "Проверьте название, выбранные треки и значения меток." });
      }
      if (status === 415) return reply.code(415).send({ error: "Неподходящий тип данных. Выберите звуковой файл." });
      req.log.error(error);
      return reply.code(500).send({ error: "Не удалось открыть или сохранить трек. Проверьте доступ к папке audio и место на диске." });
    });

    api.get(tracks, () => audioSvc.list());
    api.get(tracks + "/hidden", () => ({ count: audioSvc.hiddenCount() }));
    api.post(tracks + "/restore", () => audioSvc.restoreKit());
    api.post(tracks + "/collection", (req) => {
      const { videoIds } = z.object({ videoIds: z.array(z.string().length(11)).min(1).max(100) }).strict().parse(req.body);
      return audioSvc.addCollection(videoIds);
    });
    api.post(tracks + "/youtube", async (req, reply) => {
      const input = youtubeRequest.safeParse(req.body);
      if (!input.success || !input.data.url) {
        throw new AudioError(400, "Вставьте ссылку на одно видео YouTube. Плейлисты без видео не поддерживаются.");
      }
      const result = await audioSvc.addYouTube(input.data.url);
      return reply.code(result.created ? 201 : 200).send(result);
    });
    api.register(async (uploads) => {
      uploads.addContentTypeParser(contentType, (_req, payload, done) => done(null, payload));
      uploads.post(tracks, async (req, reply) => {
        const stream = z.instanceof(Readable).safeParse(req.body);
        if (!stream.success) throw new AudioError(415, "Отправьте звуковой файл.");
        const abort = new AbortController();
        const onClose = () => abort.abort();
        reply.raw.once("close", onClose);
        try {
          const { name, ...info } = uploadQuery.parse(req.query);
          const length = z.coerce.number().int().nonnegative().optional().parse(req.headers["content-length"]);
          if (length && length > MAX_AUDIO_BYTES) throw new AudioError(413, "Выберите файл до 300 МБ.");
          const track = await audioSvc.upload(name, stream.data, abort.signal, info);
          return reply.code(201).send(track);
        } finally {
          reply.raw.off("close", onClose);
          stream.data.resume();
        }
      });
    });
    api.route({
      method: ["GET", "HEAD"], url: tracks + "/:id/file", exposeHeadRoute: false,
      handler: (req, reply) => sendAudio(req, reply, deps),
    });
    api.patch(tracks + "/:id", (req) => audioSvc.patch(params.parse(req.params).id, AudioPatchSchema.parse(req.body)));
    api.patch(tracks, (req) => audioSvc.batch(AudioBatchSchema.parse(req.body)));
    api.delete(tracks + "/:id", (req) => {
      audioSvc.delete(params.parse(req.params).id);
      return { deleted: true };
    });

    api.get(tracks + "/:id/links", (req) => audioSvc.trackLinks(params.parse(req.params).id));
    api.get(links, (req) => audioSvc.links(campaign(req.params)));
    api.post(links, (req, reply) => {
      const campaignId = campaign(req.params);
      const input = linkRequest.parse(req.body);
      if (input.documentId && documentsSvc.get(input.documentId)?.campaignId !== campaignId) {
        throw new AudioError(404, "Выберите карточку этой кампании.");
      }
      return reply.code(201).send(audioSvc.link({ campaignId, ...input }));
    });
    api.delete(links + "/:linkId", (req) => {
      const { linkId } = params.extend({ linkId: AudioIdSchema }).parse(req.params);
      audioSvc.unlink(campaign(req.params), linkId);
      return { deleted: true };
    });

    api.post("/api/audio/search", (req) => {
      const { text, campaignId, ids } = searchRequest.parse(req.body);
      if (campaignId) campaign({ id: campaignId });
      return searchTracks(deps, text, campaignId, ids);
    });
    api.post(tracks + "/suggest-tags", (req) => {
      const { ids, campaignId } = tagRequest.parse(req.body);
      if (campaignId) campaign({ id: campaignId });
      return suggestTags(deps, ids, campaignId);
    });
    api.post("/api/campaigns/:id/audio/suggest", async (req) => {
      const campaignId = campaign(req.params);
      const { sessionId, history, previousScene, combat, local } = sceneRequest.parse(req.body);
      const session = documentsSvc.get(sessionId);
      if (session?.campaignId !== campaignId || session.type !== "session") {
        throw new AudioError(404, "Выберите игровую сессию этой кампании.");
      }
      const conversation = conversationsSvc.getOrCreateForDocument(campaignId, sessionId);
      if (local) {
        const saved = liveSvc.scene(sessionId);
        const last = tableCue(saved.lastSignal?.key);
        // Ранее сыгранные сессии могут содержать только журнал. Сценарий
        // описывает будущее, по нему не начинаем бой и не раскрываем развязку.
        const cue = saved.lastSignal ? last : liveSvc.recentEventTitles(sessionId, conversation.id, 6)
          .map((title) => readSituation(title).cue).find((item) => item !== undefined);
        const scene: AudioSuggestion["scene"] = cue ? {
          scene: cue.scene, moment: cue.moment, documents: saved.documents, situation: cue.key,
          moods: cue.moods, energy: cue.energy, reason: cue.title,
        } : {
          scene: previousScene ?? "exploration", moment: null, documents: [],
          moods: ["calm"], energy: 2, reason: "Фоновая музыка до первой смены сцены",
        };
        const tracks = audioSvc.list().filter((t) => matchesAtmosphere(t, scene.scene, scene.moods, scene.situation));
        return { scene, tracks: pickAudio(scene, tracks, audioSvc.links(campaignId), history).slice(0, 5) };
      }
      const scene = await suggestScene(deps, session, conversationsSvc.listMessages(conversation.id), liveSvc.events(sessionId),
        audioSvc.themeCards(campaignId), previousScene, combat);
      return { scene, tracks: pickAudio(scene, audioSvc.list(), audioSvc.links(campaignId), history).slice(0, 5) };
    });
  });
}
