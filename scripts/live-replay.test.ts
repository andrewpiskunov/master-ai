import { afterEach, expect, it, vi } from "vitest";
import { latencySummary, replayApi } from "./live-replay.options.js";

afterEach(() => vi.unstubAllGlobals());

const config = { LIVE_API_BASE_URL: "https://example.invalid/v1/", LIVE_API_KEY: "test-secret", LIVE_API_MODEL: "demo" };

it("использует прямой API только по флагу и не показывает ключ в ошибках настроек", () => {
  expect(replayApi([], config)).toBeUndefined();
  expect(() => replayApi(["--api", "--real=x"], config)).toThrow("один режим");
  expect(() => replayApi(["--api"], { ...config, LIVE_API_MODEL: "" })).toThrow("LIVE_API_MODEL");
  expect(() => replayApi(["--api"], { ...config, LIVE_API_BASE_URL: config.LIVE_API_KEY })).toThrow(
    /^Проверьте LIVE_API_BASE_URL\. Нужен адрес HTTP или HTTPS без ключа и параметров\.$/,
  );
});

it("передаёт ключ в заголовке, модель в теле запроса и читает поток API", async () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response('data: {"choices":[{"delta":{"content":"готово"}}]}\n\ndata: [DONE]\n\n'));
  vi.stubGlobal("fetch", fetchMock);
  const provider = replayApi(["--api"], config)!;
  let text = "";
  for await (const chunk of provider.complete({ messages: [{ role: "user", content: "Тест" }] })) text += chunk;
  expect(text).toBe("готово");
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("https://example.invalid/v1/chat/completions");
  expect(init.headers).toMatchObject({ authorization: "Bearer test-secret" });
  expect(JSON.parse(String(init.body))).toMatchObject({ model: "demo" });
  expect(init.body).not.toContain(config.LIVE_API_KEY);
});

it("вычисляет медиану и P90 по порядковому номеру, учитывает пустую выборку", () => {
  expect(latencySummary([9, 3, 5, 6, 8, 1, 7, 2, 4, 10])).toContain("медиана 6 мс · P90 9 мс");
  expect(latencySummary([1, 9])).toContain("медиана 5 мс · P90 9 мс");
  expect(latencySummary([7])).toContain("медиана 7 мс · P90 7 мс");
  expect(latencySummary([])).toContain("Нет успешных");
});

it("стенд с --api проходит сцену, не печатает ключ даже в ответе модели и выводит задержки", async () => {
  const argv = process.argv;
  const exitCode = process.exitCode;
  const print = vi.spyOn(console, "log").mockImplementation(() => {});
  const answer = JSON.stringify({
    summary: "Сцена", utterances: [{ n: 1, relevant: true }, { n: 2, relevant: true }],
    events: [{ title: config.LIVE_API_KEY, n: 1 }],
  });
  const data = JSON.stringify({ choices: [{ delta: { content: answer } }] });
  const fetchMock = vi.fn(async () => new Response(`data: ${data}\n\ndata: [DONE]\n\n`));
  vi.stubGlobal("fetch", fetchMock);
  try {
    for (const [name, value] of Object.entries(config)) vi.stubEnv(name, value);
    process.argv = [argv[0], "live-replay.ts", "--api"];
    await import("./live-replay.js");
    const printed = print.mock.calls.flat().join(" ");
    expect(fetchMock).toHaveBeenCalledTimes(11);
    expect(printed).toContain("Прямой API");
    expect(printed).not.toContain(config.LIVE_API_KEY);
    expect(printed).toMatch(/медиана .*P90 .*успешных запросов 11/);
    expect(process.exitCode).toBe(exitCode);
  } finally {
    print.mockRestore();
    process.argv = argv;
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
  }
});
