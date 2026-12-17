import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { LocalModelSchema, type LocalModel } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "./campaigns.js";
import { DocumentService } from "./documents.js";
import { makeWav } from "./speech-wav.js";
import { createDb } from "../db/client.js";
import { appSettings } from "../db/schema.js";
import { LocalSpeech } from "./local-speech.js";
import { manifest } from "./local-speech-manifest.js";
import { SpeechProcess } from "./local-speech-process.js";
import { SpeechStore } from "./speech-store.js";
import { SpeechClient } from "./speech.js";
import { LiveService } from "./live.js";

const giga = "gigaam-v4", parakeet = "parakeet-v3";
const body = "abcdef";
const fetchFile = async () => new Response(body);
const files = structuredClone(manifest);
for (const model of Object.values(files)) {
  model.size = model.files.length * body.length;
  for (const file of model.files) {
    file.size = body.length;
    file.sha256 = createHash("sha256").update(body).digest("hex");
  }
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "речь тест "));
  const worker = pathToFileURL(join(dir, "worker.mjs"));
  await writeFile(worker, `
    process.on("disconnect", () => process.exit());
    let config;
    process.on("message", ({ config: initial, pcm }) => {
      config ??= initial;
      if (pcm?.toString() === "crash") process.exit(1);
      if (pcm?.toString() === "hang") return;
      const result = JSON.stringify({ pid: process.pid, config, pcm: pcm?.toString() });
      setTimeout(() => process.send(result), pcm?.toString() === "slow" ? 100 : 0);
    });
  `);
  const { db, sqlite } = createDb(":memory:");
  const services: LocalSpeech[] = [];
  function open(options: ConstructorParameters<typeof LocalSpeech>[1] = {}) {
    const local = new LocalSpeech(dir, { worker, files, fetchFile, ...options });
    services.push(local);
    const store = new SpeechStore(db, local);
    async function install(model: LocalModel = giga) {
      store.install(model);
      await vi.waitFor(() => expect(local.progress).toBeUndefined());
      return store.view();
    }
    return { local, store, install };
  }
  onTestFinished(async () => {
    for (const service of services) await service.close();
    sqlite.close();
    await rm(dir, { force: true, recursive: true, maxRetries: 3 });
  });
  return { dir, db, worker, open };
}

