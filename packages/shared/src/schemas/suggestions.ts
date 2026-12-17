import { z } from "zod";
import { AudioMoodSchema, AudioSceneSchema } from "./audio.js";
import { ImageAttachmentSchema } from "./images.js";
import { LiveHintSchema } from "./live.js";
import { NewEntityTypeSchema, TableActionSchema } from "./table-actions.js";

// Предложение помощника хранится на сервере до решения мастера. Новая запись
// в журнале или смена сцены его не убирают.
export const SuggestionStatusSchema = z.enum(["new", "later", "accepted", "dismissed", "expired"]);
export type SuggestionStatus = z.infer<typeof SuggestionStatusSchema>;
export const SuggestionSourceSchema = z.enum(["speech", "chat", "journal", "table"]);
export type SuggestionSource = z.infer<typeof SuggestionSourceSchema>;

const title = z.string().trim().min(1).max(200);
export const SuggestedFactSchema = z.object({
  id: z.string(), title, at: z.string().datetime(), important: z.boolean(),
});
export type SuggestedFact = z.infer<typeof SuggestedFactSchema>;

export const SuggestionDataSchema = z.discriminatedUnion("kind", [
  // changes — как изменение выглядело при создании. Если сейчас оно выглядит
  // иначе, трекер уже другой и применять его нельзя.
  z.object({ kind: z.literal("combat"), actions: z.array(TableActionSchema).min(1).max(8), changes: z.array(z.string()).min(1).max(12) }),
  z.object({ kind: z.literal("encounter"), names: z.array(z.string()).min(1).max(20) }),
  z.object({ kind: z.literal("entity"), type: NewEntityTypeSchema, title, text: z.string().max(2000), detail: z.string().max(1000).default("") }),
  z.object({ kind: z.literal("card"), documentId: z.string(), title, text: z.string().min(1).max(1000) }),
  z.object({ kind: z.literal("pin"), documentId: z.string(), title }),
  z.object({ kind: z.literal("check"), hint: LiveHintSchema }),
  z.object({ kind: z.literal("music"), scene: AudioSceneSchema, moods: z.array(AudioMoodSchema).max(3).default([]), situation: z.string().optional() }),
  // lineId — последняя реплика описания. По ней длинное описание дополняется следующей фразой.
  z.object({ kind: z.literal("image"), text: z.string().min(1).max(2000), lineId: z.string().optional() }),
  z.object({ kind: z.literal("idea"), title, options: z.array(z.string().min(1).max(300)).min(1).max(3) }),
  z.object({ kind: z.literal("note"), items: z.array(SuggestedFactSchema).min(1).max(30) }),
]);
export type SuggestionData = z.infer<typeof SuggestionDataSchema>;
export type SuggestionKind = SuggestionData["kind"];

export const SuggestionImageSchema = z.object({
  state: z.enum(["running", "done", "failed"]),
  image: ImageAttachmentSchema.optional(),
  error: z.string().optional(),
});
export const SuggestionSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  at: z.string().datetime(),
  status: SuggestionStatusSchema,
  source: SuggestionSourceSchema,
  // Реплика, из-за которой появилось предложение.
  reason: z.string().max(300).default(""),
  data: SuggestionDataSchema,
  // Что получилось после решения: карточка, картинка, выполнено без вопроса.
  result: z.object({
    documentId: z.string().optional(), existing: z.boolean().optional(),
    image: SuggestionImageSchema.optional(), auto: z.boolean().optional(),
  }).default({}),
  decidedAt: z.string().datetime().nullable().default(null),
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

export const SuggestionAcceptSchema = z.object({
  // entity: картинка для новой карточки или выбор уже существующей.
  portrait: z.boolean().optional(),
  documentId: z.string().min(1).max(100).optional(),
  title: title.optional(),
  text: z.string().trim().min(1).max(2000).optional(),
  // note: какие факты записать.
  ids: z.array(z.string()).max(30).optional(),
  // image: запуск без нажатия, с ограничением частоты на сервере.
  automatic: z.boolean().optional(),
}).strict();
export type SuggestionAccept = z.infer<typeof SuggestionAcceptSchema>;
