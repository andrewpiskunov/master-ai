import { lstatSync } from "node:fs";
import { mkdir, rename, rm, statfs } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LocalModelSchema, type LocalModel, type SpeechCatalogItem, type SpeechProgress } from "@master-ai/shared";
import { download, partialSize } from "./local-speech-download.js";
import { manifest } from "./local-speech-manifest.js";
import { SpeechProcess } from "./local-speech-process.js";
import { SpeechError } from "./speech.js";

async function freeBytes(dir: string) {
  const stat = await statfs(dir);
  return stat.bavail * stat.bsize;
}

const noSpace = "Недостаточно места на диске. Освободите место и повторите загрузку.";
const badFolder = "Проверьте доступ к папке речевых моделей.";
type Options = { files?: typeof manifest; fetchFile?: typeof fetch; space?: typeof freeBytes; worker?: URL; idleMs?: number };

export class LocalSpeech {
  private dir: string;
  private files: typeof manifest;
  private runtime: SpeechProcess;
  private errors = new Map<LocalModel, string>();
  private job?: { progress: SpeechProgress; cancel: AbortController; done: Promise<void> };
  private removing?: LocalModel;
  private closed = false;

  constructor(dir: string, private options: Options = {}) {
    this.dir = resolve(dir);
    this.files = options.files ?? manifest;
    this.runtime = new SpeechProcess(this.dir, options.worker, options.idleMs);
  }

  get unavailable() { return this.runtime.unavailable; }
  get progress() { return this.job?.progress; }

  private installed(id: LocalModel) {
    if (this.removing === id) return false;
    const dir = join(this.dir, id);
    try {
      return lstatSync(dir).isDirectory() && this.files[id].files.every(({ name, size }) => {
        const file = lstatSync(join(dir, name));
        return file.isFile() && file.size === size;
      });
    } catch { return false; }
  }

  compatible(id: LocalModel, language: string) {
    return !language || this.files[id].languages?.includes(language) !== false;
  }

  catalog(language: string): SpeechCatalogItem[] {
    return LocalModelSchema.options.map((id) => {
      const { name, url, size } = this.files[id];
      return { id, name, url, size, installed: this.installed(id), compatible: this.compatible(id, language),
        error: this.errors.get(id) ?? this.runtime.blocked(id) };
    });
  }

  problem(id: LocalModel, language: string) {
    if (this.closed) return "Приложение завершает работу.";
    if (!this.compatible(id, language)) return "Модель не поддерживает выбранный язык.";
    if (!this.installed(id)) return "Скачайте речевую модель.";
    return this.unavailable ?? this.runtime.blocked(id);
  }

  async run(id: LocalModel, language: string, pcm: Buffer | undefined, signal: AbortSignal) {
    const problem = this.problem(id, language);
    if (problem) throw new SpeechError(problem, true);
    return this.runtime.run(id, language, pcm, signal);
  }

  install(model: LocalModel, language: string, ready: () => void) {
    if (this.closed || this.job || this.removing) throw new SpeechError("Дождитесь окончания загрузки или отмените её.");
    if (this.unavailable) throw new SpeechError(this.unavailable);
    if (!this.compatible(model, language)) throw new SpeechError("Модель не поддерживает выбранный язык.");
    if (this.installed(model)) throw new SpeechError("Модель уже скачана.");
    this.errors.delete(model);
    const cancel = new AbortController();
    const progress = { model, bytes: 0, total: this.files[model].size, checking: false };
    const done = this.downloadFiles(progress, cancel.signal).then(() => {
      this.runtime.reset(model);
      ready();
    }).catch((error) => {
      if (!cancel.signal.aborted) this.errors.set(model,
        error instanceof SpeechError ? error.message : error.code === "ENOSPC" ? noSpace : badFolder);
    }).finally(() => { this.job = undefined; });
    this.job = { progress, cancel, done };
  }

  private async downloadFiles(progress: SpeechProgress, signal: AbortSignal) {
    const { model, total } = progress;
    const dir = join(this.dir, model);
    await mkdir(dir, { recursive: true });
    if (!lstatSync(dir).isDirectory()) throw new SpeechError(badFolder);
    const pending = [];
    let complete = 0;
    let retained = 0;
    for (const artifact of this.files[model].files) {
      const file = join(dir, artifact.name);
      const part = file + ".part";
      // Только проверенный файл получает окончательное имя.
      if (await partialSize(file) === artifact.size) complete += artifact.size;
      else {
        retained += Math.min(await partialSize(part), artifact.size);
        pending.push({ artifact, file, part });
      }
    }
    progress.bytes = complete + retained;
    if (await (this.options.space ?? freeBytes)(dir) < total - progress.bytes) throw new SpeechError(noSpace);
    for (const { artifact, file, part } of pending) {
      signal.throwIfAborted();
      await download(part, artifact, this.options.fetchFile ?? fetch, signal, (bytes, _, checking) => {
        progress.bytes = complete + bytes;
        progress.checking = checking;
      });
      signal.throwIfAborted();
      await rename(part, file);
      complete += artifact.size;
    }
  }

  async cancel() {
    this.job?.cancel.abort();
    await this.job?.done;
  }

  async remove(model: LocalModel) {
    if (this.closed || this.job?.progress.model === model || this.removing) throw new SpeechError("Дождитесь окончания операции.");
    this.removing = model;
    try {
      this.runtime.reset(model);
      await rm(join(this.dir, model), { recursive: true, force: true, maxRetries: 3 });
      this.errors.delete(model);
    } finally { this.removing = undefined; }
  }

  async close() {
    this.closed = true;
    this.runtime.stop();
    await this.cancel();
  }
}
