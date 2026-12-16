import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GameSystemSchema } from "../schemas/game-system.js";
import { darkness, root } from "../schemas/system-fixtures.js";
import { addCombatant, advanceTurn, atLimit, changeCombatant, clampTrack, combatPrompt, combatSheetFields, combatRosterPrompt, currentTurn, parseCombat, parseCombatReply } from "./combat.js";
import { readSheet, sheetPrompt, withSheet } from "./sheet.js";

const dnd = { id: "dnd5e", definition: GameSystemSchema.parse(JSON.parse(readFileSync(new URL("../../../server/systems/dnd5e/system.json", import.meta.url), "utf8"))) };
const wod = { id: "darkness", definition: GameSystemSchema.parse(darkness) };
const forest = { id: "root", definition: GameSystemSchema.parse(root) };
const old = { turn: 1, round: 3, combatants: [
  { id: "a", name: "А", init: 12, hp: 0, maxHp: 10 },
  { id: "b", name: "Б", init: 9, hp: 4, maxHp: 18, conditions: "спит" },
  { id: "c", name: "В", init: 3, hp: 8, maxHp: 9 },
] };

describe("Перенос боя", () => {
  it.each([dnd, wod, forest])("открывает старый бой в $id и сохраняет хиты", (system) => {
    const state = parseCombat(old, system);
    expect(state).toMatchObject({ round: 3, turnId: "b", systemId: system.id });
    expect(state.combatants[0].tracks.hp.value).toBe(0);
    expect(state.combatants[1].tracks.hp).toEqual({ value: 4, max: 18 });
    expect(state.trackDefinitions.filter((t) => t.id === "hp").map((t) => t.name)).toEqual(["Хиты"]);
    expect(Object.keys(state.combatants[0].tracks)).toContain(system.definition.tracks[0].id);
    expect(parseCombat(JSON.parse(JSON.stringify(state)), system)).toEqual(state);
  });

  it("не смешивает шкалы и участников при смене системы в обе стороны", () => {
    const state = parseCombat(old, wod);
    state.combatants[1].tracks.health.value = 6;
    const next = addCombatant(parseCombat(state, forest), "x", { name: "Лис" }, forest);
    expect(next.trackDefinitions.find((t) => t.id === "health")).toMatchObject({ kind: "boxes", name: "Здоровье" });
    expect(next.systemId).toBe(wod.id);
    expect(next.combatants).toHaveLength(3);
    expect(parseCombat(next, wod).combatants[1].tracks).toMatchObject({ health: { value: 6 }, hp: { value: 4 } });
  });

  it("не переносит старые хиты в другой лист даже при совпадении ключей", () => {
    const card = { id: "n", type: "pc", title: "Рита", fields: { sheet: { dnd5e: { hp: 1, hp_max: 20 }, next: { hp: 4 } } } };
    const battle = addCombatant(parseCombat(null, dnd), "id", { name: card.title }, dnd, card);
    const copy = { id: "next", definition: { ...dnd.definition, tracks: dnd.definition.tracks.map((t) => ({ ...t, max: 5 })) } };
    const reloaded = parseCombat(JSON.parse(JSON.stringify(battle)), copy);
    expect(reloaded.systemId).toBe("dnd5e");
    expect(reloaded.combatants[0].tracks.hp).toEqual({ value: 1, max: 20 });
    expect(combatSheetFields(card, reloaded.combatants[0], copy)).toBeUndefined();
    expect(parseCombat(reloaded, dnd)).toEqual(battle);
    expect(parseCombat({ systemId: null, combatants: old.combatants }, dnd).systemId).toBeNull();
  });

  it("не теряет ход и исправные поля из-за битых записей, повторов id и пропусков", () => {
    const data = { round: -2, turn: 2, combatants: [null, {}, old.combatants[1], { id: "b", name: "Н", tracks: { hp: null }, conditions: [] }] };
    const state = parseCombat(data);
    expect(state).toMatchObject({ turnId: "b", round: 1 });
    expect(state.combatants.map((c) => c.id)).toEqual(["b", "b-"]);
    expect(state.combatants[1].tracks.hp.value).toBe(10);
    expect(parseCombat({ combatants: "нет" }).combatants).toEqual([]);
  });

  it("при правке инициативы и удалении другого участника ход остаётся у Б", () => {
    const state = changeCombatant(parseCombat(old), "b", { init: 1 }, "initiative");
    expect(state.combatants.at(-1)?.id).toBe("b");
    expect(state.turnId).toBe("b");
    const next = changeCombatant(state, "c", null, "initiative");
    expect(next.turnId).toBe("b");
    expect(advanceTurn(next, "initiative")).toMatchObject({ turnId: "a", round: 4 });
  });

  it("пока бой собирают, первым ходит участник с большей инициативой", () => {
    let state = parseCombat(null);
    for (const [id, init] of [["гоблин", 5], ["герой", 20], ["волк", 11]] as const) state = addCombatant(state, id, { name: id, init });
    expect(currentTurn(state)?.id).toBe("герой");
    state = advanceTurn(state, "initiative");
    expect(state).toMatchObject({ round: 1, turnId: "волк" });
    // Бой идёт: опоздавший участник не забирает ход.
    expect(currentTurn(addCombatant(state, "орк", { name: "орк", init: 25 }))?.id).toBe("волк");
    expect(currentTurn(parseCombat({ round: 1, turn: 0, combatants: old.combatants }))?.id).toBe("a");
  });

  it("передаёт ход целой стороне и снимает отметки при свободном порядке", () => {
    let state = parseCombat(old);
    state = changeCombatant(state, "a", { side: "Герои" }, "sides");
    state = changeCombatant(state, "c", { side: "Герои", acted: true }, "sides");
    expect(state.combatants.map((c) => c.id)).toEqual(["a", "c", "b"]);
    const next = advanceTurn(state, "sides");
    expect(next).toMatchObject({ round: 4, turnId: "a" });
    expect(advanceTurn(next, "sides").turnId).toBe("b");
    const free = advanceTurn(state, "free");
    expect(free.round).toBe(4);
    expect(free.combatants.some((c) => c.acted)).toBe(false);
  });

  it("ограничивает шкалы в обе стороны и поддерживает личный максимум", () => {
    expect(clampTrack(-2, 5)).toBe(0);
    expect(clampTrack(8, 5)).toBe(5);
    expect(clampTrack(30, null)).toBe(30);
    expect(atLimit(dnd.definition.tracks[0], { value: 0, max: 7 })).toBe(true);
    expect(atLimit(wod.definition.tracks[0], { value: 11, max: 11 })).toBe(true);
  });

  it("не даёт оценке ИИ уменьшить значение из листа или подменить фиксированный максимум", () => {
    const card = { id: "n", type: "npc", title: "Барон", fields: { sheet: { dnd5e: { hp: 18 } } } };
    const input = { name: card.title, hp: 5, tracks: { exhaustion: { max: 100, value: 9 } } };
    const [c] = addCombatant(parseCombat(null, dnd), "id", input, dnd, card).combatants;
    expect(c.tracks.hp).toEqual({ value: 18, max: null });
    expect(c.tracks.exhaustion).toEqual({ value: 6, max: 6 });
  });

  it("ограничивает только предложения ИИ, не обрезая сохранённый бой", () => {
    const combatants = Array.from({ length: 120 }, (_, i) => ({ name: "Лис " + i }));
    expect(parseCombatReply(JSON.stringify({ combatants }))).toHaveLength(50);
    expect(parseCombat({ combatants }).combatants).toHaveLength(120);
    const reply = JSON.stringify({ combatants: [
      { name: "я".repeat(121) }, { name: "Лис", side: "а".repeat(81) }, { name: "Рита", side: "Свои" },
    ] });
    expect(parseCombatReply(reply)).toMatchObject([{ name: "Рита", side: "Свои" }]);
    expect(parseCombatReply(" ".repeat(64000) + reply)).toEqual([]);
  });

  it("собирает участников из ответа, пропускает мусор и принимает старый hp", () => {
    expect(combatRosterPrompt(forest)).toContain("fatigue");
    expect(combatRosterPrompt(forest)).not.toContain("init");
    expect(parseCombatReply("{broken")).toEqual([]);
    const [item] = parseCombatReply('ответ {"combatants":[null,{"name":"Лис","tracks":{"fear":12},"hp":6}]}');
    expect(addCombatant(parseCombat(null, forest), "x", item, forest).combatants[0].tracks.fear.value).toBe(7);
    expect(addCombatant(parseCombat(null), "x", item).combatants[0].tracks.hp).toEqual({ value: 6, max: 6 });
    expect(combatPrompt(null)).toBe("");
    expect(combatPrompt(old)).toContain("раунд 3, ход — Б");
    expect(combatPrompt(old)).toContain("Хиты 4/18, спит");
  });
});

describe("Листы", () => {
  it("сохраняет другие системы и поля, форматирует только текущую систему", () => {
    const fields = withSheet(withSheet({ tags: ["а"] }, dnd.id, { str: 16, hp: 12, hp_max: 20 }), wod.id, { focus: 0 });
    expect(readSheet(fields, dnd.id)).toEqual({ str: 16, hp: 12, hp_max: 20 });
    const doc = { type: "pc", fields };
    expect(sheetPrompt(doc, wod)).toBe("\n\nЛист персонажа: Собранность: 0");
    expect(sheetPrompt(doc, dnd)).toBe("\n\nЛист персонажа: Сила: 16; Хиты: 12 из 20");
    expect(sheetPrompt(doc, forest)).toBe("");
    expect(withSheet(fields, dnd.id, {})).toEqual({ tags: ["а"], sheet: { darkness: { focus: 0 } } });
  });

  it("сначала выводит числа и ограничивает длину заметок", () => {
    const fields = withSheet({}, dnd.id, { attacks: "я".repeat(3000), exhaustion: 2 });
    const prompt = sheetPrompt({ type: "npc", fields }, dnd);
    expect(prompt).toContain("Истощение: 2 из 6");
    expect(prompt.length).toBe(2000);
  });
});