it("содержит только закреплённые версии и точные размеры", () => {
  expect(LocalModelSchema.options.map((id) => manifest[id].size)).toEqual([247400177, 671607391, 1036613791]);
  for (const model of Object.values(manifest)) for (const file of model.files) {
    expect(file.url).toMatch(/^https:\/\/huggingface.co\/csukuangfj\/[^/]+\/resolve\/[a-f0-9]{40}\//);
    expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
  }
});

it("путь от скачивания до реплики через настоящий IPC не вызывает внешний API и не передаёт подсказку", async () => {
  const { dir, db, open, worker } = await setup();
  // Запускаем штатный скрипт с подменой только нативной библиотеки.
  await copyFile(new URL("./local-speech-worker.mjs", import.meta.url), worker);
  const pkg = join(dir, "node_modules", "sherpa-onnx-node");
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, "index.js"), `
    exports.OfflineRecognizer = class {
      constructor(config) {
        if (config.modelConfig.modelType !== "nemo_transducer" || config.hotwordsFile) throw Error();
      }
      createStream() { return { acceptWaveform({ samples }) { this.samples = samples; } }; }
      decode(stream) { if (stream.samples[0] !== -1 || stream.samples[1] !== 0.5) throw Error(); }
      getResult() { return { text: '  В таверну"Три цапли"заходит маг.  ' }; }
    };
  `);
  const { local } = open();
  const app = buildApp({ db, localSpeech: local, llm: new FakeProvider([]) });
  const campaignId = new CampaignService(db).create({ name: "Игра" }).id;
  const session = new DocumentService(db).create({ campaignId, type: "session", title: "Встреча" });
  const prompt = vi.spyOn(SpeechStore.prototype, "prompt");
  const remote = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Внешний запрос"));
  try {
    const install = (model: string) => app.inject({ method: "POST", url: "/api/local-speech/install", payload: { model } });
    expect((await install("../")).statusCode).toBe(400);
    expect((await install(giga)).json().progress.model).toBe(giga);
    await vi.waitFor(() => expect(local.progress).toBeUndefined());
    const { fingerprint } = (await app.inject("/api/speech")).json();
    expect((await app.inject({ method: "POST", url: "/api/speech/prepare", payload: { fingerprint } })).statusCode).toBe(200);
    const query = new URLSearchParams({ fingerprint, source: "gm", fragmentId: crypto.randomUUID(), epoch: "0",
      startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:01Z" });
    const res = await app.inject({
      method: "POST", url: "/api/documents/" + session.id + "/live/utterances?" + query,
      headers: { "content-type": "audio/wav" }, payload: makeWav(Buffer.from([0, 128, 0, 64])),
    });
    expect(res.json()).toMatchObject({ utterance: { text: "В таверну «Три цапли» заходит маг." } });
    expect(prompt).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
    const removed = await app.inject({ method: "DELETE", url: "/api/local-speech/models/" + giga });
    expect(removed.json().fingerprint).toBeNull();
  } finally {
    remote.mockRestore();
    prompt.mockRestore();
    await app.close();
  }
  expect(() => local.install(giga, "ru", () => {})).toThrow();
});

it("промежуточное распознавание для музыки ничего не пишет, не ждёт занятую модель и не уходит в облако", async () => {
  const { db, open } = await setup();
  const { local, store, install } = open();
  const { fingerprint } = await install();
  const app = buildApp({ db, localSpeech: local, llm: new FakeProvider([]) });
  const campaignId = new CampaignService(db).create({ name: "Игра" }).id;
  const session = new DocumentService(db).create({ campaignId, type: "session", title: "Встреча" });
  const live = new LiveService(db);
  const decode = vi.spyOn(local, "run").mockResolvedValue("На вас бросились гоблины");
  const remote = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Внешний запрос"));
  const partial = (recipient = fingerprint) => app.inject({
    method: "POST", url: "/api/documents/" + session.id + "/live/preview?epoch=0&fingerprint=" + recipient,
    headers: { "content-type": "audio/wav" }, payload: makeWav(Buffer.alloc(32000)),
  });
  try {
    live.saveSettings(session.id, { ...live.settings(session.id), music: false });
    expect((await partial()).json()).toEqual({});
    expect(decode).not.toHaveBeenCalled();
    live.saveSettings(session.id, { ...live.settings(session.id), music: true });
    const before = live.state(session.id);
    expect((await partial("0".repeat(64))).statusCode).toBe(409);
    expect((await partial()).json()).toEqual({ signal: "combat" });
    decode.mockResolvedValueOnce("Все враги погибли");
    expect((await partial()).json()).toEqual({});
    let done!: (text: string) => void;
    decode.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
    const pending = partial().then((reply) => reply.json());
    await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(3));
    try { expect((await partial()).json()).toEqual({}); }
    finally { done("Мы входим в город"); }
    expect(await pending).toEqual({ signal: "city" });
    expect(live.state(session.id)).toEqual(before);
    live.clearTranscript(session.id);
    expect((await partial()).json()).toEqual({});
    expect(decode).toHaveBeenCalledTimes(3);
    store.save({ settings: { baseUrl: "https://example.com", path: "/speech", language: "ru", model: "turbo" } });
    expect((await partial(store.fingerprint())).json()).toEqual({});
    expect(remote).not.toHaveBeenCalled();
  } finally { remote.mockRestore(); await app.close(); }
});

it("после обрыва и перезапуска докачивает с нужного байта, пропускает готовые файлы и включает первую модель", async () => {
  const { dir, open } = await setup();
  const first = open({ fetchFile: vi.fn().mockResolvedValueOnce(new Response(body)).mockResolvedValueOnce(new Response("ab")) });
  const result = await first.install();
  expect(result.active).toBeNull();
  expect(result.models[0].error).toMatch(/прервалась/);
  const target = join(dir, giga, "decoder.onnx");
  expect(existsSync(target)).toBe(false);
  expect(await readFile(target + ".part", "utf8")).toBe("ab");
  await first.local.close();
  const resume = vi.fn(fetchFile).mockResolvedValueOnce(new Response("cdef", {
    status: 206, headers: { "content-range": "bytes 2-5/6" },
  }));
  const second = open({ fetchFile: resume });
  expect(await second.install()).toMatchObject({ active: giga, fingerprint: expect.any(String) });
  expect(resume).toHaveBeenCalledTimes(3);
  expect(resume).toHaveBeenCalledWith(files[giga].files[1].url, expect.objectContaining({
    headers: expect.objectContaining({ Range: "bytes=2-" }),
  }));
  expect(await readFile(target, "utf8")).toBe(body);
  expect(existsSync(target + ".part")).toBe(false);
  expect(open().store.view().active).toBe(giga);
});

