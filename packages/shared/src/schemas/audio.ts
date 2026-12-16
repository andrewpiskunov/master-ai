import { z } from "zod";

// Словарь меток общий для ручной разметки, предложений ИИ и подбора под сцену.
export const AUDIO_SCENES = {
  combat: "Бой", chase: "Погоня", travel: "Дорога", tavern: "Таверна", city: "Город", exploration: "Исследование",
  dungeon: "Подземелье", stealth: "Скрытность", ritual: "Ритуал", dialogue: "Разговор", rest: "Отдых", finale: "Финал",
} as const;
export const AUDIO_MOODS = {
  calm: "Спокойствие", tense: "Напряжение", dark: "Мрак", sad: "Грусть", heroic: "Героизм",
  mysterious: "Загадка", joyful: "Радость", scary: "Страх", epic: "Эпичность",
} as const;
export const AUDIO_GENRES = {
  fantasy: "Фэнтези", dark_fantasy: "Тёмное фэнтези", horror: "Ужасы", modern: "Современность",
  scifi: "Фантастика", historical: "История", postapoc: "Постапокалипсис",
} as const;

const keys = <T extends Record<string, string>>(dict: T) => Object.keys(dict) as [keyof T & string, ...(keyof T & string)[]];
export const AudioSceneSchema = z.enum(keys(AUDIO_SCENES));
export type AudioScene = z.infer<typeof AudioSceneSchema>;
export const AudioMoodSchema = z.enum(keys(AUDIO_MOODS));
export type AudioMood = z.infer<typeof AudioMoodSchema>;
export const AudioGenreSchema = z.enum(keys(AUDIO_GENRES));
export type AudioGenre = z.infer<typeof AudioGenreSchema>;

export const AudioTagsSchema = z.object({
  scenes: z.array(AudioSceneSchema).max(6).default([]),
  moods: z.array(AudioMoodSchema).max(6).default([]),
  genres: z.array(AudioGenreSchema).max(4).default([]),
  // 1 — едва слышный фон, 5 — самый напряжённый трек. null — ещё не оценили.
  energy: z.number().int().min(1).max(5).nullable().default(null),
  vocals: z.boolean().nullable().default(null),
});
export type AudioTags = z.infer<typeof AudioTagsSchema>;

export const AudioKindSchema = z.enum(["music", "ambient", "effect"]);
// Средняя громкость записи в дБ: по ней плеер выравнивает треки между собой.
export const AudioLoudnessSchema = z.number().min(-100).max(0);
export const YouTubeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
const sourceUrl = z.string().url().regex(/^https?:\/\//i);

export const AudioKitFileSchema = z.string().max(200)
  .regex(/^[\p{L}\p{N}_-][\p{L}\p{N} ._()-]*\.(mp3|m4a|aac|ogg|opus|flac|wav)$/iu)
  .refine((file) => !/^(con|prn|aux|nul|com\d|lpt\d) *\./i.test(file));
export const AudioKitEntrySchema = z.object({
  id: z.string().uuid(),
  file: AudioKitFileSchema,
  kind: AudioKindSchema,
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().max(300).nullable(),
  license: z.enum(["CC0-1.0", "CC-BY-3.0", "CC-BY-4.0"]),
  sourceUrl,
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  size: z.number().int().positive().safe(),
  mimeType: z.enum(["audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/flac", "audio/wav"]),
  durationMs: z.number().int().positive().safe(),
  loudness: AudioLoudnessSchema,
  tags: AudioTagsSchema.strict(),
}).strict().refine((entry) => entry.license === "CC0-1.0" || !!entry.artist, "Укажите автора для CC-BY.");
export type AudioKitEntry = z.infer<typeof AudioKitEntrySchema>;
export const AudioKitSchema = z.array(AudioKitEntrySchema);

export const AudioTrackSchema = z.object({
  id: z.string(),
  // file — загружен мастером, bundle — из комплекта, youtube — официальный плеер.
  source: z.enum(["file", "bundle", "youtube"]),
  kind: AudioKindSchema,
  externalId: YouTubeIdSchema.nullable(),
  sourceUrl: sourceUrl.nullable(),
  title: z.string().min(1).max(300),
  artist: z.string().max(300).nullable(),
  album: z.string().max(300).nullable(),
  mimeType: z.string().nullable(),
  size: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  loudness: AudioLoudnessSchema.nullable(),
  // Автор и лицензия трека из комплекта.
  attribution: z.string().nullable(),
  tags: AudioTagsSchema,
  // Метки проверил мастер: предложения ИИ их больше не меняют.
  tagsConfirmed: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AudioTrack = z.infer<typeof AudioTrackSchema>;

// Связь трека с кампанией: закрепить за всей кампанией или карточкой либо исключить.
export const AudioLinkSchema = z.object({
  id: z.string(),
  campaignId: z.string(),
  trackId: z.string(),
  documentId: z.string().nullable(),
  relation: z.enum(["pinned", "excluded"]),
});
export type AudioLink = z.infer<typeof AudioLinkSchema>;

export const AudioIdSchema = z.string().uuid();
export const AudioIdsSchema = z.array(AudioIdSchema).min(1).max(1000).transform((ids) => [...new Set(ids)]);
const tagLists = AudioTagsSchema.pick({ scenes: true, moods: true, genres: true }).partial().strict();

export const AudioPatchSchema = AudioTrackSchema.pick({
  artist: true, album: true, kind: true, tagsConfirmed: true,
}).extend({
  title: z.string().trim().min(1).max(300),
  durationMs: z.number().int().nonnegative().safe().nullable(),
  tags: AudioTagsSchema.partial().strict().refine((tags) => Object.keys(tags).length > 0),
}).partial().strict().refine((patch) => Object.keys(patch).length > 0);
export type AudioPatch = z.infer<typeof AudioPatchSchema>;

export const AudioBatchSchema = z.object({
  ids: AudioIdsSchema,
  add: tagLists.optional(),
  remove: tagLists.optional(),
  energy: AudioTagsSchema.shape.energy.removeDefault().optional(),
  vocals: AudioTagsSchema.shape.vocals.removeDefault().optional(),
}).strict().refine((p) => p.energy !== undefined || p.vocals !== undefined ||
  [p.add, p.remove].some((lists) => lists && Object.values(lists).some((list) => list.length)));
export type AudioBatch = z.infer<typeof AudioBatchSchema>;

export const AudioSceneRequestSchema = z.object({
  scene: AudioSceneSchema,
  moods: z.array(AudioMoodSchema).max(6),
  energy: z.number().int().min(1).max(5),
  genres: z.array(AudioGenreSchema).max(4).optional(),
  reason: z.string().trim().min(1).max(500),
});
export type AudioSceneRequest = z.infer<typeof AudioSceneRequestSchema>;
