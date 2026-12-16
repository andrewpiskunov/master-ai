import { afterEach, expect, it, vi } from "vitest";
import { liveApi } from "./live.js";

afterEach(() => vi.unstubAllGlobals());

it("отправляет WAV с параметрами времени речи, не меняет регистр идентификатора сессии", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ utterance: null, skipped: "echo" }));
  vi.stubGlobal("fetch", fetch);
  const bytes = new ArrayBuffer(8);
  const signal = new AbortController().signal;
  expect(await liveApi.recognize("A/B", "table", 300, 1800, bytes, signal)).toEqual({ utterance: null, skipped: "echo" });
  const [url, options] = fetch.mock.calls[0];
  const [path, query] = url.split("?");
  expect(path).toBe("/api/documents/A%2FB/live/utterances");
  expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
    source: "table", startedAt: "1970-01-01T00:00:00.300Z", endedAt: "1970-01-01T00:00:01.800Z",
  });
  expect(options).toEqual({ method: "POST", body: bytes, headers: { "content-type": "audio/wav" }, signal });
});

it("принимает 204, сообщает об ошибке удаления, отклоняет некорректный анализ", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 500 })).mockResolvedValueOnce(Response.json({ status: "done" }));
  vi.stubGlobal("fetch", fetch);
  await liveApi.remove("s", "1/2");
  expect(fetch).toHaveBeenCalledWith("/api/documents/s/live/utterances/1%2F2", { method: "DELETE" });
  await expect(liveApi.clear("s")).rejects.toThrow("Повторите попытку");
  await expect(liveApi.analyze("s", true, new AbortController().signal)).rejects.toThrow();
});
