import { count, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { GameSystem, GameSystemSummary } from "@master-ai/shared";
import { gameSystems, systemRules } from "../db/schema.js";

// Игровые системы: встроенные и добавленные мастером, вместе с разделами правил.
export class GameSystemService {
  constructor(private db: BetterSQLite3Database) {}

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
