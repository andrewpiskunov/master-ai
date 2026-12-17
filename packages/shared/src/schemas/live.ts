import { z } from "zod";
import { AudioMoodSchema, AudioSceneSchema } from "./audio.js";

// Голосовой режим сессии. Звук сервер не хранит: после распознавания остаётся только текст.

// В расшифровке table объединяет игроков за столом и в звонке.
export const SpeechSourceSchema = z.enum(["gm", "table"]);
export type SpeechSource = z.infer<typeof SpeechSourceSchema>;

// Одна реплика: фрагмент речи между паузами.
export const UtteranceSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  source: SpeechSourceSchema,
  // Кто говорит: персонаж или игрок. null — подпись по источнику («Мастер», «Игроки»).
  speaker: z.string().max(120).nullable(),
  // Имя остаётся в speaker после переименования или удаления карточки.
  characterId: z.string().min(1).max(100).nullish(),
  level: z.number().min(0).max(1).nullish(),
  // Мастер может явно вернуть общую подпись, даже если ИИ предлагает имя.
  speakerEdited: z.boolean().optional(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
  text: z.string().max(4_000),
  // Относится ли к игре. null — реплику ещё не анализировали.
  relevant: z.boolean().nullable(),
  // Реплика устарела раньше, чем дошла до анализа. Это не то же самое, что разговор вне игры.
  missed: z.boolean().optional(),
});
export type Utterance = z.infer<typeof UtteranceSchema>;

export const LiveEventSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  at: z.string().datetime(),
  title: z.string().min(1).max(200),
  important: z.boolean(),
});
export type LiveEvent = z.infer<typeof LiveEventSchema>;

// Последнее наблюдение и ведущее действие могут различаться. Например,
// во время допроса пошёл дождь. Его можно предложить как фоновый звук.
export const SceneDetailsSchema = z.object({
  focus: z.string().max(48),
  activity: z.string().max(48).optional(),
  place: z.string().max(200).optional(),
  site: z.string().max(48).optional(),
  weather: z.string().max(48).optional(),
  time: z.string().max(48).optional(),
  mood: AudioMoodSchema.optional(),
  danger: z.number().int().min(0).max(5),
  important: z.boolean(),
  id: z.string().optional(),
  at: z.string().datetime().optional(),
});
export type SceneDetails = z.infer<typeof SceneDetailsSchema>;

// Ответ на отправленный фрагмент: реплика или причина, по которой она не сохранена.
export const UtteranceResultSchema = z.object({
  utterance: UtteranceSchema.nullable(),
  // noise — тишина или выдумка распознавания, echo — речь мастера в общем микрофоне,
  // cleared — мастер удалил расшифровку, пока фрагмент распознавался.
  skipped: z.enum(["noise", "echo", "cleared"]).nullable(),
  // Копии той же речи, удалённые после распознавания другого входа.
  replacedIds: z.array(z.string()).default([]),
  // Локальное решение приходит вместе с текстом, до фонового анализа.
  signal: z.string().optional(),
  details: SceneDetailsSchema.optional(),
  documents: z.array(z.string()).max(20).optional(),
  event: LiveEventSchema.optional(),
  // Фраза дала новые предложения. Их список клиент запрашивает отдельно.
  suggested: z.boolean().optional(),
});
export type UtteranceResult = z.infer<typeof UtteranceResultSchema>;

