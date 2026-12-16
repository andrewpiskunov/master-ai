import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { and, count, eq, isNull, or, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  GameSystemSchema, type SystemTemplate, type BookReview, type BookDetails, type GameSystem, type GameSystemDetails, type GameSystemSummary,
  type RuleHeading, type RuleHit, type SystemBook, type SystemRule,
} from "@master-ai/shared";
import { campaigns, gameSystems, systemBooks, systemRules } from "../db/schema.js";
import { parseRules, suggestedExclude, type Section } from "./system-rules.js";
import { checkRevision, readReview, writeReview } from "./book-review.js";
import { SystemError } from "./system-error.js";
import { ruleTokens } from "./russian-stemmer.js";

function hash(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function readSource(file: string): string {
  const data = readFileSync(file);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new Error(`Сохраните файл ${file} в кодировке UTF-8.`);
  }
}

function ruleFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".md")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function indexText(text: string): string {
  return ruleTokens(text).map(({ stem }) => stem).join(" ");
}

function synonyms(lexicon: GameSystem["lexicon"], query: Set<string>) {
  const matches = new Set<string>();
  for (const { term, words } of lexicon) {
    if (!words.some((word) => {
      const phrase = ruleTokens(word);
      return phrase.length && phrase.every(({ stem }) => query.has(stem));
    })) continue;
    for (const variant of term.split("/")) {
      const phrase = indexText(variant);
      if (phrase) matches.add(phrase);
    }
  }
  return [...matches].slice(0, 64);
}

function readDefinition(raw: string): GameSystem {
  return { lexicon: [], ...JSON.parse(raw) };
}

// Короткий заголовок или название строки может встретиться всего один раз.
// Поднимаем по одному такому совпадению, остальные места оставляем выдаче bm25.
function preferLabels(direct: SystemRule[], terms: Set<string>) {
  function matches(label: string, entry = false) {
    if (!/\p{L}/u.test(label)) return false;
    const tokens = ruleTokens(label);
    if (!tokens.length) return false;
    if (tokens.every(({ stem }) => terms.has(stem))) return true;
    if (!entry || terms.size > tokens.length) return false;
    const words = new Set(tokens.map(({ stem }) => stem));
    return [...terms].every((term) => words.has(term));
  }
  const title = direct.findIndex((r) => matches(r.path.at(-1)!));
  if (title > 0) direct.unshift(...direct.splice(title, 1));
  const entry = direct.findIndex((r, i) => {
    if (title >= 0 && !i) return false;
    for (const line of r.text.split("\n")) {
      const list = /^\s*(?:[-*+•●▪]|\d+[.)])\s+(.+)/.exec(line);
      if (list && matches(list[1].split(/[:.–—]|\s-\s/, 1)[0], true)) return true;
      if (line.includes("|") && line.split("|").some((cell) => matches(cell, true))) return true;
    }
    return false;
  });
  if (entry > 1) direct.splice(1, 0, ...direct.splice(entry, 1));
  return { direct, named: title >= 0 ? direct[0] : undefined };
}

function snippet(body: string, terms: Set<string>): string {
  const hit = ruleTokens(body).find(({ stem }) => terms.has(stem));
  const start = Math.max(0, (hit?.index ?? 0) - 70);
  return (start ? "…" : "") + body.slice(start, start + 220).replace(/\s+/g, " ") + (body.length > start + 220 ? "…" : "");
}

function toRule(row: Omit<SystemRule, "path"> & { path: string }): SystemRule {
  return { ...row, path: JSON.parse(row.path) };
}

export { SystemError };

const heading = {
  id: systemRules.id, systemId: systemRules.systemId, path: systemRules.path, page: systemRules.page,
  bookId: systemRules.bookId, bookTitle: systemBooks.title,
};
const visible = or(isNull(systemRules.bookId), eq(systemBooks.status, "ready"));

// Игровые системы: встроенные и добавленные мастером, вместе с разделами правил.
export class GameSystemService {
  constructor(private db: BetterSQLite3Database) {}

