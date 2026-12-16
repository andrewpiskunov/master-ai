import { rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { SpeechUpdate } from "@master-ai/shared";
import { SpeechError } from "./speech.js";
import { checkFiles, reinstall, type Installed } from "./local-speech-install.js";
import type { Manifest } from "./local-speech-manifest.js";
import type { launch } from "./local-speech-windows.js";

const host = "127.0.0.1";
const path = "/v1/audio/transcriptions";

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address !== "string") resolve(address.port);
        else reject(new SpeechError("Нет свободного порта. Повторите запуск."));
      });
    });
  });
}

function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ port, host });
    function finish(ready: boolean) {
      socket.destroy();
      resolve(ready);
    }
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export class WhisperProcess {
  config: SpeechUpdate | null = null;
  error: string | null = null;
  lastCrash: string | null = null;
  private running?: { kill: () => void; closed: Promise<void> };
  private starting?: Promise<void>;
  private controller?: AbortController;
  private timer?: NodeJS.Timeout;
  private attempts: number[] = [];

  constructor(private dir: string, private files: Manifest, private spawn: typeof launch, private retryMs = 2000) {}

  get state() {
    if (this.config) return "running";
    if (this.timer) return "restarting";
    if (this.starting) return "starting";
    return this.error ? "failed" : "stopped";
  }

  start(installed: Installed, explicit = false): Promise<void> {
    if (this.config) return Promise.resolve();
    if (this.starting) return this.starting;
    if (this.timer || (this.error && !explicit)) return Promise.reject(new SpeechError(this.error!));
    this.error = null;
    return this.begin(installed, false);
  }

  private begin(installed: Installed, retry: boolean) {
    const controller = new AbortController();
    this.controller = controller;
    this.starting = this.run(installed, controller.signal).catch(async (error) => {
      const child = this.running;
      child?.kill();
      await child?.closed;
      if (controller.signal.aborted) throw new SpeechError("Запуск распознавания отменён.");
      this.error = error instanceof SpeechError ? error.message : "Не удалось запустить распознавание. Повторите запуск.";
      if (installed.server === "cuda") this.error += " Попробуйте вариант для процессора.";
      if (retry) this.restart(installed);
      throw new SpeechError(this.error);
    }).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private restart(installed: Installed) {
    const now = Date.now();
    this.attempts = this.attempts.filter((at) => now - at < 600_000);
    if (this.attempts.length >= 3) {
      this.error += " Три перезапуска за 10 минут. Проверьте настройки и нажмите «Запустить».";
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.attempts.push(Date.now());
      void this.begin(installed, true).catch(() => {});
    }, this.retryMs * 2 ** this.attempts.length);
  }

  private async run(installed: Installed, signal: AbortSignal) {
    const { exe, model } = await checkFiles(this.dir, installed, this.files, signal).catch(() => { throw reinstall(); });
    const port = await freePort();
    signal.throwIfAborted();
    const cwd = dirname(exe);
    // В аргументах whisper.cpp оставляем относительный путь без кириллицы в имени профиля.
    const child = this.spawn(exe, ["-m", relative(cwd, model), "-l", "ru", "--host", host, "--port", String(port),
      "--inference-path", path], cwd);
    const pidFile = join(this.dir, "server.pid");
    const kill = () => { if (child.pid && child.exitCode === null && !child.killed) child.kill(); };
    process.once("exit", kill);
    let diagnostics = "";
    let ready = false;
    const collect = (chunk: Buffer) => {
      if (!ready) diagnostics = (diagnostics + chunk.toString()).slice(-2048);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    let failure = "";
    child.once("error", () => { failure = "Windows не смогла запустить whisper-server.exe."; });
    const closed = new Promise<void>((resolve) => {
      child.once("close", (code) => {
        process.removeListener("exit", kill);
        try { rmSync(pidFile, { force: true }); } catch { /* Сверим PID при следующем запуске. */ }
        this.running = undefined;
        this.config = null;
        failure ||= "Сервер распознавания завершился" + (code === null ? "." : " с кодом " + code + ".");
        if (ready && !signal.aborted) {
          this.lastCrash = failure;
          this.error = failure;
          this.restart(installed);
        }
        resolve();
      });
    });
    this.running = { kill, closed };
    if (child.pid) writeFileSync(pidFile, JSON.stringify({ pid: child.pid, owner: process.pid, exe }));
    const until = Date.now() + 75_000;
    while (Date.now() < until) {
      signal.throwIfAborted();
      const open = await listening(port);
      signal.throwIfAborted();
      if (failure || child.exitCode !== null) {
        const reason = /out of memory|allocat.*fail/i.test(diagnostics) ? "Недостаточно памяти. Выберите быструю модель."
          : (failure || "Сервер не запустился.") + " Проверьте установку.";
        throw new SpeechError(reason);
      }
      if (open) {
        ready = true;
        diagnostics = "";
        this.error = null;
        this.config = { settings: {
          baseUrl: "http://" + host + ":" + port, path, language: "ru",
          model: installed.model === "turbo" ? "large-v3-turbo" : "small",
        } };
        return;
      }
      await delay(200, undefined, { signal });
    }
    throw new SpeechError("Модель не загрузилась за 75 секунд. Попробуйте быструю модель.");
  }

  async stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.controller?.abort();
    this.config = null;
    this.error = null;
    this.lastCrash = null;
    this.running?.kill();
    await Promise.all([this.running?.closed, this.starting?.catch(() => {})]);
  }
}
