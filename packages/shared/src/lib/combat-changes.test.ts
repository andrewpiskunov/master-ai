import { expect, it } from "vitest";
import * as shared from "../index.js";

const state = shared.parseCombat({ combatants: [
  { id: "p", name: "Лада", hp: 7, maxHp: 10, init: 14 },
  { name: "Страж", hp: 3, init: 8 }, { name: "Страж", hp: 8, init: 1 },
] });

it("валидирует шкалу и имя, пропускает повторы и не меняет исходный трекер", () => {
  const preview = shared.combatChanges?.(state, [
    { kind: "track", target: "Страж", track: "hp", value: 0 },
    { kind: "track", target: "Лада", track: "hp", value: 20 },
    { kind: "track", target: "Лада", track: "Здоровье", value: 3 },
    { kind: "track", target: "лада", track: "Хиты", value: 2 },
    { kind: "track", target: "Лада", track: "hp", value: 2 },
    { kind: "condition", target: "Несуществующий", text: "Оглушён" },
  ]);
  expect(preview?.changes).toHaveLength(1);
  expect(preview?.after.combatants.map((c) => c.tracks.hp.value)).toEqual([2, 3, 8]);
  expect(state.combatants.map((c) => c.tracks.hp.value)).toEqual([7, 3, 8]);
});

it("использует порядок трекера для нового хода и применяет ровно один переход", () => {
  const preview = shared.combatChanges?.(state, [
    { kind: "initiative", target: "Лада", value: 4 }, { kind: "next" }, { kind: "next" },
  ]);
  expect(preview?.after.combatants.map((c) => c.init)).toEqual([8, 4, 1]);
  expect(preview?.after.turnId).toBe("p");
  expect(preview?.after.round).toBe(1);
});

it("не показывает незавершённое служебное предложение и не принимает его за ответ", () => {
  expect(shared.tableReply('Уже открыто.\n```table\n[{"kind":"next"}]')).toEqual({ text: "Уже открыто.", actions: [] });
});
