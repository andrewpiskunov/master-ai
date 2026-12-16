import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { addCombatant, GameSystemSchema, parseCombat, type Document } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { CombatTracker } from "./CombatTracker.js";

vi.mock("../../api/client.js");
beforeEach(() => { vi.resetAllMocks(); });

const fields = [{ title: "Бой", fields: [{ id: "hp", type: "number", label: "Хиты" }] }];
const system = { id: "s", definition: GameSystemSchema.parse({
  meta: { name: "Остров" }, core: "", turnOrder: { kind: "initiative" }, sheets: { pc: fields, npc: fields },
  tracks: [{ id: "hp", name: "Хиты", kind: "number", direction: "down", max: null }],
}) };
const hero: Document = { id: "pc", campaignId: "c", title: "Рита", type: "pc", status: null, createdAt: "x",
  updatedAt: "v1", fields: { sheet: { s: { hp: 18, hp_max: 18 } } } };
const guard = { ...hero, id: "npc", type: "npc", title: "Страж" };
function battle() {
  let state = parseCombat(null, system);
  for (const [i, card] of [hero, guard, guard].entries()) {
    state = addCombatant(state, String(i), { name: card.title }, system, card);
    state.combatants[i].tracks.hp.value = 4 + i;
  }
  return state;
}
const end = vi.fn();
function Review({ other = false }: { other?: boolean }) {
  const [cards, setCards] = useState([hero, guard]);
  return <CombatTracker combat={battle()} system={other ? { ...system, id: "other" } : system} campaignId="c"
    onChange={end} candidates={cards} onSaved={(saved) => setCards(cards.map((card) => saved.find((d) => d.id === card.id) ?? card))} />;
}

it("показывает изменения, требует выбора копии и повторяет только неудачные записи с новой версией", async () => {
  const fresh = { ...hero, updatedAt: "v2", fields: { sheet: { s: { hp: 12, hp_max: 18 } } } };
  vi.mocked(api.getDocument).mockResolvedValue(fresh);
  vi.mocked(api.updateDocument).mockRejectedValueOnce({ status: 409 })
    .mockImplementation(async (id, patch) => ({ ...(id === guard.id ? guard : hero), ...patch }));
  render(<Review />);
  await userEvent.click(screen.getByText("Завершить"));
  expect(screen.getByText("Рита · хиты 18 → 4")).toBeVisible();
  expect(screen.getByText(/Состояния не переносятся/)).toBeVisible();
  const save = screen.getByRole("button", { name: "Записать выбранное и завершить" });
  expect(save).toBeDisabled();
  await userEvent.selectOptions(screen.getByLabelText("Чьи шкалы записать"), "Страж 2");
  await userEvent.click(save);
  expect(await screen.findByText(/Рита — карточка изменилась/)).toBeVisible();
  expect(screen.getByText("Рита · хиты 12 → 4")).toBeVisible();
  expect(end).not.toHaveBeenCalled();
  expect(api.updateDocument).toHaveBeenLastCalledWith("npc", {
    expectedSystemId: "s", expectedUpdatedAt: "v1", fields: { sheet: { s: { hp: 6, hp_max: 18 } } },
  });
  await userEvent.click(save);
  await waitFor(() => expect(end).toHaveBeenCalledWith(null));
  expect(api.updateDocument).toHaveBeenCalledTimes(3);
  expect(api.updateDocument).toHaveBeenLastCalledWith("pc", expect.objectContaining({ expectedUpdatedAt: "v2" }));
});

it("даёт вернуться в бой или завершить его без записи", async () => {
  render(<Review />);
  await userEvent.click(screen.getByText("Завершить"));
  await userEvent.click(screen.getByText("Вернуться"));
  expect(end).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("Завершить"));
  await userEvent.click(screen.getByText("Завершить без записи"));
  expect(end).toHaveBeenCalledWith(null);
  expect(api.updateDocument).not.toHaveBeenCalled();
});

it("объясняет запрет записи при смене системы", async () => {
  render(<Review other />);
  expect(screen.getByRole("alert")).toHaveTextContent("другой системе");
  expect(screen.queryByText("Записать в карточки")).toBeNull();
  await userEvent.click(screen.getByText("Завершить"));
  expect(screen.queryByText("Записать выбранное и завершить")).toBeNull();
  expect(screen.getByText("Завершить без записи")).toBeVisible();
});
