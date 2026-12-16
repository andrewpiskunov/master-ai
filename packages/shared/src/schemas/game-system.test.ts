import { describe, expect, it } from "vitest";
import { GameSystemSchema } from "./game-system.js";

const sheet = [{ title: "Способности", fields: [{ id: "focus", label: "Собранность", type: "number" }] }];
const darkness = {
  meta: { name: "Мир тьмы" }, core: "", turnOrder: { kind: "initiative" },
  sheets: { pc: sheet, npc: sheet },
  checks: [{ id: "focus", name: "Собраться", kind: "pool", die: 10, successAt: 4, basis: "Собранность",
    outcomes: [{ id: "yes", name: "Есть успехи" }, { id: "no", name: "Нет успехов" }] }],
  tracks: [{ id: "health", name: "Здоровье", kind: "boxes", direction: "up", max: 11 }],
};
const root = {
  meta: { name: "Root" }, core: "", turnOrder: { kind: "free" }, sheets: { pc: sheet },
  checks: [{ id: "river", name: "Переправа", kind: "bands", dice: "2d6",
    outcomes: [{ id: "loss", name: "Провал" }, { id: "cost", name: "Частичный успех" }, { id: "win", name: "Успех" }],
    bands: [{ min: null, max: 3, outcome: "loss" }, { min: 4, max: 8, outcome: "cost" }, { min: 9, max: null, outcome: "win" }] }],
  tracks: ["fatigue", "fear"].map((id, i) => ({ id, name: i ? "Страх" : "Усталость", kind: "boxes", direction: "up", max: 7 })),
};

describe("GameSystemSchema", () => {
  it.each([darkness, root])("принимает вымышленное описание $meta.name", (sample) => {
    expect(GameSystemSchema.parse(sample)).toMatchObject(sample);
  });
  it("отклоняет слишком длинную выжимку, повтор поля и неизвестный исход", () => {
    expect(GameSystemSchema.safeParse({ ...darkness, core: "я".repeat(6001) }).success).toBe(false);
    expect(GameSystemSchema.safeParse({ ...darkness, sheets: { pc: [...sheet, ...sheet] } }).success).toBe(false);
    expect(GameSystemSchema.safeParse({ ...root, checks: [{ ...root.checks[0], outcomes: root.checks[0].outcomes.slice(1) }] }).success).toBe(false);
  });
});