// Сервер распознавания с API вида /v1/audio/transcriptions: облачный или локальный.
export const SpeechSettingsSchema = z.object({
  baseUrl: z.string().url().max(500),
  path: z.string().regex(/^\//, "Путь начинается с /").max(200).default("/v1/audio/transcriptions"),
  model: z.string().max(200).default(""),
  language: z.string().max(10).default("ru"),
});
export type SpeechSettings = z.infer<typeof SpeechSettingsSchema>;
export const LocalModelSchema = z.enum(["gigaam-v4", "parakeet-v3", "whisper-turbo"]);
export type LocalModel = z.infer<typeof LocalModelSchema>;
export const SpeechModelSchema = LocalModelSchema.or(z.literal("cloud"));
export type SpeechModel = z.infer<typeof SpeechModelSchema>;
export const speechLanguages = {
  "": "Автоопределение", ru: "Русский", en: "English", uk: "Українська", be: "Беларуская", kk: "Қазақша",
  de: "Deutsch", fr: "Français", es: "Español", it: "Italiano", pl: "Polski", pt: "Português", cs: "Čeština",
  zh: "中文", ja: "日本語",
};

export type SpeechCatalogItem = {
  id: LocalModel; name: string; url: string; size: number; installed: boolean; compatible: boolean;
  error?: string;
};
export type SpeechProgress = { model: LocalModel; bytes: number; total: number; checking: boolean };

// Ключ в браузер не возвращается, только признак, что он задан.
export type SpeechSettingsView = {
  settings: SpeechSettings | null; hasApiKey: boolean; local: boolean; fingerprint: string | null;
  active: SpeechModel | null;
  language: string;
  models: SpeechCatalogItem[];
  progress?: SpeechProgress;
  unavailable?: string;
};

export function isLocalSpeechServer(url: URL): boolean {
  return url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
}

export function speechServer(baseUrl: string): URL | null {
  if (!/^https?:\/\//i.test(baseUrl) || /[?#\\\s]/.test(baseUrl)) return null;
  try {
    const url = new URL(baseUrl);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

export const SpeechUpdateSchema = z.object({
  settings: SpeechSettingsSchema.strict().refine(({ baseUrl, path }) =>
    speechServer(baseUrl) && !path.startsWith("//") && !/[?#\\\s]/.test(path)),
  apiKey: z.string().trim().min(1).max(4096).regex(/^[!-~]+$/).nullable().optional(),
}).strict();
export type SpeechUpdate = z.infer<typeof SpeechUpdateSchema>;

export const SuggestionGroupSchema = z.enum(["combat", "check", "card", "idea", "music", "image", "note"]);
export type SuggestionGroup = z.infer<typeof SuggestionGroupSchema>;

// Настройки живого режима для одной сессии. Без вопроса по умолчанию меняется только
// музыка. Записи в журнал, карточки и картинки ждут решения мастера.
export const LiveSettingsSchema = z.object({
  hints: z.boolean().default(true),
  journal: z.boolean().default(false),
  music: z.boolean().default(true),
  earlyMusic: z.boolean().optional(),
  autoImages: z.boolean().optional(),
  autoCards: z.boolean().optional(),
  // О чём мастер просил не напоминать.
  mute: z.array(SuggestionGroupSchema).max(7).optional(),
  // Не чаще одного анализа за это время, секунды.
  intervalSec: z.number().int().min(10).max(300).default(20),
});
export type LiveSettings = z.infer<typeof LiveSettingsSchema>;

// Что сейчас происходит за столом: обновляется после каждого анализа.
export const LiveSceneSchema = z.object({
  details: SceneDetailsSchema.optional(),
  summary: z.string().max(2_000).default(""),
  confidence: z.number().min(0).max(1).optional(),
  scene: AudioSceneSchema.nullable().default(null),
  moods: z.array(AudioMoodSchema).max(3).default([]),
  energy: z.number().int().min(1).max(5).nullable().default(null),
  // Карточки, которые сейчас в сцене: персонажи, место, сама сцена. По ним включаются закреплённые темы.
  documents: z.array(z.string()).max(20).default([]),
  // Порядок задаётся временем речи, а не порядком ответов от разных микрофонов.
  lastSignal: z.object({ key: z.string(), id: z.string(), at: z.string().datetime() }).optional(),
});
export type LiveScene = z.infer<typeof LiveSceneSchema>;

export const LiveMomentSchema = z.enum(["action", "check", "combat_start", "combat_end", "scene_change"]);
export type LiveMoment = z.infer<typeof LiveMomentSchema>;

// Подсказка мастеру: что происходит, какая проверка подходит и чем может кончиться.
export const LiveHintSchema = z.object({
  id: z.string(),
  moment: LiveMomentSchema,
  title: z.string().min(1).max(160),
  // Проверка в терминах системы: «Сила (Атлетика), СЛ 13».
  check: z.string().max(300).default(""),
  // Проверка из описания системы, к которой относятся исходы. null — модель её не назвала.
  checkId: z.string().nullable().optional(),
  // Карточку берём из реплики с личного входа, а не из ответа модели.
  characterId: UtteranceSchema.shape.characterId,
  outcomes: z.array(z.object({ name: z.string().min(1).max(80), text: z.string().min(1).max(600) })).max(4).default([]),
  // Раздел правил, на который опирается подсказка. Название и страницу берём из базы, а не из ответа ИИ.
  rule: z.object({ id: z.string(), title: z.string(), page: z.number().int().nullable() }).nullable().default(null),
  createdAt: z.string().datetime(),
});
export type LiveHint = z.infer<typeof LiveHintSchema>;

// Состояние при открытии сессии.
export const LiveStateSchema = z.object({
  settings: LiveSettingsSchema,
  scene: LiveSceneSchema,
  utterances: z.array(UtteranceSchema),
  events: z.array(LiveEventSchema),
  // Растёт при удалении расшифровки. Фрагменты, записанные при прежнем значении, сервер не сохраняет.
  epoch: z.number().int().default(0),
});
export type LiveState = z.infer<typeof LiveStateSchema>;

// Итог одного анализа. status: done — сцена обновлена, idle — новой речи нет,
// busy — предыдущий анализ ещё идёт, failed — ИИ не ответил или ответ не разобрался.
export const LiveAnalysisSchema = z.object({
  status: z.enum(["done", "idle", "busy", "failed"]),
  moment: LiveMomentSchema.nullable().optional(),
  message: z.string().default(""),
  scene: LiveSceneSchema,
  events: z.array(LiveEventSchema).default([]),
  // Факт, который сменил сцену. Его может не быть в events, если журнал ведёт мастер.
  turn: LiveEventSchema.optional(),
  // Сколько новых предложений появилось. Сам список запрашивается отдельно.
  suggested: z.number().int().min(0).default(0),
  // Реплики, у которых изменились relevant или speaker.
  utterances: z.array(UtteranceSchema).default([]),
  // Сколько реплик ещё ждёт анализа и через сколько миллисекунд сервер примет следующий запуск.
  pending: z.number().int().min(0).default(0),
  retryAfterMs: z.number().int().min(0).nullable().default(null),
  // Сцена действительно оценена по игровой речи. false — разговор был не по игре или модель его не разобрала,
  // такой ответ не подтверждает смену музыки.
  sceneChecked: z.boolean().default(false),
});
export type LiveAnalysis = z.infer<typeof LiveAnalysisSchema>;
