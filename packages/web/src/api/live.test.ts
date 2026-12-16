import { afterEach, expect, it, vi } from "vitest";
import { liveApi } from "./live.js";

afterEach(() => vi.unstubAllGlobals());

it("добавляет к фрагменту игрока id карточки и уровень, в том числе нулевой", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ utterance: null, skipped: "noise" }));
  vi.stubGlobal("fetch", fetch);
  await liveApi.recognize("s", "table", 0, 1000, new ArrayBuffer(8), new AbortController().signal, {
    epoch: 0, fingerprint: "a".repeat(64), fragmentId: crypto.randomUUID(), characterId: "A & Б", level: 0,
  });
  const query = new URLSearchParams(fetch.mock.calls[0][0].split("?")[1]);
  expect(query.get("characterId")).toBe("A & Б");
  expect(query.get("level")).toBe("0");
});

it("отправляет WAV с параметрами времени речи, не меняет регистр идентификатора сессии", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ utterance: null, skipped: "echo", replacedIds: [] }));
  vi.stubGlobal("fetch", fetch);
  const bytes = new ArrayBuffer(8);
  const signal = new AbortController().signal;
  const ids = { epoch: 5, fingerprint: "a".repeat(64), fragmentId: crypto.randomUUID() };
  expect(await liveApi.recognize("A/B", "table", 300, 1800, bytes, signal, ids)).toEqual({ utterance: null, skipped: "echo", replacedIds: [] });
  const [url, options] = fetch.mock.calls[0];
  const [path, query] = url.split("?");
  expect(path).toBe("/api/documents/A%2FB/live/utterances");
  expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
    ...ids, epoch: "5", source: "table", startedAt: "1970-01-01T00:00:00.300Z", endedAt: "1970-01-01T00:00:01.800Z",
  });
  expect(options).toEqual({ method: "POST", body: bytes, headers: { "content-type": "audio/wav" }, signal });
});

it("передаёт причину сбоя от сервера, отклоняет некорректный анализ", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ deleted: true }))
    .mockResolvedValueOnce(Response.json({ error: "Сессия не найдена." }, { status: 404 })).mockResolvedValueOnce(Response.json({ status: "done" }));
  vi.stubGlobal("fetch", fetch);
  await liveApi.remove("s", "1/2");
  expect(fetch).toHaveBeenCalledWith("/api/documents/s/live/utterances/1%2F2", { method: "DELETE" });
  await expect(liveApi.clear("s")).rejects.toThrow("Сессия не найдена.");
  await expect(liveApi.analyze("s", true, new AbortController().signal)).rejects.toThrow();
});

it("удаляет сводку только при явном выборе и возвращает поколение", async () => {
  const fetch = vi.fn(async () => Response.json({ deleted: true, epoch: 5 }));
  vi.stubGlobal("fetch", fetch);
  await liveApi.clear("s", false);
  expect(fetch).toHaveBeenLastCalledWith("/api/documents/s/live/utterances", { method: "DELETE" });
  expect(await liveApi.clear("s", true)).toMatchObject({ epoch: 5 });
  expect(fetch).toHaveBeenLastCalledWith("/api/documents/s/live/utterances?scene=1", { method: "DELETE" });
});
