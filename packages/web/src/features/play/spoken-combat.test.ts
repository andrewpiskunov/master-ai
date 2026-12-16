import { expect, it } from "vitest";
import { parseCombat } from "@master-ai/shared";
import { spokenInitiative, statedTrack } from "./spoken-combat.js";

const cards = [
  { type: "pc", title: "Мира", id: "m" },
  { type: "pc", title: "Кай", id: "k" },
];

const combat = { ...parseCombat({ combatants: [
  { documentId: "m", name: "Мира", hp: 12, maxHp: 27 },
  { documentId: "k", name: "Кай", hp: 15, maxHp: 21 },
  { name: "Гоблин 1", hp: 7 }, { name: "Гоблин 2", hp: 7 },
] }), systemId: "dnd5e" };

it.each([
  ["У Миры осталось семь хитов.", "Мира", 7],
  ["Мира, теперь 7 хп", "Мира", 7],
  ["У Кая сейчас двенадцать хитов", "Кай", 12],
  ["Мира, двадцать три хита", "Мира", 23],
  ["Гоблин 2, осталось ноль хитов", "Гоблин 2", 0],
  ["У меня всего один хит.", "Мира", 1, "m"],
] as const)("предлагает итог шкалы для однозначного участника — %s", (text, target, value, characterId?: string) => {
  expect(statedTrack(combat, { text, characterId })?.action).toEqual({ kind: "track", target, track: "hp", value });
});

it.each(["У меня осталось 7 хитов", "У ка сейчас 12 хитов", "У Мир сейчас 7 хитов", "Осталось 2 хита"])(
  "при неполном имени или неизвестном микрофоне спрашивает мастера — %s", (text) => {
    const reading = statedTrack(combat, { text });
    expect(reading?.action).toBeUndefined();
    expect(reading?.question?.choices.length).toBeGreaterThan(0);
  });

it.each(["Гоблин 7 хитов", "Мира потеряла 7 хитов", "Мира восстанавливает 7 хитов",
  "У Миры 8 временных хитов", "Если у Миры осталось 7 хитов", "У Миры 7 хитов?", "У Миры было 7 хитов",
  "Мира сейчас 10", "Мира 13 урона", "Мира и Кай 7 хитов", "У Миры осталось 42 хита", "Мира 5 из 12 хитов",
  "У Миры минус 4 хита", "Мира не теряет 7 хитов", "Мира 12 хитов", "Мира 1.5 хита", "Гоблин 1 хит",
])("пропускает вопросы, догадки, изменения вместо итогов и неправильные значения — %s", (text) => {
  expect(statedTrack(combat, { text })).toBeUndefined();
});

it("не переносит хиты в другую систему и не заменяет результат с соседнего микрофона", () => {
  const text = "Мира, семь хитов";
  expect(statedTrack({ ...combat, systemId: "copy" }, { text })).toBeUndefined();
  expect(statedTrack(combat, { text, characterId: "k" })).toBeUndefined();
  expect(statedTrack(combat, { text, relevant: false })).toBeUndefined();
  expect(statedTrack({ ...combat, combatants: [...combat.combatants, { ...combat.combatants[0], id: "another" }] }, { text })).toBeUndefined();
});

it("понимает общий вход, отдельные фрагменты с числом и личные результаты", () => {
  expect([...spokenInitiative(cards, [{ text: "Мира 18. Кай двенадцать." }]).scores]).toEqual([["m", 18], ["k", 12]]);
  expect([...spokenInitiative(cards, [{ text: "Мира." }, { text: "Восемнадцать." }]).scores]).toEqual([["m", 18]]);
  expect([...spokenInitiative(cards, [{ characterId: "k", text: "Я выбросил девятнадцать." }]).scores]).toEqual([["k", 19]]);
  expect([...spokenInitiative(cards, [{ characterId: "m", text: "У меня 17." }]).scores]).toEqual([["m", 17]]);
});

it("не приписывает неясные результаты персонажу и не смешивает источники", () => {
  expect([...spokenInitiative(cards, [{ text: "Умеры 18. 12." }, { text: "Кай 12 хитов." }]).scores]).toEqual([]);
  expect([...spokenInitiative(cards, [{ text: "Мира." }, { text: "15", characterId: "k" }]).scores]).toEqual([["k", 15]]);
  expect([...spokenInitiative(cards, [{ text: "Мира.", source: "gm" }, { text: "15", source: "table" }]).scores]).toEqual([]);
  expect([...spokenInitiative(cards, [{ text: "Мира.", endedAt: new Date(0).toISOString() },
    { text: "15", startedAt: new Date(3000).toISOString() }]).scores]).toEqual([]);
  expect([...spokenInitiative(cards, [{ text: "Мира 17?" }, { text: "13" }]).scores]).toEqual([]);
  expect([...spokenInitiative(cards, [{ text: "Мира." }, { text: "17", relevant: false }]).scores]).toEqual([]);
  expect([...spokenInitiative(cards, [{ text: "Мира исправь." }, { text: "18" }]).scores]).toEqual([]);
});
