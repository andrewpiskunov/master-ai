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

export const AudioTrackSchema = z.object({
  id: z.string(),
  // file — загружен мастером, bundle — из комплекта, youtube — официальный плеер.
  source: z.enum(["file", "bundle", "youtube"]),
  kind: z.enum(["music", "ambient", "effect"]),
  title: z.string().min(1).max(300),
  artist: z.string().max(300).nullable(),
  album: z.string().max(300).nullable(),
  mimeType: z.string().nullable(),
  size: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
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
