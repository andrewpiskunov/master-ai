import { describe, it, expect, vi } from "vitest";
import { CliProvider, renderPrompt } from "./cli.js";
import { LlmError } from "./provider.js";

async function collect(iter: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const c of iter) out += c;
  return out;
}

const input = { messages: [{ role: "user" as const, content: "привет" }] };

describe("renderPrompt", () => {
  it("склеивает system и сообщения", () => {
    const text = renderPrompt({ system: "ты ГМ", messages: [{ role: "user", content: "привет" }] });
    expect(text).toContain("ты ГМ");
    expect(text).toContain("user: привет");
  });
});

describe("CliProvider", () => {
  it("стримит stdout подставной команды (эхо stdin)", async () => {
    // node-команда: читает stdin, печатает 'ECHO:' + ввод
    const provider = new CliProvider({
      command: "node",
      args: ["-e", "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write('ECHO:'+d))"],
    });
    const out = await collect(provider.complete(input));
    expect(out).toContain("ECHO:");
    expect(out).toContain("user: привет");
  });

  it("добавляет свои переменные окружения к унаследованным", async () => {
    const provider = new CliProvider({
      command: "node",
      args: ["-e", "process.stdout.write(process.env.MASTER_AI_TEST+':'+!!(process.env.PATH||process.env.Path))"],
      env: { MASTER_AI_TEST: "своя" },
    });
    expect(await collect(provider.complete(input))).toBe("своя:true");
  });

  it("бросает LlmError при ненулевом коде выхода", async () => {
    const provider = new CliProvider({
      command: "node",
      args: ["-e", "process.stderr.write('boom');process.exit(3)"],
    });
    await expect(collect(provider.complete(input))).rejects.toBeInstanceOf(LlmError);
  });

  it("бросает LlmError если команда не найдена", async () => {
    const provider = new CliProvider({ command: "definitely-not-a-real-cmd-xyz", args: [] });
    await expect(collect(provider.complete(input))).rejects.toBeInstanceOf(LlmError);
  });

  it("сигнал остановки убивает процесс сразу, без ошибки; частичный вывод сохраняется", async () => {
    // Команда печатает начало и «зависает» надолго — как claude -p, который не стримит.
    const provider = new CliProvider({
      command: "node",
      args: ["-e", "process.stdout.write('Начало');setTimeout(()=>process.stdout.write('хвост'),60_000)"],
    });
    const abort = new AbortController();
    let out = "";
    const started = Date.now();
    const run = (async () => {
      for await (const c of provider.complete(input, { signal: abort.signal })) out += c;
    })();
    await vi.waitFor(() => expect(out).toBe("Начало"), 5_000); // дождались первого чанка
    abort.abort();
    await run; // завершилось без LlmError
    expect(out).toBe("Начало");
    expect(Date.now() - started).toBeLessThan(5_000); // не ждали 60 секунд
  });

  it("корректно собирает многобайтовые символы (UTF-8) при разбивке на границах чанков", async () => {
    // Пишет первые 3 байта «Привет» (оба байта П + первый байт р), затем остаток.
    // Без setEncoding('utf8') первый чанк даст «П» + replacement char, итог будет не «Привет».
    const provider = new CliProvider({
      command: "node",
      args: [
        "-e",
        "const b=Buffer.from('Привет','utf8');process.stdout.write(b.subarray(0,3));setTimeout(()=>process.stdout.write(b.subarray(3)),20)",
      ],
    });
    const out = await collect(provider.complete(input));
    expect(out).toBe("Привет");
  });
});