it("не публикует неверный хеш и не начинает скачивание без места", async () => {
  const { open, dir } = await setup();
  const bad = vi.fn(async () => new Response("xxxxxx"));
  const full = open({ fetchFile: bad, space: async () => 1 });
  expect((await full.install()).models[0].error).toMatch(/места/);
  expect(bad).not.toHaveBeenCalled();
  const corrupt = open({ fetchFile: bad });
  expect((await corrupt.install()).models[0]).toMatchObject({ installed: false, error: expect.stringContaining("SHA-256") });
  const name = join(dir, giga, files[giga].files[0].name);
  expect(existsSync(name)).toBe(false);
  expect(existsSync(name + ".part")).toBe(false);
});

it("отклоняет HTTP при перенаправлении с HTTPS", async () => {
  const { open } = await setup();
  const redirect = vi.fn(async () => Response.redirect("http://example.org"));
  expect((await open({ fetchFile: redirect }).install()).models[0].error).toMatch(/HTTPS/);
  expect(redirect).toHaveBeenCalledOnce();
});

it("отменяет единственную загрузку, сохраняет часть и заменяет её, если сайт проигнорировал Range", async () => {
  const { open, dir } = await setup();
  const stalled = new ReadableStream({ start(c) { c.enqueue(Buffer.from("ab")); } });
  const download = vi.fn(fetchFile).mockResolvedValueOnce(new Response(stalled));
  const { store, local, install } = open({ fetchFile: download });
  store.install(giga);
  expect(() => store.install(parakeet)).toThrow(/загрузки/);
  await vi.waitFor(() => expect(local.progress?.bytes).toBe(2));
  await local.cancel();
  expect(store.view().active).toBeNull();
  expect(store.view().models[0].error).toBeUndefined();
  expect(await readFile(join(dir, giga, "encoder.int8.onnx.part"), "utf8")).toBe("ab");
  expect((await install()).active).toBe(giga);
});

it("не читает старый local-speech, несовместимую или отсутствующую модель использовать нельзя", async () => {
  const { db, open } = await setup();
  db.insert(appSettings).values({ key: "local-speech", value: "старые данные", updatedAt: "" }).run();
  const { store, install } = open();
  expect(store.view()).toMatchObject({ active: null, fingerprint: null, language: "ru" });
  expect(() => store.select(giga)).toThrow(/Скачайте/);
  await install();
  const ja = store.language("ja");
  expect(ja.fingerprint).toBeNull();
  expect(ja.models.map((m) => m.compatible)).toEqual([false, false, true]);
  expect(() => store.select(giga)).toThrow(/язык/);
  expect(() => store.install(parakeet)).toThrow(/язык/);
  store.language("");
  expect(store.select(giga).active).toBe(giga);
  await store.remove(giga);
  expect(store.view().fingerprint).toBeNull();
});

it("при загрузке и смене модели заканчивает уже начатую фразу, оставляет отпечаток и передаёт PCM без prompt", async () => {
  const { open, dir } = await setup();
  const { store, install } = open();
  const first = await install();
  const client = new SpeechClient();
  const say = async (value: string) => JSON.parse(await client.transcribe(store.config()!, Buffer.from(value), "Имена", new AbortController().signal));
  const slow = say("slow");
  expect((await install(parakeet)).active).toBe(giga);
  expect(store.select(parakeet).fingerprint).toBe(first.fingerprint);
  const next = say("ещё");
  const a = await slow, b = await next;
  expect(a.config.modelConfig.transducer.encoder).toContain(giga);
  expect(b.config.modelConfig.transducer.encoder).toContain(parakeet);
  expect(b.config.modelConfig.modelType).toBe("nemo_transducer");
  expect(b.pcm).toBe("ещё");
  expect(JSON.stringify(b)).not.toContain("Имена");
  await store.remove(giga);
  expect(existsSync(join(dir, giga))).toBe(false);
  expect(store.view().active).toBe(parakeet);
  expect((await say("новая")).pid).toBe(b.pid);
});

