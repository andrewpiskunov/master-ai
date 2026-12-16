import { expect, it } from "vitest";
import { parseCombat, tableSystem } from "../index.js";

const current = parseCombat({ combatants: [{ name: "Астрид", hp: 0, maxHp: 14 }] }).combatants[0];
const hero = { ...current, systemId: "dnd5e", tracks: { ...current.tracks,
  death_failures: { value: 1, max: 3 }, death_successes: { value: 2, max: 3 } } };

it("запрашивает спасбросок по состоянию бойца и только во встроенной D&D", () => {
  const check = tableSystem("dnd5e").turnCheck;
  expect(check?.(hero)?.id).toBe("death");
  expect(check?.({ ...hero, conditions: "Стабилен" })).toBeUndefined();
  expect(check?.({ ...hero, systemId: "другая" })).toBeUndefined();
  expect(check?.({ ...hero, tracks: { ...hero.tracks, hp: { value: 5, max: 14 } } })).toBeUndefined();
  expect(tableSystem("universal").turnCheck).toBeUndefined();
  expect(tableSystem("dnd5e-copy").turnCheck).toBeUndefined();
});

it("показывает итог броска, учитывает обе границы шкал и не объявляет смерть за мастера", () => {
  const check = tableSystem("dnd5e").turnCheck?.(hero)!;
  const track = (id: string, value: number) => ({ kind: "track", target: hero.name, track: id, value });
  expect(check.resolve(1).actions).toEqual([track("death_failures", 3)]);
  expect(check.resolve(9).actions).toEqual([track("death_failures", 2)]);
  expect(check.resolve(10).actions).toEqual([
    track("death_successes", 0), track("death_failures", 0), { kind: "condition", target: hero.name, text: "Стабилен" },
  ]);
  expect(check.resolve(20).actions).toEqual([track("death_successes", 0), track("death_failures", 0), track("hp", 1)]);
  expect(check.resolve(21).actions).toEqual([]);
  expect(hero.tracks.death_failures.value).toBe(1);
});
