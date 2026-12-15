import { describe, it, expect } from "vitest";
import { createDb } from "../db/client.js";
import { CampaignService } from "./campaigns.js";

function makeService() {
  const { db } = createDb(":memory:");
  return new CampaignService(db);
}

describe("CampaignService", () => {
  it("create возвращает кампанию с id и createdAt", () => {
    const svc = makeService();
    const c = svc.create({ name: "Город Солнца" });
    expect(c.id).toMatch(/.+/);
    expect(c.name).toBe("Город Солнца");
    expect(c.system).toBeNull();
    expect(c.createdAt).toMatch(/^\d{4}-/);
  });

  it("list возвращает созданные кампании", () => {
    const svc = makeService();
    svc.create({ name: "A" });
    svc.create({ name: "B" });
    expect(svc.list()).toHaveLength(2);
  });

  it("get возвращает кампанию по id или undefined", () => {
    const svc = makeService();
    const c = svc.create({ name: "A" });
    expect(svc.get(c.id)?.name).toBe("A");
    expect(svc.get("nope")).toBeUndefined();
  });

  it("хранит ключ нейросети, но не отдаёт его наружу", () => {
    const svc = makeService();
    const { id } = svc.create({ name: "A" });
    const updated = svc.update(id, { llmSettings: { apiKey: " sk-1 ", model: "big" } });
    expect(updated?.llmSettings).toEqual({ model: "big", hasApiKey: true });
    expect(JSON.stringify([svc.get(id), svc.list()])).not.toContain("sk-1");
    expect(svc.llmConfig(id)?.llmSettings.apiKey).toBe("sk-1");
  });

  it("сохраняет ключ при правке других настроек, заменяет и удаляет по явной команде", () => {
    const svc = makeService();
    const { id } = svc.create({ name: "A" });
    const key = () => svc.llmConfig(id)?.llmSettings.apiKey;
    svc.update(id, { llmSettings: { apiKey: "sk-1", model: "big" } });
    svc.update(id, { llmSettings: { fast: { provider: "openai", model: "small" } } });
    expect(svc.llmConfig(id)?.llmSettings).toEqual({ apiKey: "sk-1", fast: { provider: "openai", model: "small" } });
    svc.update(id, { llmSettings: { apiKey: "sk-2" } });
    expect(key()).toBe("sk-2");
    expect(svc.update(id, { llmSettings: { apiKey: "" } })?.llmSettings).toEqual({});
    expect(key()).toBeUndefined();
  });
});
