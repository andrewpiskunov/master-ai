import { z } from "zod";
import { cliExecutable } from "./cli-args.js";
import { LlmError } from "./provider.js";

const tokens = z.number().int().nonnegative();
const counts = z.object({
  input_tokens: tokens, output_tokens: tokens,
  cache_creation_input_tokens: tokens.optional(), cache_read_input_tokens: tokens.optional(),
});

// В ответ приложения идут только реплики модели. В служебных событиях могут
// встречаться содержимое запроса, сообщения инструментов и личные настройки.
export class CliOutput {
  private buffer = "";
  private format: "codex" | "claude" | undefined;
  usage?: { promptTokens: number; completionTokens: number };

  constructor(command: string, args: string[]) {
    const cli = cliExecutable(command);
    if (cli === "codex" && args.includes("--json")) this.format = cli;
    if (cli === "claude" && (args.includes("--output-format=stream-json") ||
      args.some((arg, i) => arg === "--output-format" && args[i + 1] === "stream-json"))) this.format = cli;
  }

  read(chunk: string, end = false) {
    if (!this.format) return chunk;
    const lines = (this.buffer + chunk).split("\n");
    this.buffer = end ? "" : lines.pop()!;
    let text = "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { throw new LlmError("Не удалось прочитать ответ CLI. Проверьте формат вывода."); }
      if (this.format === "codex") {
        if (event?.type === "item.completed" && event.item?.type === "agent_message" &&
          event.item.phase !== "commentary" && typeof event.item.text === "string") {
          text += event.item.text;
        }
        if (event?.type !== "turn.completed") continue;
      } else {
        if (event?.type !== "result") continue;
        if (event.is_error) throw new LlmError("Claude Code не завершил запрос. Проверьте подключение и лимиты.");
        if (typeof event.result === "string") text += event.result;
      }
      const parsed = counts.safeParse(event.usage);
      if (!parsed.success) continue;
      const u = parsed.data;
      // В Codex кеш уже входит в input_tokens, Claude сообщает его отдельно.
      const cache = this.format === "claude" ? (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) : 0;
      this.usage = { promptTokens: u.input_tokens + cache, completionTokens: u.output_tokens };
    }
    return text;
  }
}
