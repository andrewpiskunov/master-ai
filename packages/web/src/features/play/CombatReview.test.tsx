import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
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
  const table = within(screen.getByText("Рита").closest("section")!).getByRole("table");
  expect(within(table).getByRole("rowheader", { name: "Хиты" })).toBeVisible();
  expect(within(table).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["18", "4"]);
  expect(screen.getByText(/Состояния не переносятся/)).toBeVisible();
  const save = screen.getByRole("button", { name: "Записать выбранное и завершить" });
  expect(save).toBeDisabled();
  expect(save).toHaveClass("ui-primary");
  const footer = within(save.closest("footer")!);
  expect(footer.getByText("Завершить без записи")).toHaveClass("ui-outline");
  expect(footer.getByText("Вернуться")).toHaveClass("ui-link");
  await userEvent.click(screen.getByLabelText("Чьи шкалы записать"));
  await userEvent.click(screen.getByRole("option", { name: "Страж 2" }));
  await userEvent.click(save);
  expect(await screen.findByText(/Рита — карточка изменилась/)).toBeVisible();
  expect(screen.getByText("Рита").closest("section")).toHaveTextContent("Хиты124");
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
  expect(screen.getByRole("button", { name: "Завершить" })).toHaveClass("ui-primary");
  expect(screen.queryByText("Завершить без записи")).toBeNull();
});

it("даёт закончить без записи, если снять выбор со всех карточек", async () => {
  render(<Review />);
  const finish = screen.getByRole("button", { name: "Завершить" });
  expect(finish.parentElement).toContainElement(screen.getByText("Сверить с карточками"));
  await userEvent.click(finish);
  await userEvent.click(screen.getByRole("switch", { name: "Рита" }));
  await userEvent.click(screen.getByRole("switch", { name: "Страж" }));
  expect(screen.queryByText("Записать выбранное и завершить")).toBeNull();
  const confirm = screen.getByRole("button", { name: "Завершить" });
  expect(confirm).toHaveClass("ui-primary");
  await userEvent.click(confirm);
  expect(api.updateDocument).not.toHaveBeenCalled();
  expect(end).toHaveBeenCalledWith(null);
});

it("не предлагает записать начальные нули в пустые счётчики", async () => {
  const withBoxes = { ...system, definition: GameSystemSchema.parse({ ...system.definition, tracks: [
    ...system.definition.tracks, { id: "exhaustion", name: "Истощение", kind: "boxes", direction: "up", max: 6 },
  ] }) };
  const state = addCombatant(parseCombat(null, withBoxes), "hero", { name: hero.title }, withBoxes, hero);
  render(<CombatTracker combat={state} system={withBoxes} campaignId="c" onChange={end} candidates={[hero]} onSaved={vi.fn()} />);
  expect(screen.queryByText("Сверить с карточками")).toBeNull();
  await userEvent.click(screen.getByText("Завершить"));
  expect(end).not.toHaveBeenCalled();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("button", { name: "Завершить" })).toHaveClass("ui-primary");
  await userEvent.click(screen.getByText("Вернуться"));
  expect(screen.getByText("Раунд 1")).toBeVisible();
});
