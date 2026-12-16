import { parse } from "node:path";
import type { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import type { SystemBook } from "@master-ai/shared";
import { SystemError } from "./game-systems.js";
import type { Section } from "./system-rules.js";

const pdfLimit = 200 * 1024 * 1024;
const textLimit = 20 * 1024 * 1024;
type BookInfo = Pick<SystemBook, "title" | "fileName" | "format">;
export type BookInput = { data: Uint8Array; info: BookInfo };
export type ParsedBook = { sections: Section[]; pageCount: number | null };

async function readBook(name: string, stream: Readable, length: number | undefined, signal: AbortSignal): Promise<BookInput> {
  const chunks: Buffer[] = [];
  let size = 0;
  let pdf: boolean | undefined;
  if (length && length > pdfLimit) throw new SystemError(413, "Выберите PDF до 200 МБ или текст до 20 МБ.");
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted();
    chunks.push(chunk);
    size += chunk.length;
    if (pdf === undefined && size >= 5) pdf = Buffer.concat(chunks, 5).toString("latin1") === "%PDF-";
    if (size > pdfLimit) throw new SystemError(413, "Выберите PDF до 200 МБ.");
    if (pdf === false && Math.max(length ?? 0, size) > textLimit) throw new SystemError(413, "Выберите текст до 20 МБ.");
  }
  const file = parse(name.replaceAll("\\", "/"));
  const info: BookInfo = {
    fileName: file.base, title: file.name.trim().slice(0, 300) || "Без названия",
    format: pdf ? "pdf" : file.ext.toLowerCase() === ".md" ? "md" : "txt",
  };
  // У маленьких Buffer общий пул, его нельзя передать рабочему потоку.
  const data = new Uint8Array(size);
  let start = 0;
  for (const chunk of chunks) {
    data.set(chunk, start);
    start += chunk.length;
  }
  if (!pdf && data.includes(0)) {
    throw new SystemError(400, "Не удалось прочитать файл. Проверьте PDF или выберите текстовый файл.");
  }
  return { data, info };
}

export async function parseUpload(name: string, stream: Readable, length: number | undefined, signal: AbortSignal) {
  const input = await readBook(name, stream, length, signal);
  signal.throwIfAborted();
  const worker = new Worker(new URL("./book-worker.mjs", import.meta.url), {
    workerData: input, transferList: [input.data.buffer as ArrayBuffer],
    resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 48 },
    stdout: true, stderr: true,
  });
  // Диагностика сторонней библиотеки может содержать фрагменты файла.
  worker.stdout.resume();
  worker.stderr.resume();
  const stop = () => { void worker.terminate(); };
  signal.addEventListener("abort", stop, { once: true });
  let timeout: NodeJS.Timeout | undefined;
  try {
    const result = await new Promise<ParsedBook>((resolve, reject) => {
      const fail = () => reject(new SystemError(400, "Не удалось разобрать книгу. Проверьте файл или разделите его на части."));
      worker.once("error", fail);
      worker.once("exit", fail);
      worker.once("message", (message: ParsedBook | { error: string }) => {
        if ("error" in message) reject(new SystemError(400, message.error));
        else resolve(message);
      });
      timeout = setTimeout(() => reject(new SystemError(408, "Разбор занял больше двух минут. Разделите книгу на части.")), 120_000);
    });
    return { ...result, info: input.info };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
    await worker.terminate();
  }
}
