export type BookItem = {
  str: string; x: number; y: number; size: number; font: string; width: number; angle?: number;
};
export type BookPage = { page: number; width: number; height: number; items: BookItem[] };
export type Bookmark = { level: number; title: string; page: number | null; top: number | null };
export type Line = {
  items: BookItem[];
  cells: string[];
  starts: number[];
  str: string;
  size: number;
  x: number;
  y: number;
  column: number;
  indent: number;
};

function increment<K>(map: Map<K, number>, key: K, amount = 1) {
  map.set(key, (map.get(key) ?? 0) + amount);
}

function most<K>(counts: Map<K, number>) {
  return [...counts].sort((a, b) => b[1] - a[1])[0];
}

function edge(item: BookItem, page: BookPage) {
  return Math.min(item.y, page.height - item.y) / page.height;
}

function number(item: BookItem) {
  return /^\s*[-–—]?\s*(\d{1,5})\s*[-–—]?\s*$/.exec(item.str)?.[1];
}

// У чередующихся левых и правых колонтитулов совпадает высота, но не текст.
export function measure(pages: BookPage[]) {
  const fonts = new Map<number, number>();
  const margins = new Map<number, number>();
  const repeated = new Map<string, number>();
  const shifts = new Map<number, number>();
  const band = (i: BookItem, p: BookPage) => Math.round(i.y / p.height * 300);
  const label = (i: BookItem, p: BookPage) => band(i, p) + i.str.trim();
  for (const p of pages) {
    const positions = new Set<number>();
    const labels = new Set<string>();
    const numbers = new Set<number>();
    for (const i of p.items) {
      if (!i.str.trim() || !i.size) continue;
      increment(fonts, Math.round(i.size * 10) / 10, i.str.trim().length);
      if (edge(i, p) > 0.09) continue;
      positions.add(band(i, p));
      labels.add(label(i, p));
      const n = number(i);
      if (n) numbers.add(Number(n) - p.page);
    }
    for (const pos of positions) increment(margins, pos);
    for (const key of labels) increment(repeated, key);
    for (const delta of numbers) increment(shifts, delta);
  }
  const body = most(fonts)?.[0] || 10;
  const candidates = [...shifts].sort((a, b) => b[1] - a[1]);
  const [delta, votes] = candidates[0] ?? [0, 0];
  const offset = votes >= 2 && votes >= pages.length * 0.35 && votes > (candidates[1]?.[1] ?? 0) ? delta : 0;

  function content(p: BookPage) {
    const items = p.items.filter((i) => {
      if (!i.str.trim() || (Math.abs(i.angle ?? 0) > 1 && (i.x < p.width * 0.12 || i.x > p.width * 0.88))) return false;
      if (Math.min(i.x, p.width - i.x - i.width) < p.width * 0.045 && /^\s*\p{L}\s*$/u.test(i.str) &&
        !p.items.some((j) => j !== i && j.str.trim() && Math.abs(j.y - i.y) < body * 0.16 && Math.abs(j.x - end(i)) < body)) return false;
      if (edge(i, p) > 0.09) return true;
      if (number(i) && (edge(i, p) < 0.055 || Number(number(i)) === p.page + offset)) return false;
      if (edge(i, p) < 0.05 && (margins.get(band(i, p)) ?? 0) >= Math.max(3, pages.length * 0.35)) return false;
      return edge(i, p) > 0.055 || i.str.trim().length < 3 || (repeated.get(label(i, p)) ?? 0) < 2;
    });
    const outside = p.page <= 3 || p.page === pages.length;
    if (pages.length > 4 && outside && items.length <= 10 && items.every((i) => i.size > body * 1.3)) return [];
    return items;
  }
  return { body, offset, content };
}

function end(item: BookItem) {
  return item.x + item.width;
}

function groupRows(items: BookItem[], body: number) {
  const rows: BookItem[][] = [];
  for (const item of [...items].sort((a, b) => b.y - a.y)) {
    const prev = rows.at(-1);
    if (prev && prev[0].y - item.y <= body * 0.16) prev.push(item);
    else rows.push([item]);
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);
  return rows;
}

