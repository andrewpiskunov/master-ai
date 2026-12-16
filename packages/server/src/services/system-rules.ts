import type { SystemRule } from "@master-ai/shared";

type Section = Pick<SystemRule, "path" | "page" | "text">;
const listItem = /^\s*(?:[-*+]|\d+[.)])\s+/;

// Пустая строка внутри списка с разреженными пунктами не завершает список.
// Цельные блоки, включая длинные таблицы, могут превышать мягкий предел.
function splitSection(text: string): string[] {
  if (text.length <= 3000) return [text];
  const blocks: string[] = [];
  let inList = false;
  for (const paragraph of text.split(/\n[ \t]*\n+/)) {
    if (inList && (listItem.test(paragraph) || /^\s/.test(paragraph))) {
      blocks[blocks.length - 1] += "\n\n" + paragraph;
    } else {
      blocks.push(paragraph);
      inList = listItem.test(paragraph);
    }
  }
  const chunks: string[] = [];
  let current = "";
  let remaining = text.length;
  for (const block of blocks) {
    const next = current ? current + "\n\n" + block : block;
    if (current && (next.length > 3000 || (current.length >= 1800 && remaining >= 1000))) {
      chunks.push(current);
      current = block;
    } else {
      current = next;
    }
    remaining -= block.length + 2;
  }
  if (current) chunks.push(current);
  return chunks;
}

export function parseRules(markdown: string): Section[] {
  const sections: Section[] = [];
  const headings: string[] = [];
  let page: number | null = null;
  let lines: string[] = [];
  function flush() {
    const text = lines.join("\n").trim();
    lines = [];
    if (!text) return;
    if (!headings[0]) throw new Error("Начните файл с названия главы (#).");
    for (const part of splitSection(text)) sections.push({ path: headings.filter(Boolean), page, text: part });
  }

  for (const line of markdown.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const heading = /^(#{1,4})(?:\s+|$)(.*)$/.exec(line);
    if (heading) {
      flush();
      const depth = heading[1].length;
      const title = heading[2].trim();
      if (!title) throw new Error("Укажите текст заголовка.");
      if (depth > 1 && !headings[0]) throw new Error("Перед разделом нужна глава (#).");
      headings.length = depth - 1;
      headings.push(title);
      continue;
    }
    const marker = /^\s*<!--\s*стр\.\s*(\d+)\s*-->\s*$/.exec(line);
    if (marker) {
      if (!headings.length || lines.some((s) => s.trim()) || !Number.isSafeInteger(Number(marker[1]))) {
        throw new Error("Поставьте номер страницы после заголовка.");
      }
      page = Number(marker[1]);
    } else {
      if (/^\s*<!--\s*стр\./.test(line)) throw new Error("Укажите страницу в виде <!-- стр. 94 -->.");
      lines.push(line);
    }
  }
  flush();
  if (!sections.length) throw new Error("Добавьте главу с текстом правил.");
  return sections;
}