it("оставляет сохранённое облако при смене вкладки и модели, меняет отпечаток получателя и общий язык", async () => {
  const { open } = await setup();
  const { store, install } = open();
  const cloud = store.save({ settings: { baseUrl: "https://example.com", path: "/app", model: "test", language: "ru" }, apiKey: "secret" });
  expect((await install()).active).toBe("cloud");
  const local = store.select(giga);
  expect(local.fingerprint).not.toBe(cloud.fingerprint);
  expect(JSON.stringify(local)).not.toContain("secret");
  expect(store.language("en").fingerprint).toBe(local.fingerprint);
  expect(store.select("cloud")).toMatchObject({ active: "cloud", settings: { language: "en" }, hasApiKey: true });
});

it("в режиме node --watch прогревает модель и получает ответ распознавателя через IPC", async () => {
  const { open } = await setup();
  const { install, local } = open();
  await install();
  vi.stubEnv("WATCH_REPORT_DEPENDENCIES", "1");
  onTestFinished(() => { vi.unstubAllEnvs(); });

  const signal = new AbortController().signal;
  const ready = JSON.parse(await local.run(giga, "ru", undefined, signal));
  const result = JSON.parse(await local.run(giga, "ru", Buffer.from("фраза"), signal));
  expect(result).toMatchObject({ pid: ready.pid, pcm: "фраза" });
});

it("после сбоя запускает новый процесс, останавливается после трёх ошибок подряд и сбрасывает счётчик при переустановке", async () => {
  const { open } = await setup();
  const { install, local, store } = open();
  await install();
  const request = (text: string) => local.run(giga, "ru", Buffer.from(text), new AbortController().signal);
  await expect(request("crash")).rejects.toThrow(/прервалось/);
  expect(await request("ok")).toContain("ok");
  for (let i = 0; i < 2; i++) await expect(request("crash")).rejects.toThrow(/прервалось/);
  await expect(request("crash")).rejects.toThrow(/скачайте/);
  await expect(request("ok")).rejects.toThrow(/скачайте/);
  expect(store.view().models[0].error).toMatch(/скачайте/);
  await store.remove(giga);
  await install();
  expect(await request("ok")).toContain("ok");
});

it("прогревает процесс, завершает по простою, передаёт язык Whisper и меняет его с перезапуском", async () => {
  const { dir, worker } = await setup();
  const runtime = new SpeechProcess(dir, worker, 150);
  const run = async (language: string, pcm?: Buffer) => JSON.parse(await runtime.run("whisper-turbo", language, pcm, new AbortController().signal));
  try {
    const first = await run("ja");
    expect(first.config.modelConfig.whisper.language).toBe("ja");
    expect(first.config.modelConfig.numThreads).toBeGreaterThanOrEqual(1);
    expect(first.config.modelConfig.numThreads).toBeLessThanOrEqual(4);
    expect((await run("ja", Buffer.from("ok"))).pid).toBe(first.pid);
    await delay(250);
    const cold = await run("ja");
    expect(cold.pid).not.toBe(first.pid);
    const auto = await run("");
    expect(auto.pid).not.toBe(cold.pid);
    expect(auto.config.modelConfig.whisper.language).toBe("");
  } finally { runtime.stop(); }
});

it("отмена и таймаут освобождают очередь и не считаются сбоями запуска", async () => {
  const { open } = await setup();
  const { install, store } = open();
  await install();
  const client = new SpeechClient();
  const send = (s: string, c = new AbortController(), ms = 5000) => client.transcribe(store.config()!, Buffer.from(s), "", c.signal, ms);
  const cancel = new AbortController();
  const slow = send("hang", cancel);
  const next = send("ok");
  await delay(100);
  cancel.abort();
  await expect(slow).rejects.toThrow(/отменено/);
  expect(await next).toContain("ok");
  for (let i = 0; i < 3; i++) await expect(send("hang", undefined, 60)).rejects.toThrow(/время/);
  expect(await send("ok")).toContain("ok");
});
