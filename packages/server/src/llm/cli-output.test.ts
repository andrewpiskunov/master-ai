import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { CliProvider } from "./cli.js";
import { usageArgs } from "./cli-args.js";
import { CliOutput } from "./cli-output.js";

vi.mock("node:child_process", () => ({ execFile: vi.fn(), spawn: vi.fn() }));

it("провайдер передаёт в статистику фактический расход, в приложение только текст", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const servers = [{ name: "repl", enabled: true }, { name: "off", enabled: false }, { name: "имя.с точкой", enabled: true }];
  const features = "plugins  stable  true\napps  stable  true\nshell_tool  stable  true\n";
  vi.mocked(execFile).mockImplementation(((_command: string, args: string[], _options: unknown, done: (error: null, stdout: string) => void) => {
    done(null, args.includes("features") ? features : JSON.stringify(servers));
  }) as unknown as typeof execFile);
  child.stdin.once("finish", () => {
    child.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"Ответ"}}\n');
    child.stdout.end('{"type":"turn.completed","usage":{"input_tokens":9100,"output_tokens":16}}');
    child.emit("close", 0);
  });
  const provider = new CliProvider({ command: "codex", args: ["exec", "-m", "big", "-"] }).forFastTasks({ provider: "cli" });
  const onUsage = vi.fn();
  const stream = provider.complete({ messages: [{ role: "user", content: "Тест" }] }, { onUsage });
  let text = "";
  for await (const chunk of stream) text += chunk;
  expect(text).toBe("Ответ");
  expect(spawn).toHaveBeenCalledWith("codex", expect.arrayContaining([
    "--json", "-m", "big", 'model_reasoning_effort="low"', "features.plugins=false", "features.shell_tool=false", "mcp_servers.repl.enabled=false",
  ]), expect.anything());
  const args = vi.mocked(spawn).mock.calls[0][1];
  expect(args.filter((arg) => arg.startsWith("mcp_servers."))).toHaveLength(1);
  // Функцию, которой нет в этой версии, не передаём: Codex с ней не запустится.
  expect(args).not.toContain("features.goals=false");
  expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ promptTokens: 9100, completionTokens: 16, estimated: false }));
});

it("Codex отдаёт только ответ и учитывает кеш ровно один раз", () => {
  const args = usageArgs("codex", ["exec", "-"]);
  expect(args).toEqual(["exec", "--json", "-"]);
  const output = new CliOutput("codex", args);
  expect(output.read('{"type":"item.completed","item":{"type":"agent_message","phase":"commentary","text":"Сейчас проверю"}}\n')).toBe("");
  expect(output.read('{"type":"item.completed","item":{"type":"reasoning","text":"лишнее"}}\r\n{"type":')).toBe("");
  expect(output.read('"item.completed","item":{"type":"agent_message","text":"Ответ"}}\n')).toBe("Ответ");
  expect(output.read('{"type":"turn.completed","usage":{"input_tokens":9300,"cached_input_tokens":9000,"output_tokens":21}}', true)).toBe("");
  expect(output.usage).toEqual({ promptTokens: 9300, completionTokens: 21 });
});

it("Claude Code отдаёт результат один раз и включает чтение и запись кеша", () => {
  const args = usageArgs("claude", ["-p"]);
  expect(args).toEqual(["-p", "--output-format", "stream-json", "--verbose"]);
  expect(usageArgs("claude", args)).toEqual(args);
  expect(usageArgs("claude", ["-p", "--output-format=stream-json"])).toEqual(["-p", "--output-format=stream-json", "--verbose"]);
  const output = new CliOutput("claude", args);
  const event = { type: "result", result: "Текст", usage: {
    input_tokens: 40, output_tokens: 7, cache_creation_input_tokens: 100, cache_read_input_tokens: 500,
  } };
  expect(output.read('{"type":"assistant","message":"Текст"}\n' + JSON.stringify(event) + "\n")).toBe("Текст");
  expect(output.usage).toEqual({ promptTokens: 640, completionTokens: 7 });
});

it("не принимает повреждённый расход, не раскрывает служебный текст и не меняет чужую команду", () => {
  const output = new CliOutput("codex", ["exec", "--json"]);
  output.read('{"type":"turn.completed","usage":{"input_tokens":-1,"output_tokens":1}}\n');
  expect(output.usage).toBeUndefined();
  expect(() => output.read("СЕКРЕТ\n")).toThrow(/^Не удалось прочитать ответ CLI/);
  const plain = new CliOutput("other", usageArgs("other", ["--json"]));
  expect(plain.read("обычный текст")).toBe("обычный текст");
});
