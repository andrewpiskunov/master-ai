import { describe, expect, it } from "vitest";
import { GameSystemSchema } from "./game-system.js";
import { darkness, root, sheet } from "./system-fixtures.js";

describe("GameSystemSchema", () => {
  it.each([darkness, root])("принимает вымышленное описание $meta.name", (sample) => {
    expect(GameSystemSchema.parse(sample)).toMatchObject(sample);
  });
  it("считает отсутствующий словарик пустым и не принимает пустые фразы", () => {
    expect(GameSystemSchema.parse(root).lexicon).toEqual([]);
    for (const words of [[], [" "], ["а".repeat(81)], Array(41).fill("схватил")]) {
      expect(GameSystemSchema.safeParse({ ...root, lexicon: [{ term: "Захват", words }] }).success).toBe(false);
    }
  });
  it("отклоняет слишком длинную выжимку, повтор поля и неизвестный исход", () => {
    expect(GameSystemSchema.safeParse({ ...darkness, core: "я".repeat(6001) }).success).toBe(false);
    expect(GameSystemSchema.safeParse({ ...darkness, sheets: { pc: [...sheet, ...sheet] } }).success).toBe(false);
    expect(GameSystemSchema.safeParse({ ...root, checks: [{ ...root.checks[0], outcomes: root.checks[0].outcomes.slice(1) }] }).success).toBe(false);
  });
});
