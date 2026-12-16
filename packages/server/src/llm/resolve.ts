import type { CampaignLlmConfig } from "../services/campaigns.js";
import type { LLMProvider } from "./provider.js";
import { OpenAIProvider } from "./openai.js";

// fast — короткие задачи, где скорость важнее глубины ответа.
export type LlmTask = "main" | "fast";

// Нейросеть кампании: openai с заполненным ключом — OpenAI-провайдер,
// иначе — провайдер по умолчанию (Claude Code CLI). Для быстрых задач
// действует отдельная модель, если мастер её выбрал.
export function providerForCampaign(campaign: CampaignLlmConfig | undefined, fallback: LLMProvider, task: LlmTask = "main"): LLMProvider {
  if (!campaign) return fallback;
  const { apiKey, baseUrl, model, fast: fastSettings } = campaign.llmSettings;
  const fast = task === "fast" ? fastSettings : undefined;
  if ((fast?.provider ?? campaign.llmProvider) === "openai") {
    return apiKey?.trim() ? new OpenAIProvider({ apiKey: apiKey.trim(), model: fast?.model || model, baseUrl }) : fallback;
  }
  const { cliModel } = campaign.llmSettings;
  if (!fast && cliModel && fallback.withModel) return fallback.withModel(cliModel);
  return (fast && fallback.forFastTasks?.(fast)) ?? fallback;
}
