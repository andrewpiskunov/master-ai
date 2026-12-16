import { fork, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { LocalModel } from "@master-ai/shared";
import { SpeechError } from "./speech.js";
import { manifest } from "./local-speech-manifest.js";

const retry = "Локальное распознавание прервалось. Повторите попытку.";
const reinstall = "Не удалось запустить распознавание три раза подряд. Удалите модель и скачайте её заново.";

function libraryDir() {
  const platform = process.platform === "win32" ? "win" : process.platform;
  try {
    // У pnpm платформенный пакет доступен из sherpa-onnx-node, но не из приложения.
    const fromAddon = createRequire(createRequire(import.meta.url).resolve("sherpa-onnx-node"));
    return dirname(fromAddon.resolve("sherpa-onnx-" + platform + "-" + process.arch));
  } catch {
    return null;
  }
}

function recognizerConfig(dir: string, model: LocalModel, language: string) {
  const paths = manifest[model].files.map(({ name }) => join(dir, model, name));
  const [encoder, decoder, joiner] = paths;
  const network = model === "whisper-turbo"
    ? { whisper: { encoder, decoder, language, task: "transcribe" }, modelType: "whisper" }
    : { transducer: { encoder, decoder, joiner }, modelType: "nemo_transducer" };
  return {
    featConfig: { sampleRate: 16000, featureDim: model === "whisper-turbo" ? 128 : 80 },
    modelConfig: {
      ...network, tokens: paths.at(-1), provider: "cpu", debug: 0,
      numThreads: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
    },
  };
}

export class SpeechProcess {
  private readonly library = libraryDir();
  private worker?: { child: ChildProcess; model: LocalModel; language: string };
  private idle?: NodeJS.Timeout;
  private failures = new Map<LocalModel, number>();
  private pending?: (reason: Error) => void;

  constructor(private dir: string, private script?: URL, private idleMs = 600_000) {}

  get unavailable() {
    if (!this.library && !this.script) {
      return "Нет сборки локального распознавания для этой системы (" + process.platform + ", " + process.arch + "). Выберите облако.";
    }
  }

  blocked(model: LocalModel) {
    if ((this.failures.get(model) ?? 0) >= 3) return reinstall;
  }

  reset(model: LocalModel) {
    this.failures.delete(model);
    if (this.worker?.model === model) this.stop();
  }

  stop() {
    clearTimeout(this.idle);
    const child = this.worker?.child;
    this.worker = undefined;
    this.pending?.(new SpeechError("Локальное распознавание остановлено."));
    child?.kill();
  }

  private start(model: LocalModel, language: string) {
    const env = { ...process.env };
    // В режиме --watch Node отправляет watch:import и watch:require в тот же IPC-канал, что и ответ модели.
    delete env.WATCH_REPORT_DEPENDENCIES;
    const variable = process.platform === "darwin" ? "DYLD_LIBRARY_PATH" : "LD_LIBRARY_PATH";
    if (this.library && process.platform !== "win32") {
      env[variable] = [this.library, env[variable]].filter(Boolean).join(delimiter);
    }
    const child = fork(this.script ?? new URL("./local-speech-worker.mjs", import.meta.url), {
      env, execArgv: [], serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    this.worker = { child, model, language };
    const crash = () => {
      if (this.worker?.child === child) this.stop();
    };
    child.on("error", crash);
    child.once("exit", crash);
    child.once("disconnect", crash);
    return child;
  }

  // Новая модель заменяет процесс на границе фраз, после освобождения слота.
  async run(model: LocalModel, language: string, pcm: Buffer | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    const problem = this.unavailable ?? this.blocked(model);
    if (problem) throw new SpeechError(problem, true);
    if (model !== "whisper-turbo") language = "";
    clearTimeout(this.idle);
    if (this.worker && (this.worker.model !== model || this.worker.language !== language)) this.stop();
    try {
      const config = this.worker ? undefined : recognizerConfig(this.dir, model, language);
      const child = this.worker?.child ?? this.start(model, language);
      const text = await new Promise<string>((resolve, reject) => {
        const abort = () => this.stop();
        const cleanup = () => {
          signal.removeEventListener("abort", abort);
          child.off("message", receive);
          this.pending = undefined;
        };
        const receive = (result: unknown) => {
          if (typeof result !== "string") return this.stop();
          cleanup();
          resolve(result);
        };
        this.pending = (reason) => { cleanup(); reject(reason); };
        child.once("message", receive);
        signal.addEventListener("abort", abort, { once: true });
        child.send({ config, pcm }, (error) => {
          if (error && child === this.worker?.child) this.stop();
        });
      });
      this.failures.delete(model);
      this.idle = setTimeout(() => this.stop(), this.idleMs);
      this.idle.unref();
      return text;
    } catch {
      this.stop();
      signal.throwIfAborted();
      this.failures.set(model, (this.failures.get(model) ?? 0) + 1);
      throw new SpeechError(this.blocked(model) ?? retry, !!this.blocked(model));
    }
  }
}
