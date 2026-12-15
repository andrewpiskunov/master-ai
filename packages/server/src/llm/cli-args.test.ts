import { describe, expect, it } from "vitest";
import { cliSupportsModel, forFastTasks, withoutPlugins } from "./cli-args.js";

// Аргументы codex без списка отключённых функций — чтобы сравнивать остальное.
const visible = (args: string[]) => args.filter((arg, i) => !arg.startsWith("features.") && !args[i + 1]?.startsWith("features."));
const disabled = (args: string[]) => args.filter((arg) => arg.startsWith("features."));

describe("запуск без плагинов", () => {
  it("codex: отключает хуки, плагины и приложения до чтения stdin, сохраняя настройки мастера", () => {
    const { args, env } = withoutPlugins({ command: "codex", args: ["exec", "--model", "big", "--config", 'model_reasoning_effort="medium"', "-"] });
    expect(args).toEqual([
      "exec", "--model", "big", "--config", 'model_reasoning_effort="medium"',
      "--config", "features.hooks=false", "--config", "features.plugins=false", "--config", "features.apps=false", "-",
    ]);
    expect(env).toBeUndefined();
  });

  it("claude: включает безопасный режим переменной, аргументы не меняет", () => {
    expect(withoutPlugins({ command: "claude", args: ["-p"] })).toEqual({ command: "claude", args: ["-p"], env: { CLAUDE_CODE_SAFE_MODE: "1" } });
  });

  it("чужую команду не трогает", () => {
    const launch = { command: "my-llm", args: ["chat"] };
    expect(withoutPlugins(launch)).toBe(launch);
  });
});

describe("запуск для быстрых задач", () => {
  const tail = ["--effort", "low", "--tools=", "--no-session-persistence"];
  it.each([
    [["-p"], "haiku", ["-p", "--model", "haiku", ...tail]],
    [["-p", "--model", "opus", "--effort", "max"], "haiku", ["-p", "--model", "haiku", ...tail]],
    [["-p", "--model=opus", "--effort=max", "--verbose"], "haiku", ["-p", "--verbose", "--model", "haiku", ...tail]],
    [["-p", "--model", "opus", "--effort", "max"], undefined, ["-p", "--model", "opus", ...tail]],
  ])("claude: %j, модель %s", (args, model, expected) => {
    expect(forFastTasks({ command: "claude", args }, { model }).args).toEqual(expected);
  });

  const low = ["--config", 'model_reasoning_effort="low"', "--config", 'web_search="disabled"'];
  it.each([
    [["exec", "-"], ["exec", "--model", "luna", ...low, "-"]],
    [["exec", "-m", "big", "--color", "never", "-"], ["exec", "--color", "never", "--model", "luna", ...low, "-"]],
    [["exec", "--config", 'model_reasoning_effort="xhigh"', "-c", 'model_provider="proxy"', "-"], ["exec", "-c", 'model_provider="proxy"', "--model", "luna", ...low, "-"]],
    [["exec", "-c", "model_reasoning_effort=high", '--config=service_tier="fast"', "-"], ["exec", "--model", "luna", ...low, "-"]],
  ])("codex: %j", (args, expected) => {
    const launch = forFastTasks({ command: "C:\\tools\\codex.exe", args }, { model: "luna" });
    expect(visible(launch.args)).toEqual(expected);
    expect(disabled(launch.args)).toContain("features.shell_tool=false");
    expect(launch.args.at(-1)).toBe("-");
  });

  it("режим Fast включается только по выбору мастера", () => {
    const tier = (fastMode?: boolean) => forFastTasks({ command: "codex", args: ["exec", "-"] }, { model: "luna", fastMode }).args.includes('service_tier="fast"');
    expect(tier()).toBe(false);
    expect(tier(true)).toBe(true);
  });
});

describe("cliSupportsModel", () => {
  it("знает только claude и codex, в том числе с путём и расширением", () => {
    expect(cliSupportsModel("claude")).toBe(true);
    expect(cliSupportsModel("C:\\tools\\codex.cmd")).toBe(true);
    expect(cliSupportsModel("my-llm")).toBe(false);
  });
});
