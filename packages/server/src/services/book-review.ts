import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { BookDetails, BookReview } from "@master-ai/shared";
import { suggestedExclude } from "./system-rules.js";
import { SystemError } from "./system-error.js";

type State = NonNullable<BookDetails["review"]>;

export function readReview(db: BetterSQLite3Database, id: string): State | undefined {
  const row = db.get<Omit<State, "excluded"> & { excluded: string }>(
    sql`SELECT revision, excluded, opened, chapter FROM book_reviews WHERE book_id = ${id}`);
  return row && { ...row, excluded: JSON.parse(row.excluded) };
}

export function checkRevision(current: number, expected: number) {
  if (current !== expected) throw new SystemError(409, "Черновик уже изменён. Откройте книгу заново и проверьте разделы.");
}

export function writeReview(db: BetterSQLite3Database, id: string, input: BookReview) {
  const { title, reset, edit } = input;
  const excluded = new Set(input.excluded);
  let opened = input.opened;
  const revision = input.revision + 1;
  return db.transaction((tx) => {
    checkRevision(readReview(tx, id)?.revision ?? 0, input.revision);
    const invalid = () => new SystemError(400, "Проверьте выбранные разделы и откройте книгу заново.");
    if (edit && (edit.id !== opened || reset || edit.merge && edit.splitAt)) throw invalid();
    for (const section of [opened, input.chapter]) {
      if (section && !tx.get(sql`SELECT id FROM system_rules WHERE book_id = ${id} AND id = ${section}`)) throw invalid();
    }
    const count = tx.get<{ n: number }>(sql`SELECT count(*) AS n FROM system_rules WHERE book_id = ${id}
      AND id IN (SELECT value FROM json_each(${JSON.stringify(input.excluded)}))`)!.n;
    if (count !== input.excluded.length) throw invalid();
    tx.run(sql`INSERT INTO book_reviews (book_id, revision, excluded) VALUES (${id}, ${revision}, '[]')
      ON CONFLICT(book_id) DO UPDATE SET revision = excluded.revision`);
    tx.run(sql`UPDATE system_books SET title = ${title} WHERE id = ${id}`);
    const original = (edit || reset) && tx.get(sql`SELECT 1 FROM book_originals WHERE book_id = ${id} LIMIT 1`);
    if (reset) {
      if (original) {
        tx.run(sql`DELETE FROM system_rules WHERE book_id = ${id}`);
        tx.run(sql`INSERT INTO system_rules (id, system_id, book_id, position, path, page, text)
          SELECT o.id, b.system_id, o.book_id, o.position, o.path, o.page, o.text
          FROM book_originals o JOIN system_books b ON b.id = o.book_id WHERE o.book_id = ${id}`);
        tx.run(sql`DELETE FROM book_originals WHERE book_id = ${id}`);
      }
      opened = null;
      excluded.clear();
      for (const row of tx.all<{ id: string; path: string }>(sql`SELECT id, path FROM system_rules WHERE book_id = ${id}`)) {
        if (suggestedExclude(JSON.parse(row.path))) excluded.add(row.id);
      }
    } else if (edit) {
      if (!original) tx.run(sql`INSERT INTO book_originals (book_id, id, position, path, page, text)
        SELECT book_id, id, position, path, page, text FROM system_rules WHERE book_id = ${id}`);
      opened = changeSection(tx, id, edit, excluded);
    }
    const chapter = reset || opened ? null : input.chapter ?? null;
    tx.run(sql`UPDATE book_reviews SET excluded = ${JSON.stringify([...excluded])}, opened = ${opened}, chapter = ${chapter}
      WHERE book_id = ${id}`);
    return { revision };
  });
}

function changeSection(db: BetterSQLite3Database, book: string, edit: NonNullable<BookReview["edit"]>, excluded: Set<string>) {
  const { id, heading, level, page, text, splitAt, merge } = edit;
  const row = db.get<{ position: number; path: string }>(sql`SELECT position, path FROM system_rules WHERE id = ${id} AND book_id = ${book}`)!;
  const previous = db.get<{ id: string; path: string }>(sql`SELECT id, path FROM system_rules
    WHERE book_id = ${book} AND position < ${row.position} ORDER BY position DESC LIMIT 1`);
  const old: string[] = JSON.parse(row.path);
  let parent: string[] = level <= old.length ? old : previous ? JSON.parse(previous.path) : [];
  // В исходном оглавлении могла быть глава без собственного текста и отдельной записи.
  if (!merge && parent.length < level - 1) {
    const source = db.get<{ path: string }>(sql`SELECT path FROM book_originals WHERE book_id = ${book} AND id = ${id}`);
    if (source) parent = JSON.parse(source.path).slice(0, -1);
  }
  if (!merge && parent.length < level - 1) throw new SystemError(400, "Выберите уровень не глубже следующего за предыдущим разделом.");
  const path = merge && previous ? JSON.parse(previous.path) : [...parent.slice(0, level - 1), heading];
  const encoded = JSON.stringify(path);
  // Меняем только вложенные разделы до следующего заголовка того же или более высокого уровня.
  if (encoded !== row.path) {
    for (const child of db.all<{ id: string; path: string }>(sql`SELECT id, path FROM system_rules
      WHERE book_id = ${book} AND position > ${row.position} ORDER BY position`)) {
      const parts: string[] = JSON.parse(child.path);
      if (parts.length <= old.length || !old.every((part, i) => parts[i] === part)) break;
      db.run(sql`UPDATE system_rules SET path = ${JSON.stringify([...path, ...parts.slice(old.length)])} WHERE id = ${child.id}`);
    }
  }
  if (merge) {
    if (!previous) throw new SystemError(400, "У первого раздела нет предыдущего.");
    db.run(sql`UPDATE system_rules SET text = text || char(10, 10) || ${text} WHERE id = ${previous.id}`);
    db.run(sql`DELETE FROM system_rules WHERE id = ${id}`);
    if (!excluded.delete(id)) excluded.delete(previous.id);
    return previous.id;
  }
  let opened = id;
  let first = text;
  if (splitAt) {
    first = text.slice(0, splitAt).trimEnd();
    const second = text.slice(splitAt).trimStart();
    if (!first.trim() || !second.trim() || /[\uD800-\uDBFF]$/.test(first)) {
      throw new SystemError(400, "Поставьте курсор между двумя частями текста.");
    }
    opened = randomUUID();
    db.run(sql`UPDATE system_rules SET position = position + 1 WHERE book_id = ${book} AND position > ${row.position}`);
    db.run(sql`INSERT INTO system_rules (id, system_id, book_id, position, path, page, text)
      SELECT ${opened}, system_id, book_id, position + 1, ${encoded}, ${page}, ${second} FROM system_rules WHERE id = ${id}`);
    if (excluded.has(id)) excluded.add(opened);
  }
  db.run(sql`UPDATE system_rules SET path = ${encoded}, page = ${page}, text = ${first} WHERE id = ${id}`);
  return opened;
}
