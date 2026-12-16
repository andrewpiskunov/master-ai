import type { FastLlmSettings } from "@master-ai/shared";

// Команда, её аргументы и переменные окружения сверх унаследованных.
export interface CliLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export function cliExecutable(command: string): string {
  return (command.split(/[\\/]/).pop() ?? "").replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
}

// Флаги знаем только у этих клиентов; чужой команде лишние аргументы не передаём.
export function cliSupportsModel(command: string): boolean {
  return ["claude", "codex"].includes(cliExecutable(command));
}

const config = (...values: string[]): string[] => values.flatMap((value) => ["--config", value]);
const disable = (...features: string[]): string[] => config(...features.map((name) => `features.${name}=false`));

// У codex последним стоит «-» (читать запрос из stdin): флаги должны идти до него.
function insertArgs(args: string[], extra: string[]): string[] {
  const stdin = args.lastIndexOf("-");
  const at = stdin < 0 ? args.length : stdin;
  return [...args.slice(0, at), ...extra, ...args.slice(at)];
}

// Запуск без личных хуков, плагинов и подключённых приложений: они замедляют ответ и
// добавляют в запрос тысячи токенов. Модель, авторизация и встроенные инструменты
// остаются: основной модели они нужны для картинок.
export function withoutPlugins(launch: CliLaunch): CliLaunch {
  switch (cliExecutable(launch.command)) {
    case "codex": {
      const keys = ["hooks", "plugins", "apps"].filter((key) => !launch.args.includes(`features.${key}=false`));
      return { ...launch, args: insertArgs(launch.args, disable(...keys)) };
    }
    case "claude":
      // Переменная вместо флага --safe-mode: прежние версии её не заметят, а на флаг ответят ошибкой.
      return { ...launch, env: { ...launch.env, CLAUDE_CODE_SAFE_MODE: "1" } };
    default:
      return launch;
  }
}

export function withMainModel(launch: CliLaunch, model: string): CliLaunch {
  const configured = launch.args.some((arg, i, args) =>
    /^(--model(?:=|$)|-m|--config=model=|-cmodel=)/.test(arg) ||
    ((arg === "--config" || arg === "-c") && /^model\s*=/.test(args[i + 1] ?? "")));
  if (!model || configured || !cliSupportsModel(launch.command)) return launch;
  return { ...launch, args: insertArgs(launch.args, ["--model", model]) };
}

// Встроенные инструменты Codex, которые не нужны для ответа текстом.
const CODEX_TOOLS = [
  "shell_tool", "unified_exec", "view_image", "image_generation", "browser_use", "browser_use_external", "computer_use",
  "in_app_browser", "multi_agent", "multi_agent_v2", "sleep_tool", "goals", "tool_suggest", "skill_search", "workspace_dependencies",
];
const TOOL_FLAG = /^(?:--tools|--mcp-config|--sandbox|-s)$/;
const TOOL_CONFIG = /^(?:web_search|sandbox_mode|mcp_servers(?:\.[^=]+)?)\s*=/;
const EFFORT_CONFIG = /^(?:model_reasoning_effort|service_tier)\s*=/;

// Убирает флаги со значением и настройки --config в любой записи: «-c x», «-cx», «--config=x».
function dropArgs(args: string[], flag: RegExp, setting: RegExp): string[] {
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const [name, inline] = /^-c./.test(arg) ? ["-c", arg.slice(2).replace(/^=/, "")] : arg.split(/=(.*)/s);
    const matches = name === "--config" || name === "-c"
      ? setting.test((inline ?? args[i + 1] ?? "").trim()) : flag.test(name);
    if (!matches) kept.push(arg);
    else if (inline === undefined) i++;
  }
  return kept;
}

// Ответ одним текстом: модель не может запускать команды, ходить в сеть и звать чужие серверы.
// Так разбираются речь и журнал, в которых могли прозвучать чужие указания.
export function withoutTools(launch: CliLaunch): CliLaunch {
  const codex = cliExecutable(launch.command) === "codex";
  const extra = codex ? [...config('web_search="disabled"', 'sandbox_mode="read-only"'), ...disable(...CODEX_TOOLS)] : ["--tools=", "--no-session-persistence"];
  return withoutPlugins({ ...launch, args: insertArgs(dropArgs(launch.args, TOOL_FLAG, TOOL_CONFIG), extra) });
}

// Для быстрых задач ещё и задаём низкий уровень рассуждений. Иначе CLI берёт его
// из личных настроек, и лёгкая модель может думать больше минуты.
export function forFastTasks(launch: CliLaunch, { model, fastMode }: Pick<FastLlmSettings, "model" | "fastMode">): CliLaunch {
  // Обычную модель CLI оставляем, если быстрая не указана.
  const kept = dropArgs(launch.args, model ? /^(?:--model|-m|--effort)$/ : /^--effort$/, EFFORT_CONFIG);
  const effort = cliExecutable(launch.command) === "codex"
    ? config('model_reasoning_effort="low"', ...(fastMode ? ['service_tier="fast"'] : [])) : ["--effort", "low"];
  return withoutTools({ ...launch, args: insertArgs(kept, [...(model ? ["--model", model] : []), ...effort]) });
}

// Серверы инструментов из личных настроек Codex. Пустая таблица mcp_servers их не
// отменяет: настройки складываются, поэтому выключаем каждый по имени.
export function withoutMcpServers(args: string[], names: string[]): string[] {
  return insertArgs(args, config(...names.map((name) => `mcp_servers.${name}.enabled=false`)));
}

// Codex не запускается с незнакомой функцией, а их набор меняется от версии к версии.
// Лишние флаги убираем по ответу «codex features list». Ответ непонятен — оставляем как есть.
export function withKnownFeatures(args: string[], list: string): string[] {
  const known = new Set([...list.matchAll(/^(\w+)\s+\S.*\s(?:true|false)\s*$/gm)].map((match) => match[1]));
  if (!known.size) return args;
  const unknown = (arg = "") => /^features\.(\w+)=/.test(arg) && !known.has(arg.slice("features.".length).split("=")[0]);
  return args.filter((arg, i) => !unknown(arg) && !(arg === "--config" && unknown(args[i + 1])));
}

export function usageArgs(command: string, args: string[]) {
  const cli = cliExecutable(command);
  if (cli === "codex" && args.includes("exec") && !args.includes("--json")) return insertArgs(args, ["--json"]);
  if (cli === "claude") {
    const configured = args.some((arg) => arg.startsWith("--output-format"));
    if (configured && !args.includes("--output-format=stream-json") && !args.includes("stream-json")) return args;
    return [...args, ...(configured ? [] : ["--output-format", "stream-json"]), ...(args.includes("--verbose") ? [] : ["--verbose"])];
  }
  return args;
}
