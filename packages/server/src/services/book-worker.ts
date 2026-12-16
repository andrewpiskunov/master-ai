import { parentPort, workerData } from "node:worker_threads";
import type { BookInput, ParsedBook } from "./book-upload.js";
import { parseBookText } from "./system-rules.js";

async function parse({ data, info }: BookInput): Promise<ParsedBook> {
  if (info.format === "pdf") {
    const { extractPdf } = await import("./book-pdf.js");
    return extractPdf(data, info.title);
  }
  let markdown: string;
  try {
    markdown = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    markdown = new TextDecoder("windows-1251").decode(data);
  }
  return { sections: parseBookText(markdown, info.title), pageCount: null };
}

try {
  parentPort!.postMessage(await parse(workerData));
} catch (error) {
  const message = error instanceof Error && error.name === "PasswordException"
    ? "PDF защищён паролем. Выберите копию без пароля."
    : error instanceof Error && error.name === "ScanError"
      ? "Похоже, это скан. Выберите PDF с текстовым слоем или вставьте текст."
      : "Файл повреждён или не читается. Проверьте его и попробуйте другую копию.";
  parentPort!.postMessage({ error: message });
}
