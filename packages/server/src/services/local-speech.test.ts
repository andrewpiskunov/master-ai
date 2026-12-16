import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { LocalSpeech } from "./local-speech.js";
import { extract } from "./local-speech-install.js";
import { manifest, type Choice } from "./local-speech-manifest.js";
import { recoverProcess } from "./local-speech-windows.js";
import { SpeechStore } from "./speech-store.js";
import { bytesPerSecond, makeWav } from "./speech-wav.js";

const tmp = fileURLToPath(new URL("../../../../.superpowers/tmp/", import.meta.url));
// ZIP с двумя текстовыми файлами «test» в bin. Исполняется только тестовый сервер Node.
const zip = Buffer.from("UEsDBBQAAAAIABBVkF0Mfn/YBgAAAAQAAAAWAAAAYmluL3doaXNwZXItc2VydmVyLmV4ZStJLS4BAFBLAwQUAAAACAAQVZBdDH5/2AYAAAAEAAAADwAAAGJpbi93aGlzcGVyLmRsbCtJLS4BAFBLAQIUABQAAAAIABBVkF0Mfn/YBgAAAAQAAAAWAAAAAAAAAAAAAAAAAAAAAABiaW4vd2hpc3Blci1zZXJ2ZXIuZXhlUEsBAhQAFAAAAAgAEFWQXQx+f9gGAAAABAAAAA8AAAAAAAAAAAAAAAAAOgAAAGJpbi93aGlzcGVyLmRsbFBLBQYAAAAAAgACAIEAAABtAAAAAAA=", "base64");
const model = Buffer.from("test model");
const choice: Choice = { server: "cpu", model: "turbo" };
const artifact = (key: keyof typeof manifest, bytes: Buffer) => ({
  url: "https://example.test/" + key, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
});
const files = { cpu: artifact("cpu", zip), cuda: artifact("cuda", zip), turbo: artifact("turbo", model), small: artifact("small", model),
  base: artifact("base", model), large: artifact("large", model) };
const endpoint = "/api/local-speech";
const script = [
  "const port = Number(process.argv[process.argv.indexOf('--port') + 1]);",
  "require('node:http').createServer((req, res) => {",
  "  req.resume(); console.error('тайная реплика');",
  "  if (req.url !== '/v1/audio/transcriptions' || req.headers.authorization) res.statusCode = 400;",
  "  res.end(JSON.stringify({text: 'ответ'}));",
  "}).listen(port, '127.0.0.1');",
].join("\n");

