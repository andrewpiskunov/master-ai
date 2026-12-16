import { measure, readingOrder, type Bookmark, type BookPage, type Line } from "./book-lines.js";
import { sectionParts, type Section } from "./system-rules.js";

function clean(value: string) {
  return value.replace(/[\x00-\x1f\u00ad\u200b-\u200f\ufeff]+/g, " ").replace(/\s+/g, " ").trim();
}

// В «Приложение A» буква бывает латинской в закладке и русской в тексте.
const lookalike: Record<string, string> = { a: "а", b: "в", c: "с", e: "е", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х" };

function key(title: string) {
  if (/[а-я]/i.test(title)) title = title.toLowerCase().replace(/[abcekmoptx]/g, (c) => lookalike[c]);
  return title.toLowerCase().replace(/^глава\s+(?:\d+|[ivxlcdm]+)[.:]\s*/i, "").replace(/ё/g, "е").replace(/[^\p{L}\d]/gu, "");
}

function titleCase(str: string) {
  if (str.toUpperCase() === str || /\p{Ll}\p{Lu}/u.test(str) || str[0] === str[0]?.toLowerCase() && /^\p{L}/u.test(str)) {
    str = str.replace(/\p{L}+/gu, (word) => /^(?:[IVXLCDM]+|КД|КС|СЛ|НР|HP|NPC|D|GM|ИП|НИП)$/.test(word) ? word : word.toLowerCase());
  }
  return str.replace(/\p{L}/u, (c) => c.toUpperCase());
}

function escapeMarkdown(value: string) {
  return value.replace(/[\\*_~`\[\]|<>]/g, "\\$&").replace(/^([#+=-])(?=\s|[#=-])/, "\\$1").replace(/^(\d+)([.)])(?=\s)/, "$1\\$2");
}

function joinLine(left: string, right: string) {
  if (!left) return right;
  if (/\p{L}[-\u00ad]$/u.test(left) && /^\p{L}/u.test(right)) {
    const hyphen = /^(?:то|либо|нибудь|ка|таки|тоа)(?!\p{L})/iu.test(right) || /(?:^|\s)(?:кое|куо)-$/iu.test(left)
      || /(?:^|\s)из-$/iu.test(left) && /^(?:за|под)(?!\p{L})/iu.test(right)
      || /(?:^|\s)по-$/iu.test(left) && /^(?:\p{L}+(?:ому|ему|ски|цки|ьи))(?!\p{L})/iu.test(right)
      || /^\p{Lu}/u.test(right);
    return (hyphen ? left : left.slice(0, -1)) + right;
  }
  return left + " " + right;
}

function table(lines: Line[], body: number) {
  const first = lines[0];
  const stable = lines.length > 1 && lines.every((l) => l.cells.length === first.cells.length &&
    l.starts.every((x, i) => Math.abs(x - first.starts[i]) <= body * 2.2));
  const rows = lines.map((l) => l.cells.map(escapeMarkdown).join(" | "));
  if (!stable) return rows.join("  \n");
  rows.splice(1, 0, first.cells.map(() => "---").join(" | "));
  return rows.map((row) => "| " + row + " |").join("\n");
}

type PrintedLine = Line & { printed: number };

function paragraphs(lines: PrintedLine[], body: number) {
  const blocks: string[] = [];
  const starts: { offset: number; page: number }[] = [];
  let length = 0;
  function add(text: string) {
    blocks.push(text);
    length += text.length + 2;
  }
  function mark(line: PrintedLine, offset: number) {
    if (line.printed !== starts.at(-1)?.page) starts.push({ offset, page: line.printed });
  }
  let paragraph = "";
  function flush() {
    if (paragraph) add(paragraph);
    paragraph = "";
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = lines[i - 1];
    if (line.cells.length > 1) {
      flush();
      mark(line, length);
      const start = i;
      while (lines[i + 1]?.cells.length > 1 && lines[i + 1].column === line.column) i++;
      add(table(lines.slice(start, i + 1), body));
      continue;
    }
    const [first, next] = line.items;
    const lead = first.str.trim();
    const bold = next && first.font !== next.font && /[^.][.:]$/.test(lead) && lead.length < 90 && line.str.startsWith(lead);
    const stat = next && first.font !== next.font && /^\d/.test(next.str.trim()) && /^\p{Lu}/u.test(lead);
    const separate = bold || stat || /^[•●▪]/.test(line.str) || line.size > body * 1.16 ||
      prev && (prev.size > body * 1.16 || prev.column === line.column && prev.y - line.y > body * 1.55 ||
        line.indent > 0.75 && line.indent < 2.8 && /^\p{Lu}/u.test(line.str) && !prev.str.endsWith("-"));
    if (separate) flush();
    const value = bold ? "**" + escapeMarkdown(lead) + "** " + escapeMarkdown(line.str.slice(lead.length).trim())
      : escapeMarkdown(line.str);
    paragraph = joinLine(paragraph, value);
    // После склейки переноса пробел и дефис могут исчезнуть.
    mark(line, length + paragraph.length - value.length);
  }
  flush();
  return { text: blocks.join("\n\n"), starts };
}

function heading(line: Line, body: number) {
  return line.size > body * 1.16 && line.str.length <= 130 && /\p{L}/u.test(line.str)
    && line.cells.length <= 2 && !/\.{3}/.test(line.str);
}

function pageLines(page: BookPage, metrics: ReturnType<typeof measure>) {
  const { body, content } = metrics;
  const lines = readingOrder(page, content(page), body);
  const result: Line[] = [];
  for (const line of lines) {
    const last = result.at(-1);
    if (last && last.column === line.column && heading(last, body) &&
      last.y - line.y < last.size * 1.48 && last.y > line.y &&
      (Math.abs(last.size - line.size) < body * 0.05 ||
        line.size > body * 1.16 && line.size < last.size && last.items.some((i) => i.size === line.size && i.font === line.items[0].font) ||
        line.str === line.str.toUpperCase() && line.size >= last.size * 0.76 && line.cells.length === 1)) {
      last.str = joinLine(last.str, line.str);
      last.items.push(...line.items);
    } else result.push(line);
  }
  return result;
}

function anchors(lines: Line[], outline: Bookmark[], body: number) {
  const at = new Map<number, Bookmark[]>();
  for (const mark of outline) {
    const name = key(mark.title);
    if (name.length < 2) continue;
    let index = lines.findIndex((line) => heading(line, body) && key(line.str) === name);
    if (index < 0) index = lines.findIndex((line) => key(line.str) === name);
    if (index < 0) index = lines.findIndex((line, i) => {
      const printed = key(line.str);
      return heading(line, body) && printed.length > 3 && !at.has(i) &&
        (name.endsWith(printed) || printed.endsWith(name) || printed.startsWith(name));
    });
    if (index < 0 && mark.top !== null) {
      let distance = body * 8;
      lines.forEach((line, i) => {
        const diff = mark.top! - line.y;
        if (heading(line, body) && !at.has(i) && diff >= -body && Math.abs(diff) < distance) {
          index = i;
          distance = Math.abs(diff);
        }
      });
    }
    if (index < 0 && (mark.level === 1 || !at.size && !lines.some((l) => heading(l, body)))) index = 0;
    if (index < 0) continue;
    at.set(index, [...at.get(index) ?? [], mark].sort((a, b) => a.level - b.level));
  }
  return at;
}

type Heading = { title: string; size: number; level?: number };

export function parseLayout(pages: BookPage[], outline: Bookmark[], title: string): Section[] {
  const metrics = measure(pages);
  const { body, offset } = metrics;
  const marks = outline.map((m) => ({ ...m, title: clean(m.title) })).filter((m) => m.page && m.title);
  const sections: Section[] = [];
  const stack: Heading[] = [];
  let lines: PrintedLine[] = [];
  let creatureSize = 0;

  function flush() {
    if (!lines.length) return;
    const path = stack.length ? stack.map((h) => h.title) : [title];
    const { text, starts } = paragraphs(lines, body);
    let at = 0;
    for (const part of sectionParts(text)) {
      while (starts[at + 1]?.offset <= part.offset) at++;
      if (part.text) sections.push({ path, page: starts[at].page, text: part.text });
    }
    lines = [];
  }

  for (const page of pages) {
    const printed = page.page + offset > 0 ? page.page + offset : page.page;
    const ordered = pageLines(page, metrics);
    const bookmarks = anchors(ordered, marks.filter((m) => m.page === page.page), body);
    for (const [i, line] of ordered.entries()) {
      const here = bookmarks.get(i) ?? [];
      const isTitle = heading(line, body) && /[\p{L}\d]{2}/u.test(line.str);
      const after = isTitle ? ordered.slice(i + 1, i + 10) : [];
      const nextTitle = after.findIndex((l) => heading(l, body));
      const stats = isTitle && after.slice(0, nextTitle < 0 ? after.length : nextTitle).some((l) =>
        /^(?:класс доспеха|класс защиты|armor class)/i.test(l.str) ||
        l.cells.length === 6 && l.cells.every((cell) => /^\p{L}{2,4}$/u.test(cell)));
      const action = /^(?:(?:легендарные|бонусные|особые) )?(?:действия|реакции|actions|reactions)(?:$| логова)/i.test(line.str);
      const inside = creatureSize && (action || !stats && line.size < creatureSize && line.items.length === 1);
      const match = here.some((m) => key(m.title) === key(line.str));
      if (!inside && (here.length || isTitle)) {
        flush();
        for (const mark of here) {
          while (stack.length && (stack.at(-1)!.level ?? Infinity) >= mark.level) stack.pop();
          const printedTitle = isTitle && mark === here.at(-1) && mark.level > 1 &&
            !key(mark.title).endsWith(key(line.str));
          const name = printedTitle ? titleCase(line.str) : mark.title;
          if (!stack.some((h) => key(h.title) === key(name))) {
            stack.push({ title: name, size: Infinity, level: mark.level });
          }
        }
        if (isTitle || match) {
          creatureSize = stats ? line.size : 0;
          const name = titleCase(line.str);
          const mark = here.at(-1);
          if (mark && (mark.level > 1 || match || key(mark.title).endsWith(key(name)) || key(name).endsWith(key(mark.title)))) {
            stack[stack.length - 1].size = line.size;
          } else {
            // Глава из закладок уступает место только заголовку того же размера: так идут подряд описания существ.
            while (stack.length && stack.at(-1)!.size <= line.size * 1.03 &&
              (stack.at(-1)!.level !== 1 || stack.at(-1)!.size >= line.size * 0.97)) stack.pop();
            if (!stack.some((h) => key(h.title) === key(name))) stack.push({ title: name, size: line.size });
          }
          continue;
        }
      }
      lines.push({ ...line, printed });
    }
  }
  flush();
  return sections;
}
