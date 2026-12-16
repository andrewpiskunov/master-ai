import { execFile, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { CompleteInput, FastLlmSettings } from "@master-ai/shared";
import { type CompleteOptions, type LLMProvider, LlmError, estimateTokens } from "./provider.js";
import { cliExecutable, cliSupportsModel, forFastTasks, usageArgs, withKnownFeatures, withMainModel, withoutMcpServers, withoutTools, type CliLaunch } from "./cli-args.js";
import { CliOutput } from "./cli-output.js";
import { prepareCliImages, renderPrompt } from "./cli-images.js";
export { renderPrompt } from "./cli-images.js";

export interface CliProviderConfig extends CliLaunch {
  // Рабочая директория для CLI. По умолчанию — нейтральный temp, чтобы инструменты
  // вроде `claude` не подхватывали проектный CLAUDE.md и не подмешивали его в ответ.
  cwd?: string;
  // Модель, выбранная вместо указанной в аргументах, — для статистики расхода.
  model?: string;
  // Отключить и серверы инструментов из личных настроек CLI.
  textOnly?: boolean;
}

// Короткий служебный вопрос к Codex. Отвечает за 0,1 с, поэтому спрашиваем перед каждым
// запросом к модели: настройки и версия могли измениться, пока приложение работает.
function ask(command: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 5000, signal, windowsHide: true, cwd: tmpdir() },
      (error, stdout) => resolve(error ? "" : stdout));
  });
}

// Подгоняет флаги под установленную версию и, если нужен только текст,
// выключает серверы инструментов из личных настроек.
export async function codexArgs(command: string, args: string[], textOnly = false, signal?: AbortSignal): Promise<string[]> {
  if (!textOnly && !args.some((arg) => arg.startsWith("features."))) return args;
  const features = await ask(command, ["features", "list"], signal);
  const known = withKnownFeatures(args, features);
  if (!textOnly) return known;
  // Серверы из плагинов уже выключены вместе с плагинами, по имени их не отключить.
  const list = withKnownFeatures(["--config", "features.plugins=false", "--config", "features.apps=false", "mcp", "list", "--json"], features);
  try {
    const servers = JSON.parse(await ask(command, list, signal)) as { name: string; enabled?: boolean }[];
    // Имя с другими знаками через --config не передать, запрос с ним не запустится.
    return withoutMcpServers(known, servers.filter((s) => s.enabled !== false && /^[\w-]+$/.test(s.name)).map((s) => s.name));
  } catch {
    return known;
  }
}

export class CliProvider implements LLMProvider {
  constructor(private config: CliProviderConfig) {}

  withModel(model: string): LLMProvider {
    const launch = withMainModel(this.config, model);
    return launch === this.config ? this : new CliProvider({ ...this.config, ...launch, model });
  }

  forFastTasks(settings: FastLlmSettings): LLMProvider {
    if (!cliSupportsModel(this.config.command)) return this;
    return new CliProvider({ ...this.config, ...forFastTasks(this.config, settings), model: settings.model ?? this.config.model, textOnly: true });
  }

  withoutTools(): LLMProvider {
    if (!cliSupportsModel(this.config.command)) return this;
    return new CliProvider({ ...this.config, ...withoutTools(this.config), textOnly: true });
  }

  async *complete(input: CompleteInput, opts?: CompleteOptions): AsyncIterable<string> {
    const startedAt = Date.now();
    const { command, textOnly } = this.config;
    const args = cliExecutable(command) === "codex"
      ? await codexArgs(command, this.config.args, textOnly, opts?.signal) : this.config.args;
    const prepared = await prepareCliImages(input, command, args);
    try {
      if (opts?.signal?.aborted) return;
      yield* this.run(input, prepared.args, prepared.prompt, startedAt, opts);
    } finally {
      await prepared.cleanup();
    }
  }

  private async *run(input: CompleteInput, args: string[], prompt: string, startedAt: number, opts?: CompleteOptions): AsyncIterable<string> {
    if (opts?.onUsage) args = usageArgs(this.config.command, args);
    const output = new CliOutput(this.config.command, args);
    const child = spawn(this.config.command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: this.config.cwd ?? tmpdir(),
      env: { ...process.env, ...this.config.env },
    });
    // Register before reading stdout: a short-lived command may close early.
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));

    // Остановка по сигналу: убиваем процесс сразу — stdout закроется, цикл ниже завершится.
    const onAbort = () => { if (!child.killed) child.kill(); };
    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts?.signal?.aborted) onAbort();

    // StringDecoder будет хранить незавершённые многобайтовые последовательности между чанками
    child.stdout.setEncoding("utf8");

    // ошибка запуска процесса (например, команда не найдена)
    const spawnError = new Promise<never>((_, reject) => {
      child.on("error", (err) => reject(new LlmError(`Не удалось запустить CLI: ${err.message}`)));
    });

    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-64_000);
    });

    // при EPIPE/ERR_STREAM_DESTROYED на пути ошибки spawn не даём упасть серверу
    child.stdin.on("error", () => {});
    child.stdin.write(prompt);
    child.stdin.end();

    // стримим stdout; гонимся со spawnError, чтобы упасть, если процесс не стартовал;
    // finally гарантирует завершение дочернего процесса при раннем return генератора
    let outChars = 0;
    try {
      const stdoutIterator = child.stdout[Symbol.asyncIterator]();
      while (true) {
        const next = await Promise.race([stdoutIterator.next(), spawnError]);
        if (opts?.signal?.aborted) break;
        const text = output.read(next.done ? "" : next.value as string, !!next.done);
        outChars += text.length;
        if (text) yield text;
        if (next.done) break;
      }

      const code: number | null = await Promise.race([
        closed,
        spawnError,
      ]);
      // Убитый по сигналу процесс завершается ненулевым кодом — это не ошибка.
      if (code !== 0 && !opts?.signal?.aborted) {
        throw new LlmError(`CLI завершился с кодом ${code}: ${stderr}`);
      }
      opts?.onUsage?.({
        promptTokens: output.usage?.promptTokens ?? estimateTokens(renderPrompt(input)),
        completionTokens: output.usage?.completionTokens ?? estimateTokens(outChars),
        estimated: !output.usage,
        provider: "cli",
        model: this.config.model ? `${this.config.command} (${this.config.model})` : this.config.command,
        durationMs: Date.now() - startedAt,
      });
    } finally {
      opts?.signal?.removeEventListener("abort", onAbort);
      if (!child.killed) child.kill();
      await closed;
    }
  }
}