// Ищем начало правой колонки на этой странице. У строк сплошного
// набора нет второго устойчивого левого края.
function gutter(rows: BookItem[][], width: number, body: number) {
  const starts = new Map<number, number>();
  let left = 0;
  for (const row of rows) {
    if (row[0].x < width * 0.36 && end(row[0]) < width * 0.64) left++;
    row.forEach((i, k) => {
      if (i.x < width * 0.37 || i.x > width * 0.68 || k && i.x - end(row[k - 1]) < body) return;
      increment(starts, Math.round(i.x / body), i.width > width * 0.18 ? 3 : 1);
    });
  }
  const best = most(starts);
  if (!best || best[1] < 2 || left < 2) return;
  const cells = rows.flat();
  if (!cells.some((i) => i.x >= width * 0.37 && end(i) > width * 0.61)) return;
  const centre = width / 2;
  let split = centre;
  let bestCost = Infinity;
  for (let x = Math.min(centre, best[0] * body - body * 1.5); x < best[0] * body; x += body / 4) {
    const crossing = cells.filter((i) => i.x < x + body * 0.4 && end(i) > x - body * 0.4);
    const cost = crossing.length + Math.abs(x - centre) / body;
    if (cost < bestCost) {
      split = x;
      bestCost = cost;
    }
  }
  const aligned = rows.filter((row) => row.length >= 3 && row[0].x < split && row.at(-1)!.x >= split &&
    row.every((i) => Math.abs(i.y - row[0].y) < body * 0.1) && row[0].size < body);
  if (aligned.length > rows.length * 0.45 && (aligned.filter((row) => row.length === 3).length > aligned.length * 0.4 ||
    aligned.some((row) => row.some((i) => i.x < centre && end(i) > centre)))) return;
  return split;
}

function makeLine(items: BookItem[], column: number, body: number): Line {
  const cells: string[] = [];
  const starts: number[] = [];
  let size = 0;
  items.forEach((item, k) => {
    const prev = items[k - 1];
    size = Math.max(size, item.size);
    const gap = prev ? item.x - end(prev) : 0;
    const value = item.str.trim();
    if (!prev || gap > Math.max(body * 0.95, size * 0.6) && !/^[•●▪]$/.test(cells[0])) {
      cells.push(value);
      starts.push(item.x);
    } else {
      const separated = gap > Math.min(prev.size, item.size) * 0.12 || /\s$/.test(prev.str) || /^\s/.test(item.str);
      cells[cells.length - 1] += (separated ? " " : "") + value;
    }
  });
  return { items, cells, starts, str: cells.join(" "), size, x: items[0].x, y: items[0].y, column, indent: 0 };
}

export function readingOrder(page: BookPage, source: BookItem[], body: number): Line[] {
  const items = source.map((i) => ({ ...i, str: i.str.replace(/[\x00-\x1f\u200b-\u200f\ufeff]/g, " ") }))
    .filter((i) => i.str.trim());
  // Базовая линия буквицы часто проходит у третьей строки абзаца.
  for (const cap of items.filter((i) => i.size >= body * 2.8 && /^\p{L}$/u.test(i.str.trim()))) {
    const first = items.filter((i) => i.x >= end(cap) - body && i.x <= end(cap) + body * 2 && i.size <= body * 1.15
      && i.y >= cap.y && i.y <= cap.y + cap.size).sort((a, b) => b.y - a.y)[0];
    if (first) Object.assign(cap, { y: first.y, width: first.x - cap.x, size: body });
  }
  const rows = groupRows(items, body);
  const split = gutter(rows, page.width, body);
  const result: Line[] = [];
  const right: Line[] = [];
  for (const [index, row] of rows.entries()) {
    if (split === undefined) {
      result.push(makeLine(row, 0, body));
      continue;
    }
    // У врезки в две колонки может не быть общей строки. Её выдаёт
    // просвет сразу в обеих колонках перед новым заголовком слева.
    if (right.length && index && rows[index - 1][0].y - row[0].y > body * 2.5 &&
      [row, rows[index + 1]].some((r) => r && r[0].x < split && r[0].size > body * 1.16 && row[0].y - r[0].y < body)) {
      result.push(...right);
      right.length = 0;
    }
    const cut = row.findIndex((i) => i.x >= split);
    const last = cut === -1 ? row.at(-1)! : row[cut - 1];
    const wide = last && (end(last) > split + body * 0.35 ||
      cut > 0 && row[cut].x - end(last) < body ||
      cut > 0 && row[cut].x > split + body * 2.5 && row.length >= 4 &&
      row.every((i) => Math.abs(i.y - row[0].y) < body * 0.1 && i.size < body));
    if (wide) {
      result.push(...right, makeLine(row, 0, body));
      right.length = 0;
    } else {
      if (cut !== 0) result.push(makeLine(cut < 0 ? row : row.slice(0, cut), 1, body));
      if (cut >= 0) right.push(makeLine(row.slice(cut), 2, body));
    }
  }
  result.push(...right);
  for (const column of [0, 1, 2]) {
    const lines = result.filter((l) => l.column === column);
    const starts = new Map<number, number>();
    for (const line of lines) increment(starts, Math.round(line.x / (body / 2)));
    const main = (most(starts)?.[0] ?? 0) * body / 2;
    for (const line of lines) line.indent = (line.x - main) / body;
  }
  return result;
}
