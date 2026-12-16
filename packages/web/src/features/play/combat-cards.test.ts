import { describe, it, expect, vi } from "vitest";
import { GameSystemSchema, parseCombat, type Document } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { addFromChat, cardChanges, saveCombatCards } from "./combat-cards.js";

vi.mock("../../api/client.js");

const system = { id: "s", definition: GameSystemSchema.parse({
  meta: { name: "Остров" }, core: "", turnOrder: { kind: "initiative" },
  sheets: { npc: [{ title: "Бой", fields: [{ id: "power", label: "Сила", type: "number" }] }] },
  tracks: [{ id: "life", name: "Жизнь", kind: "number", max: null, direction: "down" }],
}) };
const card: Document = {
  id: "a", type: "npc", title: "Страж", campaignId: "c", createdAt: "x", updatedAt: "y", status: null,
  fields: { sheet: { s: { life: 3, life_max: 10, power: 12 } } },
};

describe("Связанные участники", () => {
  it("связывает по имени, берёт шкалы из листа, не доверяет присланным id и не пишет автоматически", () => {
    const reply = '{"combatants":[{"name":"СТРАЖ","documentId":"fake","tracks":{"life":{"value":5,"max":8}}},{"name":"Кот","documentId":"a","init":7}]}';
    const { next } = addFromChat(parseCombat(null, system), reply, [card], system);
    expect(next.combatants[1]).toMatchObject({ name: "Страж", documentId: "a", tracks: { life: { value: 3, max: 10 } } });
    expect(next.combatants[0].documentId).toBeNull();
    expect(next.turnId).toBeNull();
    expect(addFromChat(next, reply, [card], system).added).toBe(0);
    expect(api.updateDocument).not.toHaveBeenCalled();
  });

  it("при конфликте продолжает, переносит только шкалы системы и сохраняет свежие поля карточки", async () => {
    const fresh = { ...card, id: "b", title: "Лис", updatedAt: "now",
      fields: { tags: ["лес"], sheet: { s: { power: 9, life: 3 }, other: { life: 1 } } } };
    const { next } = addFromChat(parseCombat(null, system), '{"combatants":[{"name":"Страж"},{"name":"Лис"}]}', [card, fresh], system);
    next.combatants[1].tracks = { life: { value: 0, max: 7 }, hp: { value: 5, max: 5 } };
    vi.mocked(api.getDocument).mockResolvedValueOnce(card).mockResolvedValueOnce(fresh);
    vi.mocked(api.updateDocument).mockRejectedValueOnce({ status: 409 }).mockResolvedValueOnce(fresh);
    const result = await saveCombatCards("c", system, next.combatants, [card, fresh]);
    expect(result.saved).toHaveLength(1);
    expect(result.errors[0]).toContain("Страж — карточка изменилась");
    expect(api.updateDocument).toHaveBeenLastCalledWith("b", { expectedUpdatedAt: "now",
      expectedSystemId: "s", fields: { sheet: { s: { life: 0, life_max: 7, power: 9 } } } });
  });

  it("не пишет в карточку другой кампании даже при совпадении id", async () => {
    const { next } = addFromChat(parseCombat(null, system), '{"combatants":[{"name":"Страж"}]}', [card], system);
    vi.mocked(api.getDocument).mockResolvedValueOnce(card);
    vi.mocked(api.updateDocument).mockClear();
    expect((await saveCombatCards("другая", system, next.combatants, [card])).errors).toHaveLength(1);
    expect(api.updateDocument).not.toHaveBeenCalled();
  });
});

it("отличает пустой счётчик от сброса записанного значения и от потери последних хитов", () => {
  const rules = { ...system, definition: GameSystemSchema.parse({ ...system.definition, tracks: [
    ...system.definition.tracks,
    { id: "success", name: "Успехи", kind: "boxes", direction: "up", max: 3 },
    { id: "failure", name: "Провалы", kind: "boxes", direction: "up", max: 3 },
  ] }) };
  const guard = { ...card, fields: { sheet: { s: { life: 3, life_max: 10, failure: 2 } } } };
  const { next } = addFromChat(parseCombat(null, rules), '{"combatants":[{"name":"Страж"}]}', [guard], rules);
  const fighter = next.combatants[0];
  fighter.tracks.life.value = 0;
  fighter.tracks.failure.value = 0;
  expect(cardChanges(guard, fighter, rules)).toEqual([
    { key: "life", label: "Жизнь", before: 3, after: 0 },
    { key: "failure", label: "Провалы", before: 2, after: 0 },
  ]);
  fighter.tracks.success.value = 1;
  expect(cardChanges(guard, fighter, rules)).toContainEqual({ key: "success", label: "Успехи", before: undefined, after: 1 });
});
