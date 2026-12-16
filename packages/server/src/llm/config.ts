import type { LLMProvider } from "./provider.js";
import type { CliProviderInfo } from "@master-ai/shared";
import { CliProvider } from "./cli.js";
import { cliExecutable, cliSupportsModel, withoutPlugins } from "./cli-args.js";

export function getCliProviderInfo(env: NodeJS.ProcessEnv = process.env): CliProviderInfo {
  // Для интерфейса достаточно имени исполняемого файла; пути и аргументы не отдаём.
  const command = (env.MASTER_AI_LLM_CMD ?? "claude").split(/[\\/]/).pop() ?? "claude";
  const executable = cliExecutable(command);
  const name = executable === "codex" ? "Codex" : executable === "claude" ? "Claude Code" : command;
  return { name, command, supportsModel: cliSupportsModel(command), supportsFastMode: executable === "codex" };
}

// Аргументы, с которыми клиент отвечает текстом и ничего не меняет на диске.
const codexArgs = "exec --skip-git-repo-check --sandbox read-only --ephemeral --color never -";

export function loadProvider(env: NodeJS.ProcessEnv = process.env): LLMProvider {
  const kind = env.MASTER_AI_LLM ?? "cli";
  if (kind === "cli") {
    const command = env.MASTER_AI_LLM_CMD ?? "claude";
    const args = (env.MASTER_AI_LLM_ARGS ?? (cliExecutable(command) === "codex" ? codexArgs : "-p")).split(" ").filter(Boolean);
    const launch = { command, args };
    return new CliProvider(env.MASTER_AI_LLM_PLUGINS === "on" ? launch : withoutPlugins(launch));
  }
  throw new Error(`Неизвестный LLM-провайдер: ${kind}`);
}