async function setup(options: ConstructorParameters<typeof LocalSpeech>[2] = {}) {
  await mkdir(tmp, { recursive: true });
  const dir = await mkdtemp(join(tmp, "Моя игра "));
  const { db, sqlite } = createDb(":memory:");
  const children: ChildProcess[] = [];
  const start = vi.fn((_exe: string, args: string[], cwd: string) => {
    const child = spawn(process.execPath, ["-e", script, "--", ...args], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    return child;
  });
  const fetchFile = vi.fn(async (url: string | Request | URL, _init?: RequestInit) =>
    new Response(new Uint8Array(/cpu|cuda/.test(String(url)) ? zip : model)));
  const unpack = vi.fn(async (file: string, folder: string, signal: AbortSignal) => {
    if (process.platform === "win32") return extract(file, folder, signal);
    await mkdir(join(folder, "bin"));
    await writeFile(join(folder, "bin/whisper-server.exe"), "test");
    await writeFile(join(folder, "bin/whisper.dll"), "test");
  });
  const gpu = vi.fn(async () => "NVIDIA Test");
  const service = new LocalSpeech(db, dir, { files, fetchFile, unpack, gpu, spawn: start, supported: true, retryMs: 50, ...options });
  onTestFinished(async () => {
    await service.close();
    for (const child of children) if (child.exitCode === null && !child.killed) child.kill();
    sqlite.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  async function finished() {
    await vi.waitFor(async () => expect((await service.status()).progress).toBeNull(), { timeout: 5000 });
    return service.status();
  }
  async function install(input = choice) {
    service.install(input);
    expect(await finished()).toMatchObject({ installed: input, error: null });
  }
  return { db, service, dir, start, children, fetchFile, unpack, gpu, install, finished };
}

it("устанавливает из ZIP и проверяет тишиной на свободном порту, Fastify останавливает процесс", async () => {
  const { db, service, dir, start, children, fetchFile, gpu, finished } = await setup();
  const app = buildApp({ db, localSpeech: service, llm: new FakeProvider([]) });
  const post = (url: string, payload?: object) => app.inject({ method: "POST", url, payload });
  try {
    expect((await app.inject(endpoint)).json()).toMatchObject({ managed: true, gpu: "NVIDIA Test", installed: null, state: "stopped" });
    expect(fetchFile).not.toHaveBeenCalled();
    expect((await post(endpoint + "/install", choice)).json().progress).toMatchObject(choice);
    expect(await finished()).toMatchObject({ installed: choice, error: null });
    expect(start).not.toHaveBeenCalled();
    expect((await post("/api/speech/test")).json()).toMatchObject({ ok: true, ms: expect.any(Number) });
    expect((await post(endpoint + "/start")).json().state).toBe("running");
    expect(start).toHaveBeenCalledTimes(1);
    const [exe, args, cwd] = start.mock.calls[0];
    expect(exe).toBe(join(cwd, "whisper-server.exe"));
    expect(await readFile(exe, "utf8")).toBe("test");
    expect(resolve(cwd, args[1])).toBe(join(dir, "turbo.bin"));
    const config = new SpeechStore(db, service).config()!;
    const port = new URL(config.settings.baseUrl).port;
    expect(Number(port)).toBeGreaterThan(0);
    expect(args).toEqual(["-m", args[1], "-l", "ru", "--host", "127.0.0.1", "--port", port, "--inference-path", "/v1/audio/transcriptions"]);
    expect((await app.inject("/api/speech")).json()).toMatchObject({ managed: true, local: true, hasApiKey: false, settings: config.settings });
    expect((await app.inject(endpoint)).body).not.toContain("тайная реплика");
    expect(gpu).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(join(dir, "server.pid"), "utf8"))).toMatchObject({ pid: children[0].pid, exe });
    expect((await post(endpoint + "/stop")).json().state).toBe("stopped");
    expect(children[0].killed).toBe(true);
    expect((await post(endpoint + "/start")).json().state).toBe("running");
  } finally { await app.close(); }
  expect(children[1].killed).toBe(true);
  expect(existsSync(join(dir, "server.pid"))).toBe(false);
  expect(service.config()).toBeNull();
}, 15000);

it("отклоняет чужие адреса, ключи и лишние поля на всех маршрутах", async () => {
  const { db, service, fetchFile } = await setup();
  const app = buildApp({ db, localSpeech: service, llm: new FakeProvider([]) });
  try {
    for (const payload of [{ ...choice, url: "https://evil.test" }, { ...choice, server: "../" }, { ...choice, model: "new" }, {}]) {
      expect((await app.inject({ method: "POST", url: endpoint + "/install", payload })).statusCode).toBe(400);
    }
    for (const suffix of ["/start", "/stop", "/cancel", ""]) {
      expect((await app.inject({ method: suffix ? "POST" : "DELETE", url: endpoint + suffix, payload: choice })).statusCode).toBe(400);
    }
    expect((await app.inject(endpoint + "?model=turbo")).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: endpoint, payload: { managed: false, url: "" } })).statusCode).toBe(400);
    expect(fetchFile).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

it("не передаёт звук запасному серверу и сохраняет его ключ при смене режима, перезапуске и удалении", async () => {
  const { db, service, dir, install } = await setup();
  const app = buildApp({ db, localSpeech: service, llm: new FakeProvider([]) });
  const mode = (managed: boolean) => app.inject({ method: "PUT", url: endpoint, payload: { managed } });
  const other = { settings: { baseUrl: "https://example.test" }, apiKey: "test-secret" };
  const save = () => app.inject({ method: "PUT", url: "/api/speech", payload: other });
  try {
    expect((await mode(false)).json().managed).toBe(false);
    expect((await save()).json().hasApiKey).toBe(true);
    expect((await mode(true)).json().managed).toBe(true);
    expect((await save()).statusCode).toBe(409);
    expect(new SpeechStore(db, service).config()).toBeNull();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect((await app.inject({ method: "POST", url: "/api/speech/test" })).json()).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
    await install();
    const reopened = new LocalSpeech(db, dir, { supported: true, gpu: async () => null });
    expect(await reopened.status()).toMatchObject({ managed: true, installed: choice, state: "stopped" });
    expect((await app.inject({ method: "DELETE", url: endpoint })).json()).toMatchObject({ installed: null, managed: true });
    expect(existsSync(dir)).toBe(false);
    expect((await mode(false)).body).not.toContain(other.apiKey);
    expect(new SpeechStore(db, service).config()).toMatchObject(other);
    expect((await app.inject("/api/speech")).body).not.toContain(other.apiKey);
  } finally { vi.unstubAllGlobals(); await app.close(); }
});

it("не начинает загрузку на неподдерживаемой системе или если недостаточно места", async () => {
  const disabled = await setup({ supported: false });
  expect(await disabled.service.status()).toMatchObject({ supported: false, managed: false, gpu: null });
  expect(() => disabled.service.install(choice)).toThrow(/Windows x64/);
  expect(disabled.gpu).not.toHaveBeenCalled();
  const { service, fetchFile, finished } = await setup({ space: async () => 0 });
  service.install(choice);
  expect((await finished()).error).toMatch(/места/);
  expect(fetchFile).not.toHaveBeenCalled();
});

it("отменяет зависшую загрузку, оставляет префикс, запрещает параллельную установку и удаление", async () => {
  const { service, dir, fetchFile, unpack } = await setup();
  fetchFile.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) { controller.enqueue(model.subarray(0, 3)); },
  })));
  service.install(choice);
  await vi.waitFor(async () => expect((await service.status()).progress?.bytes).toBe(3));
  expect(() => service.install(choice)).toThrow(/Дождитесь/);
  await expect(service.remove()).rejects.toThrow(/Дождитесь/);
  await service.cancel();
  expect(await service.status()).toMatchObject({ progress: null, selected: choice, installed: null, error: null });
  expect(await readFile(join(dir, "turbo.bin.part"))).toEqual(model.subarray(0, 3));
  expect(unpack).not.toHaveBeenCalled();
});

