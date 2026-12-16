import { z } from "zod";
import { ImageAttachmentSchema } from "./images.js";

export const RealismSchema = z.enum(["stylized", "balanced", "realistic"]);
export type Realism = z.infer<typeof RealismSchema>;

// Нейросеть кампании: локальный Claude Code (cli) или OpenAI-совместимый API.
export const LlmProviderSchema = z.enum(["cli", "openai"]);
export type LlmProviderKind = z.infer<typeof LlmProviderSchema>;

// Отдельная модель для быстрых задач. Подключение к API (ключ и адрес) общее с кампанией.
export const FastLlmSettingsSchema = z.object({
  provider: LlmProviderSchema,
  // Для CLI имя уходит аргументом команды, поэтому не принимаем пробелы и ведущий дефис.
  model: z.string().regex(/^[^\s-]\S*$/, "Название модели указано с ошибкой").max(200).optional(),
  // Ускоренный режим Codex: быстрее отвечает, но может быстрее расходовать лимиты.
  fastMode: z.boolean().optional(),
});
export type FastLlmSettings = z.infer<typeof FastLlmSettingsSchema>;

export function llmOrigin(baseUrl?: string): string | undefined {
  try {
    const url = new URL(baseUrl?.trim() || "https://api.openai.com/v1");
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch { return undefined; }
}

// Настройки в том виде, в каком их хранит сервер. Ключ наружу не отдаётся.
export const LlmSettingsSchema = z.object({
  // В патче: нет поля — сохранённый ключ остаётся, пустая строка — удаляется.
  apiKey: z.string().optional(),
  model: z.string().optional(),
  cliModel: FastLlmSettingsSchema.shape.model,
  // Базовый URL для OpenAI-совместимых API (OpenRouter, локальные модели и т.п.).
  baseUrl: z.string().optional(),
  // Нет поля — быстрые задачи выполняет та же модель, что и остальные.
  fast: FastLlmSettingsSchema.optional(),
});
export type LlmSettings = z.infer<typeof LlmSettingsSchema>;

// Настройки в ответах API: вместо ключа — только признак, что он сохранён.
export const PublicLlmSettingsSchema = LlmSettingsSchema.omit({ apiKey: true }).extend({ hasApiKey: z.boolean().optional() });
export type PublicLlmSettings = z.infer<typeof PublicLlmSettingsSchema>;

export const CampaignSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  // Подпись системы, введённая мастером. Выбранная система с правилами — systemId.
  system: z.string().nullable(),
  systemId: z.string().nullable().optional(),
  description: z.string().nullable(),
  realism: RealismSchema,
  llmProvider: LlmProviderSchema,
  llmSettings: PublicLlmSettingsSchema,
  createdAt: z.string(),
  updatedAt: z.string().optional(),
  cover: ImageAttachmentSchema.nullable().optional(),
});
export type Campaign = z.infer<typeof CampaignSchema>;

export const NewCampaignSchema = z.object({
  name: z.string().min(1),
  system: z.string().nullable().optional(),
  systemId: z.string().min(1).max(100).nullable().optional(),
  description: z.string().nullable().optional(),
  realism: RealismSchema.optional(),
});
export type NewCampaign = z.infer<typeof NewCampaignSchema>;

export const CampaignPatchSchema = z.object({
  name: z.string().min(1).optional(),
  system: z.string().nullable().optional(),
  systemId: NewCampaignSchema.shape.systemId,
  sheetTransfer: z.object({
    sourceId: z.string().min(1).max(100),
    revision: z.string().regex(/^[0-9a-f]{64}$/),
    selected: z.array(z.string().min(1).max(100)),
  }).strict().optional(),
  description: z.string().nullable().optional(),
  realism: RealismSchema.optional(),
  llmProvider: LlmProviderSchema.optional(),
  llmSettings: LlmSettingsSchema.optional(),
});
export type CampaignPatch = z.infer<typeof CampaignPatchSchema>;

// Подсказка для промта ИИ: насколько «реалистичным» должен быть тон материалов.
export function realismHint(realism: Realism): string {
  switch (realism) {
    case "stylized":
      return "Тон — стилизованный, героический и яркий: смелые образы, выразительные детали, без приземлённости.";
    case "realistic":
      return "Тон — приземлённый и реалистичный: достоверная логика, последствия, бытовые детали, минимум пафоса и условностей.";
    default:
      return "Тон — сбалансированный: живо и образно, но с правдоподобной логикой и последствиями.";
  }
}
