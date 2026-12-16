import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { and, count, eq, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { GameSystemSchema, type GameSystem, type GameSystemDetails, type GameSystemSummary, type RuleHit, type SystemRule } from "@master-ai/shared";
import { gameSystems, systemRules } from "../db/schema.js";
import { parseRules } from "./system-rules.js";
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

function snippet(body: string, terms: Set<string>): string {
  const hit = ruleTokens(body).find(({ stem }) => terms.has(stem));
  const start = Math.max(0, (hit?.index ?? 0) - 70);
  return (start ? "…" : "") + body.slice(start, start + 220).replace(/\s+/g, " ") + (body.length > start + 220 ? "…" : "");
}

function toRule({ id, systemId, path, page, text }: Omit<SystemRule, "path"> & { path: string }): SystemRule {
  return { id, systemId, path: JSON.parse(path), page, text };
}

// Игровые системы: встроенные и добавленные мастером, вместе с разделами правил.
export class GameSystemService {
  constructor(private db: BetterSQLite3Database) {}

  syncBuiltin(dir: string): void {
    let keys: string[];
    try {
      keys = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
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
      tx.delete(systemRules).where(eq(systemRules.systemId, key)).run();
      tx.run(sql`DELETE FROM system_rules_fts WHERE system_id = ${key}`);
      sections.forEach(({ id, path, page, text }, position) => {
        tx.insert(systemRules).values({ id, systemId: key, path: JSON.stringify(path), page, text, position }).run();
        tx.run(sql`INSERT INTO system_rules_fts (rule_id, system_id, path, body)
          VALUES (${id}, ${key}, ${indexText(path.join(" "))}, ${indexText(text)})`);
      });
    });
  }

  ready(id: string): GameSystem | undefined {
    const row = this.db.select().from(gameSystems).where(and(eq(gameSystems.id, id), eq(gameSystems.status, "ready"))).get();
    return row && JSON.parse(row.definition);
  }

  ruleCount(id: string): number {
    return this.db.select({ total: count() }).from(systemRules).where(eq(systemRules.systemId, id)).get()!.total;
  }

  get(id: string): GameSystemDetails | undefined {
    const row = this.db.select().from(gameSystems).where(eq(gameSystems.id, id)).get();
    if (!row) return undefined;
    const toc = this.db.select({ id: systemRules.id, path: systemRules.path, page: systemRules.page })
      .from(systemRules).where(eq(systemRules.systemId, id)).orderBy(systemRules.position).all()
      .map((rule) => ({ ...rule, systemId: id, path: JSON.parse(rule.path) }));
    return { id, definition: JSON.parse(row.definition), toc };
  }

  rule(systemId: string, ruleId: string): SystemRule | undefined {
    const row = this.db.select().from(systemRules)
      .where(and(eq(systemRules.id, ruleId), eq(systemRules.systemId, systemId))).get();
    return row && toRule(row);
  }

  search(systemId: string, query: string, limit = 20): SystemRule[] {
    const terms = new Set(ruleTokens(query).map(({ stem }) => stem));
    if (!terms.size) return [];
    const match = [...terms].slice(0, 64).map((term) => `"${term}"`).join(" OR ");
    const rows = this.db.all(sql`SELECT r.id, r.system_id AS systemId, r.path, r.page, r.text
      FROM system_rules_fts JOIN system_rules r ON r.id = system_rules_fts.rule_id
      WHERE system_rules_fts MATCH ${match} AND r.system_id = ${systemId}
      ORDER BY bm25(system_rules_fts, 0, 0, 8, 1), r.position LIMIT ${limit}`) as Parameters<typeof toRule>[0][];
    return rows.map(toRule);
  }

  hits(systemId: string, query: string): RuleHit[] {
    const terms = new Set(ruleTokens(query).map(({ stem }) => stem));
    return this.search(systemId, query).map(({ text, ...heading }) => ({ ...heading, snippet: snippet(text, terms) }));
  }

  list(): GameSystemSummary[] {
    return this.db.select({ system: gameSystems, ruleCount: count(systemRules.id) }).from(gameSystems)
      .leftJoin(systemRules, eq(systemRules.systemId, gameSystems.id)).groupBy(gameSystems.id).all()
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