it("после обрыва продолжает с нужного байта и переносит Range через HTTPS", async () => {
  const { service, fetchFile, finished, install } = await setup();
  fetchFile.mockResolvedValueOnce(new Response(model.subarray(0, 4), { headers: { "content-length": String(model.length) } }));
  service.install(choice);
  expect((await finished()).error).toMatch(/прервалась/);
  fetchFile.mockResolvedValueOnce(Response.redirect("https://cdn.test/model"))
    .mockResolvedValueOnce(new Response(model.subarray(4), { status: 206, headers: { "content-range": "bytes 4-9/10" } }));
  await install();
  for (const index of [1, 2]) {
    expect(fetchFile.mock.calls[index][1]).toMatchObject({ redirect: "manual", headers: { Range: "bytes=4-" } });
  }
  expect(fetchFile.mock.calls[2][0]).toBe("https://cdn.test/model");
});

it("не следует на HTTP и не дописывает неверный диапазон, полный ответ заменяет префикс", async () => {
  const { service, dir, fetchFile, finished, install } = await setup();
  fetchFile.mockResolvedValueOnce(Response.redirect("http://cdn.test/model"));
  service.install(choice);
  expect((await finished()).error).toMatch(/HTTPS/);
  expect(fetchFile).toHaveBeenCalledTimes(1);
  await writeFile(join(dir, "turbo.bin.part"), "test");
  fetchFile.mockResolvedValueOnce(new Response(model.subarray(3), { status: 206, headers: { "content-range": "bytes 3-9/10" } }));
  service.install(choice);
  expect((await finished()).installed).toBeNull();
  expect(await readFile(join(dir, "turbo.bin.part"), "utf8")).toBe("test");
  await install();
  expect(await readFile(join(dir, "turbo.bin"))).toEqual(model);
});

