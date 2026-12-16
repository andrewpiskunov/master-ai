import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/llm/config", () => {
  it.each([
    { command: undefined, name: "Claude Code", executable: "claude", supportsModel: true, supportsFastMode: false },
    { command: "codex", name: "Codex", executable: "codex", supportsModel: true, supportsFastMode: true },
    { command: "/usr/local/bin/codex", name: "Codex", executable: "codex", supportsModel: true, supportsFastMode: true },
    { command: "C:\\Tools\\codex.cmd", name: "Codex", executable: "codex.cmd", supportsModel: true, supportsFastMode: true },
    { command: "llm", name: "llm", executable: "llm", supportsModel: false, supportsFastMode: false },
  ])("показывает $name для настроенной команды $command без аргументов и секретов", async ({ command, name, executable, supportsModel, supportsFastMode }) => {
    vi.stubEnv("MASTER_AI_LLM_CMD", command);
    vi.stubEnv("MASTER_AI_LLM_ARGS", "--api-key=private-test-value");
    const { db, sqlite } = createDb(":memory:");
    const app = buildApp({ db, llm: new FakeProvider([]) });
    try {
      const response = await app.inject({ method: "GET", url: "/api/llm/config" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ cli: { name, command: executable, supportsModel, supportsFastMode } });
    } finally {
      await app.close();
      sqlite.close();
    }
  });

  it("возвращает конфигурацию запущенного приложения, а не изменившееся окружение", async () => {
    vi.stubEnv("MASTER_AI_LLM_CMD", "codex");
    const { db, sqlite } = createDb(":memory:");
    const app = buildApp({ db, llm: new FakeProvider([]) });
    vi.stubEnv("MASTER_AI_LLM_CMD", "claude");
    try {
      const response = await app.inject({ method: "GET", url: "/api/llm/config" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ cli: { name: "Codex", command: "codex", supportsModel: true, supportsFastMode: true } });
    } finally {
      await app.close();
      sqlite.close();
    }
  });
});

describe("GET /api/campaigns/:id/llm-models", () => {
  it("отдаёт модели для переписки по сохранённому ключу, новые первыми, и не раскрывает ключ при сбое", async () => {
    const { db, sqlite } = createDb(":memory:");
    const app = buildApp({ db, llm: new FakeProvider([]) });
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const { id } = (await app.inject({ method: "POST", url: "/api/campaigns", payload: { name: "Порт" } })).json();
      const models = () => app.inject(`/api/campaigns/${id}/llm-models`);
      expect((await app.inject("/api/campaigns/нет/llm-models")).statusCode).toBe(404);
      expect((await models()).json()).toEqual({ models: [] });
      expect(fetch).not.toHaveBeenCalled();
      const apiKey = "private-test-value";
      await app.inject({ method: "PATCH", url: `/api/campaigns/${id}`, payload: { llmSettings: { apiKey, baseUrl: "https://llm.example/v1/" } } });
      const data = [{ id: "старая", created: 1 }, { id: "text-embedding-3", created: 9 }, { id: "новая", created: 5 }, { id: "без-даты" }, { id: "whisper-1" }];
      fetch.mockResolvedValueOnce(Response.json({ data }));
      expect((await models()).json()).toEqual({ models: ["новая", "старая", "без-даты"] });
      expect(fetch).toHaveBeenLastCalledWith("https://llm.example/v1/models", expect.objectContaining({ headers: { authorization: "Bearer " + apiKey } }));
      for (const answer of [Response.json({ error: apiKey }, { status: 401 }), Response.json({ models: [] })]) {
        fetch.mockResolvedValueOnce(answer);
        const failed = await models();
        expect(failed.statusCode).toBe(502);
        expect(failed.body).not.toContain(apiKey);
      }
    } finally {
      fetch.mockRestore();
      await app.close();
      sqlite.close();
    }
  });
});
