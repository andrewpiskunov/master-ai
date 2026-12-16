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
// Через --config, а не --disable: незнакомую функцию другая версия Codex пропустит, а не упадёт.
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
    case "codex":
      return { ...launch, args: insertArgs(launch.args, disable("hooks", "plugins", "apps")) };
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
  "in_app_browser", "multi_agent", "goals", "tool_suggest", "skill_search", "workspace_dependencies",
];
const REPLACED_FLAG = /^(?:--model|-m|--effort)$/;
const REPLACED_CONFIG = /^(?:model_reasoning_effort|service_tier|web_search)\s*=/;

// Запуск для быстрых задач: своя модель, без инструментов и с низким уровнем рассуждений.
// Иначе CLI берёт уровень из личных настроек, и лёгкая модель может думать больше минуты.
export function forFastTasks(launch: CliLaunch, { model, fastMode }: Pick<FastLlmSettings, "model" | "fastMode">): CliLaunch {
  const kept: string[] = [];
  for (let i = 0; i < launch.args.length; i++) {
    const [arg, value = ""] = [launch.args[i], launch.args[i + 1]];
    const isConfig = arg === "--config" || arg === "-c";
    // Обычную модель CLI оставляем, если быстрая не указана.
    if (REPLACED_FLAG.test(arg) && (model || arg === "--effort")) i++;
    else if (isConfig && REPLACED_CONFIG.test(value)) i++;
    else if (/^--effort=/.test(arg) || (model && /^--model=/.test(arg))) continue;
    else if (arg.startsWith("--config=") && REPLACED_CONFIG.test(arg.slice("--config=".length))) continue;
    else kept.push(arg);
  }
  const modelArgs = model ? ["--model", model] : [];
  const args = cliExecutable(launch.command) === "codex"
    ? [...modelArgs, ...config('model_reasoning_effort="low"', 'web_search="disabled"', ...(fastMode ? ['service_tier="fast"'] : [])), ...disable(...CODEX_TOOLS)]
    : [...modelArgs, "--effort", "low", "--tools=", "--no-session-persistence"];
  return { ...launch, args: insertArgs(kept, args) };
}
