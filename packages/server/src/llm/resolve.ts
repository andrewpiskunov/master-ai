import type { CampaignLlmConfig } from "../services/campaigns.js";
import type { LLMProvider } from "./provider.js";
import { OpenAIProvider } from "./openai.js";

// fast — короткие задачи, где скорость важнее глубины ответа.
export type LlmTask = "main" | "fast";

// Нейросеть кампании: openai с заполненным ключом — OpenAI-провайдер,
// иначе — провайдер по умолчанию (Claude Code CLI). Для быстрых задач
// действует отдельная модель, если мастер её выбрал.
export function providerForCampaign(campaign: CampaignLlmConfig | undefined, fallback: LLMProvider, task: LlmTask = "main"): LLMProvider {
  const { apiKey, baseUrl, model, fast: fastSettings } = campaign?.llmSettings ?? {};
  const fast = task === "fast" ? fastSettings : undefined;
  if ((fast?.provider ?? campaign?.llmProvider) === "openai" && apiKey?.trim()) {
    return new OpenAIProvider({ apiKey: apiKey.trim(), model: fast?.model || model, baseUrl });
  }
  if (task !== "fast") return fallback;
  return fallback.forFastTasks?.(fast?.provider === "cli" ? fast : { provider: "cli" }) ?? fallback;
}

// Сводки и проверки: обычная модель с её уровнем рассуждений, но без инструментов CLI.
export function textOnly(provider: LLMProvider): LLMProvider {
  return provider.withoutTools?.() ?? provider;
}
