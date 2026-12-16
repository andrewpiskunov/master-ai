import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { GameSystemSchema, LiveHintSchema, type Document } from "@master-ai/shared";
import { Hints } from "../live/LivePanel.js";

const at = new Date().toISOString();
const actor: Document = { id: "p", type: "pc", campaignId: "c", title: "Лада", createdAt: at, updatedAt: at,
  status: null, contentJson: null, fields: { sheet: { dnd5e: { str: 15, dex: 8, focus: 4, rating: 60 } } } };
const outcomes = [{ id: "success", name: "Успех" }, { id: "failure", name: "Провал" }];
const system = { id: "dnd5e", definition: GameSystemSchema.parse({
  meta: { name: "Игра" }, core: "", turnOrder: { kind: "initiative" },
  sheets: { pc: [{ title: "Лист", fields: [
    { id: "str", label: "Сила", type: "number" }, { id: "dex", label: "Ловкость", type: "number" },
    { id: "rating", label: "Навык, %", type: "number" }, { id: "focus", label: "Собранность", type: "number" },
  ] }] },
  checks: [
    { id: "ability", name: "Проверка", dice: "1d20", kind: "modifier", outcomes },
    { id: "move", name: "Ход", dice: "2d6", kind: "bands", outcomes: [...outcomes, { id: "middle", name: "Частичный успех" }],
      bands: [{ min: null, max: 6, outcome: "failure" }, { min: 7, max: 9, outcome: "middle" }, { min: 10, max: null, outcome: "success" }] },
    { id: "pool", name: "Пул", die: 10, successAt: 7, basis: "Собранность", kind: "pool", outcomes },
    { id: "skill", name: "Навык", dice: "1d100", kind: "under", basis: "Значение навыка в процентах", outcomes },
  ],
}) };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const current = () => document.querySelector(".live-outcome[aria-current=true]");
const formula = () => screen.getByLabelText("Формула броска");
function setup(checkId: string | null, check = "") {
  const hint = LiveHintSchema.parse({ checkId, check, id: "h", characterId: "p", title: "Погоня", moment: "check", createdAt: at,
    outcomes: [{ name: "Успех", text: "Дозор отстал" }, { name: "Провал", text: "Дозор догнал" },
      { name: "Частичный успех", text: "Ушли, но оставили след" }] });
  const save = vi.fn().mockResolvedValue(true);
  render(<Hints hints={[hint]} addNote={save} hide={vi.fn()} documents={[actor]} system={system} />);
  return save;
}
afterEach(() => { vi.restoreAllMocks(); });

it("подставляет модификатор личного листа, позволяет исправить формулу и не бросает до нажатия", () => {
  setup("ability", "Сила (Атлетика), СЛ 13");
  expect(screen.getByRole("heading", { name: "Сила (Атлетика)" })).toBeVisible();
  expect(screen.getByLabelText("Сложность")).toHaveValue(13);
  expect(formula()).toHaveValue("1d20+2");
  expect(current()).toBeNull();
  const random = vi.spyOn(Math, "random").mockReturnValue(0.45);
  fireEvent.click(button("Изменить формулу"));
  fireEvent.change(formula(), { target: { value: "d20+3" } });
  expect(random).not.toHaveBeenCalled();
  fireEvent.click(button(/^Бросить/));
  expect(current()).toHaveTextContent("Дозор отстал");
  fireEvent.change(formula(), { target: { value: "нет" } });
  fireEvent.click(button(/^Бросить/));
  expect(screen.getByRole("alert")).toHaveTextContent("Проверьте формулу");
  expect(current()).toBeNull();
});

it("без checkId не угадывает проверку, при двух полях не выбирает модификатор", () => {
  setup(null, "Сила или Ловкость, d20");
  expect(screen.queryByLabelText("Формула броска")).toBeNull();
  fireEvent.click(button("Проверка"));
  fireEvent.click(screen.getByRole("option", { name: "Проверка" }));
  expect(formula()).toHaveValue("1d20");
});

it("2d6 со стола подсвечивает средний диапазон, мастер выбирает другой исход и отправляет один исправленный факт", async () => {
  const save = setup("move");
  expect(formula()).toHaveValue("2d6");
  fireEvent.click(button("Бросили на столе"));
  fireEvent.change(screen.getByLabelText("Итог со стола"), { target: { value: "7" } });
  expect(current()).toHaveTextContent("7–9 · Частичный успех");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button(/Дозор отстал/));
  const input = screen.getByLabelText("Факт для журнала");
  expect(input).toHaveValue("Дозор отстал");
  fireEvent.change(input, { target: { value: " Дозор потерял след " } });
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledWith("Дозор потерял след", "Дозор потерял след");
  expect(screen.queryByLabelText("Факт для журнала")).toBeNull();
  expect(button(/Дозор догнал/)).toBeDisabled();
});

it("не теряет правку при ошибке, не отправляет пустой или длинный факт", async () => {
  const save = setup("move");
  save.mockResolvedValueOnce(false);
  fireEvent.click(button(/Дозор отстал/));
  const input = screen.getByLabelText("Факт для журнала");
  for (const value of ["   ", "я".repeat(161)]) {
    fireEvent.change(input, { target: { value } });
    expect(button("В журнал")).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "Ушли" } });
  fireEvent.click(button("В журнал"));
  await screen.findByText(/Не удалось записать/);
  expect(input).toHaveValue("Ушли");
  fireEvent.click(button("В журнал"));
  await screen.findByText("Добавлено в журнал");
});

it("в пуле считает кубы не ниже порога, допускает ноль успехов на столе", () => {
  setup("pool");
  expect(formula()).toHaveValue("4d10");
  vi.spyOn(Math, "random").mockReturnValueOnce(0.6).mockReturnValueOnce(0.95).mockReturnValue(0.5);
  fireEvent.click(button(/^Бросить/));
  expect(screen.getByRole("status")).toHaveTextContent("Успехов 2");
  expect(current()).toHaveTextContent("Дозор отстал");
  fireEvent.click(button("Бросили на столе"));
  fireEvent.change(screen.getByLabelText("Успехов на столе"), { target: { value: "0" } });
  expect(current()).toHaveTextContent("Дозор догнал");
});

it("для d100 проверяет равенство навыку и превышение", () => {
  setup("skill");
  expect(formula()).toHaveValue("1d100");
  expect(screen.getByLabelText("Не выше")).toHaveValue(60);
  fireEvent.click(button("Бросили на столе"));
  const value = screen.getByLabelText("Итог со стола");
  fireEvent.change(value, { target: { value: "60" } });
  expect(current()).toHaveTextContent("Успех");
  fireEvent.change(value, { target: { value: "61" } });
  expect(current()).toHaveTextContent("Провал");
});

it("показывает подпись пустой сложности, сокращает её после ввода и позволяет изменить порог", async () => {
  setup("ability", "Ловкость");
  const field = screen.getByRole("spinbutton", { name: "Сложность" });
  expect(field).toHaveValue(null);
  expect(screen.getByText("Сложность")).toBeVisible();
  await userEvent.type(field, "15");
  await userEvent.tab();
  expect(screen.getByText("СЛ")).toBeVisible();
  expect(field).toHaveValue(15);
  fireEvent.click(button("Бросили на столе"));
  fireEvent.change(screen.getByLabelText("Итог со стола"), { target: { value: "14" } });
  expect(current()).toHaveTextContent("Провал");
  await userEvent.clear(field);
  expect(screen.getByText("Сложность")).toBeVisible();
  expect(current()).toBeNull();
  await userEvent.type(field, "14");
  expect(current()).toHaveTextContent("Успех");
});