it.each(["cpu", "turbo"] as const)("удаляет %s при неверном SHA-256 до распаковки и запуска", async (key) => {
  const bad = { ...files, [key]: { ...files[key], sha256: "0".repeat(64) } };
  const { service, dir, finished, unpack, start } = await setup({ files: bad });
  service.install(choice);
  expect((await finished()).error).toMatch(/SHA-256/);
  expect(existsSync(join(dir, key === "cpu" ? "cpu.zip.part" : "turbo.bin.part"))).toBe(false);
  expect(unpack).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it("проверяет распакованные файлы и модель перед запуском, переустановка заменяет повреждённые файлы", async () => {
  const { service, dir, install, start } = await setup();
  await install();
  const folder = (await readdir(dir)).find((name) => name.startsWith("server-"))!;
  await writeFile(join(dir, folder, "bin/whisper.dll"), "corrupt");
  await expect(service.start()).rejects.toThrow(/Переустановите/);
  await install();
  expect(existsSync(join(dir, folder))).toBe(false);
  await writeFile(join(dir, "turbo.bin"), "corrupt");
  await expect(service.start()).rejects.toThrow(/Переустановите/);
  expect(existsSync(join(dir, "turbo.bin"))).toBe(false);
  expect(start).not.toHaveBeenCalled();
});

it("при сбое CUDA предлагает процессор и повторно использует проверенную модель", async () => {
  const { service, start, install, fetchFile } = await setup();
  await install({ ...choice, server: "cuda" });
  start.mockImplementationOnce(() => spawn(process.execPath, ["-e", "console.error('секрет'); process.exit(2)"],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }));
  await expect(service.start()).rejects.toThrow(/процессора/);
  expect((await service.status()).error).not.toContain("секрет");
  await install();
  expect(fetchFile.mock.calls.map(([url]) => url)).toEqual([files.turbo.url, files.cuda.url, files.cpu.url]);
  await service.start();
  expect(service.config()).toBeTruthy();
});

it("хранит скачанные модели, возвращается к ним без загрузки и удаляет ненужную", async () => {
  const { db, service, dir, install, fetchFile, unpack } = await setup();
  const app = buildApp({ db, localSpeech: service, llm: new FakeProvider([]) });
  const drop = (model: string) => app.inject({ method: "DELETE", url: endpoint + "/models/" + model });
  try {
    await install();
    await install({ ...choice, model: "small" });
    expect((await service.status()).models).toEqual(["small", "turbo"]);
    await install();
    expect(fetchFile.mock.calls.map(([url]) => url)).toEqual([files.turbo.url, files.cpu.url, files.small.url]);
    expect(unpack).toHaveBeenCalledTimes(1);
    expect((await drop("turbo")).statusCode).toBe(409);
    expect((await drop("../turbo")).statusCode).toBe(404);
    expect((await drop("new")).statusCode).toBe(400);
    expect((await drop("small")).json()).toMatchObject({ models: ["turbo"], installed: choice });
    expect(existsSync(join(dir, "turbo.bin"))).toBe(true);
  } finally { await app.close(); }
});

it("повреждённую скачанную модель не включает, а при повторе загружает заново", async () => {
  const { service, dir, install, finished, fetchFile } = await setup();
  await install();
  await install({ ...choice, model: "small" });
  await writeFile(join(dir, "turbo.bin"), "corrupt");
  service.install(choice);
  expect(await finished()).toMatchObject({ installed: { model: "small" }, models: ["small"], error: expect.stringMatching(/повреждены/) });
  await install();
  expect(fetchFile.mock.calls.at(-1)![0]).toBe(files.turbo.url);
});

it("во время загрузки распознаёт прежней моделью, затем сам запускает новую, а сбой загрузки игру не прерывает", async () => {
  const { service, install, fetchFile, finished, start } = await setup();
  const { signal } = new AbortController();
  await install();
  await service.start();
  let release!: () => void;
  fetchFile.mockReturnValueOnce(new Promise((resolve) => { release = () => resolve(new Response(new Uint8Array(model))); }));
  service.install({ ...choice, model: "large" });
  await vi.waitFor(() => expect(release).toBeDefined());
  expect((await service.ensureRunning(signal)).settings.model).toBe("large-v3-turbo");
  release();
  expect(await finished()).toMatchObject({ installed: { model: "large" }, error: null });
  await vi.waitFor(() => expect(service.config()?.settings.model).toBe("large-v3"), { timeout: 5000 });
  fetchFile.mockRejectedValueOnce(new Error("network"));
  service.install({ ...choice, model: "base" });
  expect(await finished()).toMatchObject({ state: "running", error: expect.stringMatching(/прервалась/) });
  expect((await service.ensureRunning(signal)).settings.model).toBe("large-v3");
  expect(start).toHaveBeenCalledTimes(2);
}, 15000);

it("при обрыве загрузки другой модели оставляет рабочие файлы на месте", async () => {
  const { service, install, fetchFile, finished } = await setup();
  await install();
  const next: Choice = { ...choice, model: "small" };
  fetchFile.mockRejectedValueOnce(new Error("network"));
  service.install(next);
  expect(await finished()).toMatchObject({ selected: next, installed: choice, models: ["turbo"], error: expect.stringMatching(/прервалась/) });
  await service.start();
  expect(service.config()?.settings.model).toBe("large-v3-turbo");
});

it("сбрасывает неподходящий частичный файл после HTTP 416 и загружает его заново", async () => {
  const { dir, install, fetchFile } = await setup();
  await writeFile(join(dir, "turbo.bin.part"), "wrong size");
  fetchFile.mockResolvedValueOnce(new Response(null, { status: 416 }));
  await install();
  expect(fetchFile.mock.calls[0][1]?.headers).toHaveProperty("Range");
  expect(fetchFile.mock.calls[1][1]?.headers).not.toHaveProperty("Range");
});

it("не принимает архив без whisper-server.exe и удаляет временный каталог", async () => {
  const { dir, service, start, finished } = await setup({ unpack: async () => {} });
  service.install(choice);
  expect((await finished()).error).toMatch(/whisper-server.exe/);
  expect((await readdir(dir)).some((name) => name.startsWith("server-"))).toBe(false);
  expect(start).not.toHaveBeenCalled();
});

it("не дублирует процесс при двух запросах и отмене одного из них", async () => {
  const { service, install, start } = await setup();
  await install();
  const controller = new AbortController();
  const first = service.ensureRunning(controller.signal);
  const second = service.ensureRunning(new AbortController().signal);
  controller.abort();
  await expect(first).rejects.toThrow(/отменено/);
  expect(await second).toEqual(service.config());
  expect(start).toHaveBeenCalledOnce();
});

it("если порт не открылся за отведённое время, останавливает процесс и снимает PID", async () => {
  const { dir, service, start, install, children } = await setup();
  await install();
  start.mockImplementationOnce(() => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    return child;
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const result = expect(service.start()).rejects.toThrow(/75 секунд/);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    vi.setSystemTime(Date.now() + 76_000);
    await result;
    expect(children[0].killed).toBe(true);
    expect(existsSync(join(dir, "server.pid"))).toBe(false);
    expect((await service.status()).state).toBe("failed");
  } finally { vi.useRealTimers(); }
});

it("после падения повторяет запуск с растущей паузой, после трёх попыток реплика не обходит лимит", async () => {
  const { service, install, children } = await setup();
  await install();
  await service.start();
  for (let i = 0; i < 4; i++) {
    const at = Date.now();
    children[i].kill();
    await vi.waitFor(() => expect(service.config()).toBeNull());
    if (i === 3) break;
    await vi.waitFor(() => expect(service.config()).not.toBeNull(), { timeout: 5000 });
    expect(await service.status()).toMatchObject({ state: "running", lastCrash: expect.stringMatching(/завершился/) });
    expect(Date.now() - at).toBeGreaterThanOrEqual(50 * 2 ** i);
  }
  expect(await service.status()).toMatchObject({ state: "failed", error: expect.stringMatching(/10 минут/) });
  await expect(service.ensureRunning(new AbortController().signal)).rejects.toThrow(/10 минут/);
  expect(children).toHaveLength(4);
}, 20000);

it("после падения сервера во время игры распознаёт дальше с тем же отпечатком, хотя порт другой", async () => {
  const { db, service, install, children } = await setup();
  const app = buildApp({ db, localSpeech: service, llm: new FakeProvider([]) });
  const view = async () => (await app.inject("/api/speech")).json();
  try {
    expect((await view()).fingerprint).toBeNull();
    await install();
    const { fingerprint } = await view();
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const campaign = (await app.inject({ method: "POST", url: "/api/campaigns", payload: { name: "Игра" } })).json();
    const session = (await app.inject({ method: "POST", url: "/api/documents", payload: { campaignId: campaign.id, type: "session", title: "Встреча" } })).json();
    const say = (second: number, recipient = fingerprint) => app.inject({
      method: "POST", url: `/api/documents/${session.id}/live/utterances`, headers: { "content-type": "audio/wav" },
      payload: makeWav(Buffer.alloc(bytesPerSecond)),
      query: {
        source: "gm", startedAt: `2026-12-16T12:00:0${second}.000Z`, endedAt: `2026-12-16T12:00:0${second + 1}.000Z`,
        fragmentId: randomUUID(), epoch: "0", fingerprint: recipient,
      },
    });
    expect((await say(1)).json()).toMatchObject({ utterance: { text: "ответ" } });
    const address = (await view()).settings.baseUrl;
    children[0].kill();
    await vi.waitFor(() => expect(service.config()).toBeNull());
    expect((await view()).fingerprint).toBe(fingerprint);
    await vi.waitFor(() => expect(service.config()).not.toBeNull(), { timeout: 5000 });
    expect(await view()).toMatchObject({ fingerprint, settings: { baseUrl: expect.not.stringMatching(address) } });
    expect((await say(3)).statusCode).toBe(200);
    await app.inject({ method: "PUT", url: endpoint, payload: { managed: false } });
    await app.inject({ method: "PUT", url: "/api/speech", payload: { settings: { baseUrl: address } } });
    expect((await say(5)).statusCode).toBe(409);
  } finally { await app.close(); }
}, 15000);

it("остановка во время ожидания перезапуска отменяет таймер", async () => {
  const { service, install, children } = await setup({ retryMs: 300 });
  await install();
  await service.start();
  children[0].kill();
  await vi.waitFor(async () => expect((await service.status()).state).toBe("restarting"));
  await service.stop();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(children).toHaveLength(1);
  expect((await service.status()).state).toBe("stopped");
});

it.runIf(process.platform === "win32")("не останавливает другой процесс, даже если его PID остался в файле", async () => {
  const { service, install, dir, children, start } = await setup();
  await install();
  await service.start();
  const exe = start.mock.calls[0][0];
  const folder = (await readdir(dir)).find((name) => name.startsWith("server-"))!;
  await recoverProcess(dir, folder);
  expect(existsSync(join(dir, "server.pid"))).toBe(true);
  await writeFile(join(dir, "server.pid"), JSON.stringify({ exe, pid: children[0].pid }));
  await recoverProcess(dir, folder);
  expect(children[0].exitCode).toBeNull();
  expect(existsSync(join(dir, "server.pid"))).toBe(false);
  await writeFile(join(dir, "server.pid"), JSON.stringify({ exe, pid: children[0].pid }));
  await recoverProcess(dir, "server-other");
  expect(existsSync(join(dir, "server.pid"))).toBe(true);
  expect(children[0].exitCode).toBeNull();
}, 10000);

it.runIf(process.platform === "win32")("после аварии останавливает только сервер из установленной папки", async () => {
  const { dir, install, service } = await setup();
  await install();
  const folder = (await readdir(dir)).find((name) => name.startsWith("server-"))!;
  const exe = join(dir, folder, "bin", "whisper-server.exe");
  // Get-Process проверяет путь образа Windows, подмены argv[0] для этой проверки недостаточно.
  await copyFile(process.execPath, exe);
  const orphan = spawn(exe, ["-e", "setTimeout(() => {}, 15000)"], { windowsHide: true, stdio: "ignore" });
  const closed = once(orphan, "close");
  try {
    await once(orphan, "spawn");
    await writeFile(join(dir, "server.pid"), JSON.stringify({ exe, pid: orphan.pid }));
    await service.recover();
    await vi.waitFor(() => expect(orphan.exitCode).not.toBeNull(), { timeout: 2000 });
    expect(existsSync(join(dir, "server.pid"))).toBe(false);
  } finally {
    if (orphan.exitCode === null) orphan.kill();
    await closed;
  }
}, 12000);
