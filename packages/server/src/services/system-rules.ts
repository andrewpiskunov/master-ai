import type { SystemRule } from "@master-ai/shared";

export type Section = Pick<SystemRule, "path" | "page" | "text">;
const listItem = /^\s*(?:[-*+]|\d+[.)])\s+/;

// Пустая строка внутри списка с разреженными пунктами не завершает список.
// Цельные блоки, включая длинные таблицы, могут превышать мягкий предел.
export function splitSection(text: string): string[] {
  if (text.length <= 3000) return [text];
  const blocks: string[] = [];
  let inList = false;
  for (const paragraph of text.split(/\n[ \t]*\n+/)) {
    if (inList && (listItem.test(paragraph) || /^\s/.test(paragraph))) {
      blocks[blocks.length - 1] += "\n\n" + paragraph;
    } else if (paragraph.length > 3000 && !listItem.test(paragraph) && !/^\s*\||\|[^\n]*\n\s*:?-{3}| \| /m.test(paragraph)) {
      inList = false;
      let start = 0;
      while (paragraph.length - start > 3000) {
        const part = paragraph.slice(start, start + 2500);
        const space = Math.max(part.lastIndexOf(" "), part.lastIndexOf("\n"));
        const end = start + (space >= 1000 ? space : part.length);
        blocks.push(paragraph.slice(start, end));
        start = end + Number(space >= 1000);
      }
      blocks.push(paragraph.slice(start));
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
  return parseMarkdown(markdown);
}

export function parseBookText(markdown: string, title: string): Section[] {
  return parseMarkdown(markdown, title);
}

export function suggestedExclude(path: string[]): boolean {
  return path.some((title) => /^(?:содержание|оглавление|(?:алфавитный |предметный )?указатель|глоссарий|(?:англо-русский |русско-английский )?словар[ьи]|выходные данные|авторы|над книгой работали|table of contents|contents|index|glossary|credits)(?:$|[ .:])/i.test(
    title.replace(/^(?:(?:приложение|глава) [а-яa-z0-9]+[.:]?\s+|\d+[.)]\s+)/i, ""),
  ));
}

function parseMarkdown(markdown: string, bookTitle?: string): Section[] {
  const sections: Section[] = [];
  const headings: string[] = [];
  let page: number | null = null;
  let lines: string[] = [];
  function flush() {
    const text = lines.join("\n").trim();
    lines = [];
    if (!text) return;
    if (!bookTitle && !headings[0]) throw new Error("Начните файл с названия главы (#).");
    const path = headings.filter(Boolean);
    if (!path.length && bookTitle) path.push(bookTitle);
    for (const part of splitSection(text)) sections.push({ path, page, text: part });
  }

  const pattern = bookTitle ? /^(#{1,6})\s+(.+?)\s*$/ : /^(#{1,4})(?:\s+|$)(.*)$/;
  for (const line of markdown.replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
    const heading = pattern.exec(line);
    if (bookTitle && heading && !heading[2].trim()) {
      lines.push(line);
      continue;
    }
    if (heading) {
      flush();
      const depth = heading[1].length;
      const title = heading[2].trim();
      if (!title) throw new Error("Укажите текст заголовка.");
      if (!bookTitle && depth > 1 && !headings[0]) throw new Error("Перед разделом нужна глава (#).");
      headings.length = depth - 1;
      headings.push(title);
      continue;
    }
    const marker = /^\s*<!--\s*стр\.\s*(\d+)\s*-->\s*$/.exec(line);
    if (marker && (!bookTitle || Number.isSafeInteger(Number(marker[1])))) {
      if (bookTitle) flush();
      else if (!headings.length || lines.some((s) => s.trim()) || !Number.isSafeInteger(Number(marker[1]))) {
        throw new Error("Поставьте номер страницы после заголовка.");
      }
      page = Number(marker[1]);
    } else {
      if (!bookTitle && /^\s*<!--\s*стр\./.test(line)) throw new Error("Укажите страницу в виде <!-- стр. 94 -->.");
      lines.push(line);
    }
  }
  flush();
  if (!sections.length && !bookTitle) throw new Error("Добавьте главу с текстом правил.");
  return sections;
}