  syncBuiltin(dir: string): void {
    let keys: string[];
    try {
      keys = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== "templates").map((entry) => entry.name);
    } catch (error) {
      console.error("Не удалось открыть папку игровых систем. Проверьте путь и права доступа.", dir, error);
      return;
    }
    for (const key of keys) {
      try {
        this.syncOne(key, join(dir, key));
      } catch (error) {
        console.error(`Система «${key}» не обновлена. Проверьте файлы в ${join(dir, key)}.`, error);
      }
    }
  }

  private syncOne(key: string, dir: string): void {
    if (!/^[a-z][a-z0-9_-]{0,59}$/.test(key)) throw new Error("Используйте в ключе строчные латинские буквы, цифры, дефис или подчёркивание.");
    const raw = readSource(join(dir, "system.json"));
    const rulesDir = join(dir, "rules");
    const files = ruleFiles(rulesDir).map((name) => ({ name, content: readSource(join(rulesDir, name)) }));
    const sourceHash = hash([raw, files]);
    const existing = this.db.select().from(gameSystems).where(eq(gameSystems.id, key)).get();
    if (existing && existing.key !== key) throw new Error("Такой идентификатор уже занят другой системой.");
    if (existing?.sourceHash === sourceHash) return;
    let definition: string;
    try {
      definition = JSON.stringify(GameSystemSchema.parse(JSON.parse(raw)));
    } catch (error) {
      throw new Error(`Ошибка в system.json. ${error}`);
    }
    const sections = files.flatMap(({ name, content }) => {
      try {
        return parseRules(content).map((section, index) => ({ ...section, id: hash([key, name, index]) }));
      } catch (error) {
        throw new Error(`Ошибка в rules/${name}. ${error}`);
      }
    });
    const updatedAt = new Date().toISOString();
    const changes = { definition, sourceHash, updatedAt, status: "ready" };
    this.db.transaction((tx) => {
      tx.insert(gameSystems).values({ id: key, key, createdAt: updatedAt, ...changes })
        .onConflictDoUpdate({ target: gameSystems.id, set: changes }).run();
      tx.run(sql`DELETE FROM system_rules_fts WHERE rule_id IN
        (SELECT id FROM system_rules WHERE system_id = ${key} AND book_id IS NULL)`);
      tx.delete(systemRules).where(and(eq(systemRules.systemId, key), isNull(systemRules.bookId))).run();
      sections.forEach(({ id, path, page, text }, position) => {
        tx.insert(systemRules).values({ id, systemId: key, path: JSON.stringify(path), page, text, position }).run();
        tx.run(sql`INSERT INTO system_rules_fts (rule_id, system_id, path, body)
          VALUES (${id}, ${key}, ${indexText(path.join(" "))}, ${indexText(text)})`);
      });
    });
  }

  create(meta: { name: string; edition: string }, template: SystemTemplate = "empty"): GameSystemDetails {
    const id = randomUUID();
    const source = fileURLToPath(new URL(`../../systems/templates/${template}.json`, import.meta.url));
    const definition = GameSystemSchema.parse(JSON.parse(readSource(source)));
    Object.assign(definition.meta, meta);
    const now = new Date().toISOString();
    this.db.insert(gameSystems).values({ id, definition: JSON.stringify(definition), createdAt: now, updatedAt: now }).run();
    return this.get(id)!;
  }

  private custom(id: string): GameSystem {
    const row = this.db.select().from(gameSystems).where(eq(gameSystems.id, id)).get();
    if (!row) throw new SystemError(404, "Система не найдена. Обновите список.");
    if (row.key !== null) throw new SystemError(403, "Встроенную систему нельзя изменить или удалить.");
    return readDefinition(row.definition);
  }

  copy(sourceId: string): GameSystemDetails {
    const source = this.ready(sourceId);
    if (!source) throw new SystemError(404, "Система не найдена. Обновите список.");
    const id = randomUUID();
    source.meta.name = source.meta.name.slice(0, 112).trimEnd() + " — копия";
    const now = new Date().toISOString();
    this.db.transaction((tx) => {
      tx.insert(gameSystems).values({ id, definition: JSON.stringify(source), createdAt: now, updatedAt: now }).run();
      const books = tx.select().from(systemBooks).where(and(eq(systemBooks.systemId, sourceId), eq(systemBooks.status, "ready"))).all();
      const bookIds = new Map<string, string>();
      for (const book of books) {
        const bookId = randomUUID();
        bookIds.set(book.id, bookId);
        tx.insert(systemBooks).values({ ...book, id: bookId, systemId: id }).run();
      }
      // Копируем готовый индекс вместе с разделами, включая правила комплекта без книги.
      const rules = tx.all<{ id: string; bookId: string | null; rowid: number }>(sql`
        SELECT r.id, r.book_id AS bookId, f.rowid FROM system_rules_fts f JOIN system_rules r ON r.id = f.rule_id
        WHERE f.system_id = ${sourceId}`);
      for (const rule of rules) {
        if (rule.bookId && !bookIds.has(rule.bookId)) continue;
        const bookId = rule.bookId ? bookIds.get(rule.bookId)! : null;
        const ruleId = randomUUID();
        tx.run(sql`INSERT INTO system_rules (id, system_id, book_id, position, path, page, text)
          SELECT ${ruleId}, ${id}, ${bookId}, position, path, page, text FROM system_rules WHERE id = ${rule.id}`);
        tx.run(sql`INSERT INTO system_rules_fts (rule_id, system_id, path, body)
          SELECT ${ruleId}, ${id}, path, body FROM system_rules_fts WHERE rowid = ${rule.rowid}`);
      }
    });
    return this.get(id)!;
  }

  update(id: string, change: GameSystem | { name: string; edition: string; core: string }): GameSystemDetails {
    const system = this.custom(id);
    const definition = JSON.stringify("meta" in change ? change
      : { ...system, meta: { ...system.meta, name: change.name, edition: change.edition }, core: change.core });
    this.db.update(gameSystems).set({ definition, updatedAt: new Date().toISOString() }).where(eq(gameSystems.id, id)).run();
    return this.get(id)!;
  }

  delete(id: string): void {
    this.custom(id);
    const used = this.db.select({ name: campaigns.name }).from(campaigns).where(eq(campaigns.systemId, id)).all();
    if (used.length) throw new SystemError(409, `Сначала смените систему в кампаниях ${used.map(({ name }) => "«" + name + "»").join(", ")}.`);
    this.db.transaction((tx) => {
      tx.run(sql`DELETE FROM system_rules_fts WHERE system_id = ${id}`);
      tx.delete(systemRules).where(eq(systemRules.systemId, id)).run();
      tx.delete(systemBooks).where(eq(systemBooks.systemId, id)).run();
      tx.delete(gameSystems).where(eq(gameSystems.id, id)).run();
    });
  }

  addDraft(systemId: string, info: Pick<SystemBook, "title" | "fileName" | "format" | "pageCount">, sections: Section[]): BookDetails {
    if (!this.ready(systemId)) throw new SystemError(404, "Выберите доступную систему.");
    if (!sections.length) throw new SystemError(400, "Нет разделов с текстом. Проверьте содержимое книги.");
    const id = randomUUID();
    this.db.transaction((tx) => {
      tx.insert(systemBooks).values({ ...info, id, systemId, createdAt: new Date().toISOString() }).run();
      const insert = tx.insert(systemRules).values({
        id: sql.placeholder("id"), bookId: id, systemId, position: sql.placeholder("position"),
        path: sql.placeholder("path"), page: sql.placeholder("page"), text: sql.placeholder("text"),
      }).prepare();
      sections.forEach(({ path, page, text }, position) => {
        insert.run({ id: randomUUID(), position, path: JSON.stringify(path), page, text });
      });
    });
    return this.book(systemId, id);
  }

  private findBook(systemId: string, id: string) {
    const book = this.db.select().from(systemBooks).where(and(eq(systemBooks.id, id), eq(systemBooks.systemId, systemId))).get();
    if (!book) throw new SystemError(404, "Книга не найдена. Обновите список.");
    return book;
  }

  book(systemId: string, id: string): BookDetails {
    const book = this.findBook(systemId, id);
    const toc = this.toc(systemId, id);
    if (book.status === "draft") {
      for (const rule of toc) rule.suggestedExclude = suggestedExclude(rule.path);
      return { ...book, ruleCount: toc.length, toc, review: readReview(this.db, id) };
    }
    return { ...book, ruleCount: toc.length, toc };
  }

  reviewBook(systemId: string, id: string, input: BookReview) {
    if (this.findBook(systemId, id).status !== "draft") throw new SystemError(409, "Книга уже добавлена. Обновите список.");
    const result = writeReview(this.db, id, input);
    if (input.reset || input.edit?.merge || input.edit?.splitAt) {
      return { ...result, book: this.book(systemId, id) };
    }
    return result;
  }

  private async prepareIndex(id: string, excluded: Set<string>) {
    const rows: { id: string; path: string; body: string }[] = [];
    let position = -1;
    let start = performance.now();
    for (;;) {
      const batch = this.db.select().from(systemRules).where(and(eq(systemRules.bookId, id),
        sql`${systemRules.position} > ${position}`)).orderBy(systemRules.position).limit(64).all();
      if (!batch.length) return rows;
      for (const rule of batch) {
        position = rule.position;
        if (performance.now() - start >= 8) {
          await setImmediate();
          start = performance.now();
        }
        if (excluded.has(rule.id)) continue;
        const path: string[] = JSON.parse(rule.path);
        const parts = [];
        // Таблицы и списки могут быть значительно длиннее обычного раздела.
        for (let from = 0; from < rule.text.length;) {
          let end = Math.min(from + 16_000, rule.text.length);
          while (end < rule.text.length && !/\s/.test(rule.text[end])) end++;
          parts.push(indexText(rule.text.slice(from, end)));
          from = end;
          if (from < rule.text.length && performance.now() - start >= 8) {
            await setImmediate();
            start = performance.now();
          }
        }
        rows.push({ id: rule.id, path: indexText(path.join(" ")), body: parts.join(" ") });
      }
    }
  }

  async saveBook(systemId: string, id: string, title: string, excluded?: string[], revision?: number): Promise<BookDetails> {
    const book = this.findBook(systemId, id);
    if (book.status === "ready") {
      if (revision !== undefined) throw new SystemError(409, "Книга уже добавлена. Обновите список.");
      if (excluded?.length) throw new SystemError(400, "Готовую книгу можно только переименовать.");
      this.db.update(systemBooks).set({ title }).where(eq(systemBooks.id, id)).run();
      return this.book(systemId, id);
    }

    const review = readReview(this.db, id);
    const expected = review?.revision ?? 0;
    const omitted = excluded ?? review?.excluded ?? [];
    checkRevision(expected, revision ?? expected);
    const rows = await this.prepareIndex(id, new Set(omitted));
    this.db.transaction((tx) => {
      // Пока готовился индекс, другой запрос мог изменить или удалить черновик.
      if (this.findBook(systemId, id).status !== "draft") throw new SystemError(409, "Книга уже добавлена. Обновите список.");
      checkRevision(readReview(tx, id)?.revision ?? 0, expected);
      const removed = tx.run(sql`DELETE FROM system_rules WHERE book_id = ${id}
        AND id IN (SELECT value FROM json_each(${JSON.stringify(omitted)}))`);
      if (removed.changes !== omitted.length) throw new SystemError(400, "Проверьте список исключённых разделов.");
      if (!rows.length) throw new SystemError(400, "Оставьте хотя бы один раздел.");
      for (const row of rows) {
        tx.run(sql`INSERT INTO system_rules_fts (rule_id, system_id, path, body)
          VALUES (${row.id}, ${systemId}, ${row.path}, ${row.body})`);
      }
      tx.run(sql`DELETE FROM book_reviews WHERE book_id = ${id}`);
      tx.update(systemBooks).set({ title, status: "ready" }).where(eq(systemBooks.id, id)).run();
    });
    return this.book(systemId, id);
  }

  discardDraft(systemId: string, id: string): void {
    const row = this.db.select().from(systemBooks).where(and(eq(systemBooks.id, id), eq(systemBooks.systemId, systemId))).get();
    if (row?.status === "draft") this.deleteBook(systemId, id);
  }

  deleteBook(systemId: string, id: string): void {
    this.findBook(systemId, id);
    this.db.transaction((tx) => {
      tx.run(sql`DELETE FROM system_rules_fts WHERE rule_id IN (SELECT id FROM system_rules WHERE book_id = ${id})`);
      tx.delete(systemRules).where(eq(systemRules.bookId, id)).run();
      tx.delete(systemBooks).where(eq(systemBooks.id, id)).run();
    });
  }

  ready(id: string): GameSystem | undefined {
    const row = this.db.select().from(gameSystems).where(and(eq(gameSystems.id, id), eq(gameSystems.status, "ready"))).get();
    return row && readDefinition(row.definition);
  }

  ruleCount(id: string): number {
    return this.db.select({ total: count() }).from(systemRules).leftJoin(systemBooks, eq(systemRules.bookId, systemBooks.id))
      .where(and(eq(systemRules.systemId, id), visible)).get()!.total;
  }

  private toc(systemId: string, bookId?: string): RuleHeading[] {
    return this.db.select(heading).from(systemRules).leftJoin(systemBooks, eq(systemRules.bookId, systemBooks.id))
      .where(and(eq(systemRules.systemId, systemId), bookId ? eq(systemRules.bookId, bookId) : visible))
      .orderBy(systemBooks.createdAt, systemRules.bookId, systemRules.position).all()
      .map((rule) => ({ ...rule, path: JSON.parse(rule.path) }));
  }

  get(id: string): GameSystemDetails | undefined {
    const row = this.db.select().from(gameSystems).where(eq(gameSystems.id, id)).get();
    if (!row) return undefined;
    const books = this.db.select({ book: systemBooks, ruleCount: count(systemRules.id) }).from(systemBooks)
      .leftJoin(systemRules, eq(systemBooks.id, systemRules.bookId)).where(eq(systemBooks.systemId, id))
      .groupBy(systemBooks.id).orderBy(systemBooks.createdAt).all().map(({ book, ruleCount }) => ({ ...book, ruleCount }));
    return { id, builtin: row.key !== null, definition: readDefinition(row.definition), toc: this.toc(id), books };
  }

  rule(systemId: string, ruleId: string): SystemRule | undefined {
    const row = this.db.select({ ...heading, text: systemRules.text }).from(systemRules).leftJoin(systemBooks, eq(systemRules.bookId, systemBooks.id))
      .where(and(eq(systemRules.id, ruleId), eq(systemRules.systemId, systemId))).get();
    return row && toRule(row);
  }

  citation(systemId: string, prefix: string) {
    const rows = this.db.select({ ...heading, text: systemRules.text }).from(systemRules)
      .leftJoin(systemBooks, eq(systemRules.bookId, systemBooks.id))
      .where(and(eq(systemRules.systemId, systemId), sql`${systemRules.id} GLOB ${prefix + "*"}`, visible)).limit(2).all();
    return rows.length === 1 ? toRule(rows[0]) : undefined;
  }

  search(systemId: string, query: string, limit = 20): SystemRule[] {
    const terms = new Set(ruleTokens(query).map(({ stem }) => stem));
    if (!terms.size) return [];
    const extra = synonyms(this.ready(systemId)?.lexicon ?? [], terms);
    const candidateLimit = Math.max(limit, 32);
    const find = (phrases: string[], boost: boolean) => {
      const match = phrases.map((term) => `"${term}"`).join(" OR ");
      const priority = boost ? sql`(SELECT max(CASE
        WHEN substr(' ' || system_rules_fts.path, -length(value) - 1) = ' ' || value THEN 2
        WHEN instr(' ' || system_rules_fts.path || ' ', ' ' || value || ' ') THEN 1 ELSE 0 END)
        FROM json_each(${JSON.stringify(phrases)})) DESC,` : sql.raw("");
      const rows = this.db.all(sql`SELECT r.id, r.system_id AS systemId, r.path, r.page, r.text, r.book_id AS bookId, b.title AS bookTitle
        FROM system_rules_fts JOIN system_rules r ON r.id = system_rules_fts.rule_id
        LEFT JOIN system_books b ON r.book_id = b.id
        WHERE system_rules_fts MATCH ${match} AND r.system_id = ${systemId} AND (r.book_id IS NULL OR b.status = 'ready')
        ORDER BY ${priority} bm25(system_rules_fts, 0, 0, 8, 1), r.position LIMIT ${candidateLimit}`) as Parameters<typeof toRule>[0][];
      return rows.map(toRule);
    };
    const { direct, named } = preferLabels(find([...terms].slice(0, 64), false), terms);
    if (!extra.length) return direct.slice(0, limit);
    const expanded = find(extra, true);
    // Сначала явно названный заголовок, затем термины в заголовках (сам раздел выше подразделов), дальше чередуем две выдачи bm25.
    const ordered = new Map<string, SystemRule>();
    if (named) ordered.set(named.id, named);
    for (const rule of expanded) {
      const path = " " + indexText(rule.path.join(" ")) + " ";
      if (extra.some((term) => path.includes(" " + term + " "))) ordered.set(rule.id, rule);
    }
    for (let i = 0; i < Math.max(direct.length, expanded.length) && ordered.size < limit; i++) {
      if (direct[i]) ordered.set(direct[i].id, direct[i]);
      if (expanded[i]) ordered.set(expanded[i].id, expanded[i]);
    }
    return [...ordered.values()].slice(0, limit);
  }

  hits(systemId: string, query: string): RuleHit[] {
    const terms = new Set(ruleTokens(query).map(({ stem }) => stem));
    return this.search(systemId, query).map(({ text, ...heading }) => ({ ...heading, snippet: snippet(text, terms) }));
  }

  list(): GameSystemSummary[] {
    return this.db.select({ system: gameSystems, ruleCount: sql<number>`count(${systemRules.id}) filter (where ${visible})` }).from(gameSystems)
      .leftJoin(systemRules, eq(systemRules.systemId, gameSystems.id)).leftJoin(systemBooks, eq(systemBooks.id, systemRules.bookId))
      .groupBy(gameSystems.id).all()
      .map(({ system, ruleCount }) => {
        const { meta } = JSON.parse(system.definition) as GameSystem;
        return {
          id: system.id, key: system.key, name: meta.name, edition: meta.edition, builtin: system.key !== null,
          status: system.status as GameSystemSummary["status"], ruleCount, updatedAt: system.updatedAt,
        };
      })
      .sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name, "ru"));
  }
}
