import { afterEach, describe, it, expect, vi } from "vitest";
import type { LlmSettings } from "@master-ai/shared";
import { providerForCampaign } from "./resolve.js";
import type { LLMProvider } from "./provider.js";
import { CliProvider } from "./cli.js";
import { OpenAIProvider } from "./openai.js";
import { FakeProvider } from "./fake.js";

const fallback = new FakeProvider([""]);
const cli = (llmSettings: LlmSettings = {}) => ({ llmProvider: "cli" as const, llmSettings });
const openai = (llmSettings: LlmSettings = {}) => ({ llmProvider: "openai" as const, llmSettings });

afterEach(() => vi.unstubAllGlobals());

// Модель и адрес, с которыми провайдер на самом деле обращается к API.
async function requested(provider: LLMProvider) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("data: [DONE]\n\n", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  for await (const _ of provider.complete({ messages: [{ role: "user", content: "привет" }] })) { /* читаем до конца */ }
  const [url, init] = fetchMock.mock.calls[0];
  return { url, model: JSON.parse(init.body as string).model, authorization: (init.headers as Record<string, string>).authorization };
}

describe("providerForCampaign", () => {
  it("openai с ключом → OpenAIProvider", () => {
    expect(providerForCampaign(openai({ apiKey: "sk-1" }), fallback)).toBeInstanceOf(OpenAIProvider);
  });

  it("openai без ключа → провайдер по умолчанию", () => {
    expect(providerForCampaign(openai(), fallback)).toBe(fallback);
  });

  it("cli и неизвестная кампания → провайдер по умолчанию", () => {
    expect(providerForCampaign(cli(), fallback)).toBe(fallback);
    expect(providerForCampaign(undefined, fallback)).toBe(fallback);
  });
});

describe("быстрая модель", () => {
  it("без отдельной настройки совпадает с моделью кампании", async () => {
    expect(providerForCampaign(cli(), fallback, "fast")).toBe(fallback);
    const provider = providerForCampaign(openai({ apiKey: "sk-1", model: "big" }), fallback, "fast");
    expect((await requested(provider)).model).toBe("big");
  });

  it("применяет быстрые параметры CLI без отдельной модели и при отсутствии ключа API", () => {
    const fast = new FakeProvider([]);
    const forFastTasks = vi.fn(() => fast);
    const provider = Object.assign(new FakeProvider([]), { forFastTasks });
    for (const campaign of [cli(), openai(), undefined]) {
      expect(providerForCampaign(campaign, provider, "fast")).toBe(fast);
      expect(forFastTasks).toHaveBeenLastCalledWith({ provider: "cli" });
      expect(providerForCampaign(campaign, provider)).toBe(provider);
    }
    expect(forFastTasks).toHaveBeenCalledTimes(3);
  });

  it("меняет модель только у быстрых задач, ключ и адрес берёт у кампании", async () => {
    const campaign = openai({ apiKey: "sk-1", model: "big", baseUrl: "https://host/v1", fast: { provider: "openai", model: "small" } });
    expect(await requested(providerForCampaign(campaign, fallback, "fast"))).toEqual({
      url: "https://host/v1/chat/completions", model: "small", authorization: "Bearer sk-1",
    });
    expect((await requested(providerForCampaign(campaign, fallback, "main"))).model).toBe("big");
  });

  it("кампания на CLI может отдать быстрые задачи в API", () => {
    const campaign = cli({ apiKey: "sk-1", fast: { provider: "openai", model: "small" } });
    expect(providerForCampaign(campaign, fallback, "fast")).toBeInstanceOf(OpenAIProvider);
    expect(providerForCampaign(campaign, fallback)).toBe(fallback);
  });

  it("передаёт модель в CLI, а неизвестную команду оставляет как есть", () => {
    const campaign = openai({ apiKey: "sk-1", fast: { provider: "cli", model: "haiku" } });
    const claude = new CliProvider({ command: "claude", args: ["-p"] });
    const fast = providerForCampaign(campaign, claude, "fast");
    expect(fast).toBeInstanceOf(CliProvider);
    expect(fast).not.toBe(claude);
    const custom = new CliProvider({ command: "my-llm", args: [] });
    expect(providerForCampaign(campaign, custom, "fast")).toBe(custom);
  });

  it("быстрый API без ключа → провайдер по умолчанию", () => {
    expect(providerForCampaign(cli({ fast: { provider: "openai", model: "small" } }), fallback, "fast")).toBe(fallback);
  });
});
