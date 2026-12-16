import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import { appSettings } from "../db/schema.js";
import { SpeechError } from "./speech.js";
import { downloadSizes, extract, freeBytes, installedSchema, installFiles, type Installer, type Progress } from "./local-speech-install.js";
import { choiceSchema, manifest, type Choice } from "./local-speech-manifest.js";
import { WhisperProcess } from "./local-speech-process.js";
import { detectNvidia, launch, recoverProcess } from "./local-speech-windows.js";

const settings = z.object({ managed: z.boolean(), selected: choiceSchema.nullable(), installed: installedSchema.nullable() });
const key = "local-speech";
const unsupported = "Автоматическая установка доступна в Windows x64. Выберите другой сервер.";
type Options = Partial<Installer> & {
  supported?: boolean;
  gpu?: typeof detectNvidia;
  spawn?: typeof launch;
  retryMs?: number;
};

export class LocalSpeech {
  private dir: string;
  private installer: Installer;
  private runtime: WhisperProcess;
  private supported: boolean;
  private gpu?: Promise<string | null>;
  private selection: z.infer<typeof settings>;
  private job?: { progress: Progress; cancel: AbortController; done: Promise<void> };
  private error: string | null = null;
  private busy = false;
  private closing = false;

  constructor(private db: BetterSQLite3Database, dir: string, private options: Options = {}) {
    this.dir = resolve(dir);
    this.supported = options.supported ?? (process.platform === "win32" && process.arch === "x64");
    this.installer = { files: manifest, fetchFile: fetch, space: freeBytes, unpack: extract, ...options };
    this.runtime = new WhisperProcess(this.dir, this.installer.files, options.spawn ?? launch, options.retryMs);
    const read = (name: string) => db.select().from(appSettings).where(eq(appSettings.key, name)).get();
    const row = read(key);
    this.selection = row ? settings.parse(JSON.parse(row.value))
      : { managed: this.supported && !read("speech"), selected: null, installed: null };
  }

  get managed() { return this.selection.managed; }
  get installed() { return !!this.selection.installed; }

  async recover() {
    const installed = this.selection.installed;
    if (this.supported && installed) {
      await recoverProcess(this.dir, installed.folder).catch(() => {
        this.error = "Не удалось проверить прошлый запуск. Проверьте whisper-server.exe в диспетчере задач.";
      });
    }
  }

  private save(value: typeof this.selection) {
    const set = { value: JSON.stringify(value), updatedAt: new Date().toISOString() };
    this.db.insert(appSettings).values({ key, ...set }).onConflictDoUpdate({ target: appSettings.key, set }).run();
    this.selection = value;
  }

  async status() {
    const { files } = this.installer;
    const gpu = this.supported ? await (this.gpu ??= (this.options.gpu ?? detectNvidia)()) : null;
    const { installed, managed, selected } = this.selection;
    return {
      supported: this.supported, gpu, managed, selected, hasFiles: existsSync(this.dir),
      sizes: { cpu: files.cpu.size, cuda: files.cuda.size, turbo: files.turbo.size, small: files.small.size },
      installed: installed && { server: installed.server, model: installed.model },
      progress: this.job?.progress ?? null, state: this.runtime.state, error: this.error ?? this.runtime.error,
      lastCrash: this.runtime.lastCrash,
    };
  }

  private available() {
    if (this.busy || this.job || this.closing) throw new SpeechError("Дождитесь окончания операции или отмените установку.");
  }

  private local() {
    this.available();
    if (!this.supported) throw new SpeechError(unsupported);
    if (!this.managed) throw new SpeechError("Выберите распознавание на этом компьютере.");
  }

  async select(managed: boolean) {
    this.available();
    if (managed && !this.supported) throw new SpeechError(unsupported);
    if (this.managed === managed) return;
    await this.stop();
    this.save({ ...this.selection, managed });
  }

  install(choice: Choice) {
    this.local();
    this.save({ ...this.selection, selected: choice });
    const cancel = new AbortController();
    const { files } = this.installer;
    const { zipSize, modelSize } = downloadSizes(files, this.selection.installed, choice);
    const progress: Progress = { ...choice, phase: "download", bytes: 0, total: zipSize + modelSize };
    this.error = null;
    const done = this.runtime.stop().then(() => {
      cancel.signal.throwIfAborted();
      return installFiles(this.dir, this.installer, this.selection.installed, progress, cancel.signal,
        (installed) => this.save({ ...this.selection, installed }));
    }).catch((error) => {
      if (cancel.signal.aborted) return;
      this.error = error instanceof SpeechError ? error.message : error?.code === "ENOSPC"
        ? "На диске закончилось место. Освободите место и повторите установку."
        : "Не удалось установить распознавание. Проверьте свободное место и доступ к папке приложения.";
    }).finally(() => { this.job = undefined; });
    this.job = { cancel, progress, done };
  }

  async cancel() {
    this.job?.cancel.abort();
    await this.job?.done;
  }

  config() {
    return this.managed ? this.runtime.config : null;
  }

  private begin(explicit: boolean) {
    this.local();
    const installed = this.selection.installed;
    if (!installed) throw new SpeechError("Установите распознавание на этом компьютере или выберите другой сервер.");
    this.error = null;
    return this.runtime.start(installed, explicit);
  }

  start() {
    return this.begin(true);
  }

  async ensureRunning(signal: AbortSignal) {
    signal.throwIfAborted();
    const ready = this.begin(false);
    // Два микрофона ждут один запуск. Закрытие одного запроса не отменяет второй.
    let rejectAbort: () => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(new SpeechError("Распознавание отменено."));
      signal.addEventListener("abort", rejectAbort, { once: true });
    });
    try {
      await Promise.race([ready, aborted]);
      const config = this.config();
      if (!config) throw new SpeechError("Сервер остановлен. Повторите запуск.");
      return config;
    } finally {
      signal.removeEventListener("abort", rejectAbort!);
    }
  }

  async stop() {
    this.available();
    this.busy = true;
    try { await this.runtime.stop(); }
    finally { this.busy = false; }
  }

  async remove() {
    this.available();
    this.busy = true;
    try {
      await this.runtime.stop();
      await rm(this.dir, { recursive: true, force: true, maxRetries: 3 });
      this.save({ managed: this.managed, installed: null, selected: null });
      this.error = null;
    } finally {
      this.busy = false;
    }
  }

  async close() {
    this.closing = true;
    await Promise.all([this.cancel(), this.runtime.stop()]);
  }
}
