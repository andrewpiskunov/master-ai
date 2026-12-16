import { expect, it } from "vitest";
import { GameSystemSchema } from "../schemas/game-system.js";
import { sheetTransfer } from "./sheet.js";

const definition = GameSystemSchema.parse({
  meta: { name: "Остров" }, core: "", turnOrder: { kind: "free" },
  sheets: { pc: [{ title: "Герой", fields: [
    { type: "number", id: "hp", label: "Хиты" },
    { type: "number", id: "str", label: "Сила" },
    { type: "select", id: "team", label: "Сторона", options: ["Запад", "Восток"] },
    { type: "checkbox", id: "hidden", label: "Скрыт" },
  ] }] },
  tracks: [{ id: "hp", name: "Хиты", kind: "number", max: null, direction: "down" }],
});
const source = { id: "s", definition };
const s = { hp: 0, hp_max: 18, str: 16, team: "Запад", hidden: false, other: 2 };
const doc = { type: "pc", fields: { sheet: { s } } };

it("сохраняет ноль и ложь, не затирает заполненное назначение, не дополняет чужой максимум", () => {
  const target = { id: "t", definition };
  expect(sheetTransfer(doc, source, target).values).toEqual({ hp: 0, hp_max: 18, str: 16, team: "Запад", hidden: false });
  const result = sheetTransfer({ ...doc, fields: { sheet: { s, t: { hp_max: 3, str: 0 } } } }, source, target);
  expect(result.values).toEqual({ hp_max: 3, str: 0, team: "Запад", hidden: false });
  expect(result.skipped.join(" ")).toContain("уже заполнено");
  expect(result.skipped.join(" ")).toContain("нет соответствующего поля");
  expect(s.hp_max).toBe(18);
});

it("показывает пары и причины пропусков при другой редакции", () => {
  const copy = structuredClone(definition);
  copy.tracks[0].max = 5;
  copy.sheets.pc[0].fields[1].type = "text";
  copy.sheets.pc[0].fields[2].options = ["Восток"];
  copy.sheets.pc[0].fields[3].label = "Невидим";
  const result = sheetTransfer(doc, source, { id: "t", definition: copy });
  expect(result.values).toEqual({ hidden: false });
  expect(result.pairs).toEqual(["Скрыт → Невидим · нет"]);
  for (const reason of ["разные типы", "несовместимые пределы", "нет такого варианта"])
    expect(result.skipped.join(" ")).toContain(reason);
});
