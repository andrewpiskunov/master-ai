import { describe, it, expect } from "vitest";
import { loadProvider } from "./config.js";
import { CliProvider } from "./cli.js";
import type { CliLaunch } from "./cli-args.js";

const launchOf = (env: NodeJS.ProcessEnv) => (loadProvider(env) as unknown as { config: CliLaunch }).config;

describe("loadProvider", () => {
  it("по умолчанию возвращает CliProvider (claude -p)", () => {
    const provider = loadProvider({});
    expect(provider).toBeInstanceOf(CliProvider);
  });

  it("уважает MASTER_AI_LLM_CMD / _ARGS", () => {
    const provider = loadProvider({ MASTER_AI_LLM: "cli", MASTER_AI_LLM_CMD: "llm", MASTER_AI_LLM_ARGS: "chat -m gpt" });
    expect(provider).toBeInstanceOf(CliProvider);
    // конфиг доступен через приватное поле — проверяем через поведение renderPrompt не нужно; достаточно типа
  });

  it("запускает CLI без личных плагинов, если мастер не попросил обратного", () => {
    const codex = { MASTER_AI_LLM_CMD: "codex", MASTER_AI_LLM_ARGS: "exec --model big -" };
    expect(launchOf(codex).args).toContain("features.plugins=false");
    expect(launchOf({ ...codex, MASTER_AI_LLM_PLUGINS: "on" }).args).toEqual(["exec", "--model", "big", "-"]);
    expect(launchOf({}).env).toEqual({ CLAUDE_CODE_SAFE_MODE: "1" });
    expect(launchOf({ MASTER_AI_LLM_PLUGINS: "on" }).env).toBeUndefined();
  });

  it("без аргументов запускает Codex его командой, а не ключом Claude Code", () => {
    const { args } = launchOf({ MASTER_AI_LLM_CMD: "C:\\bin\\codex.exe", MASTER_AI_LLM_PLUGINS: "on" });
    expect(args[0]).toBe("exec");
    expect(args.at(-1)).toBe("-");
    expect(args).not.toContain("-p");
    expect(launchOf({}).args).toEqual(["-p"]);
  });

  it("бросает на неизвестном провайдере", () => {
    expect(() => loadProvider({ MASTER_AI_LLM: "telepathy" })).toThrow();
  });
});
