/// <reference types="vite/client" />
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { combatRules, GameSystemSchema, type GameSystem, type SystemBook } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { api } from "../../api/client.js";
import { DefinitionEditor } from "./DefinitionEditor.js";

vi.mock("../../api/systems.js");
vi.mock("../../api/client.js");

const [{ darkness, root }] = Object.values(import.meta.glob<{ darkness: object; root: object }>(
  "../../../../shared/src/schemas/system-fixtures.ts", { eager: true },
));
const initial = GameSystemSchema.parse({ meta: { name: "Остров" }, core: "", ...combatRules() });
const book: SystemBook = { id: "b", title: "Том", fileName: "file.md", status: "ready", format: "md",
  pageCount: null, systemId: "s", ruleCount: 1, createdAt: "" };

function open(definition: GameSystem, books: SystemBook[] = []) {
  const system = { id: "s", builtin: false, definition, toc: [], books };
  const editor = <DefinitionEditor system={system} onClose={vi.fn()} />;
  const router = createMemoryRouter([{ path: "/", element: editor }, { path: "/away", element: <p>Ушли</p> }]);
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listCampaigns).mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

it.each([darkness, root].map((sample) => GameSystemSchema.parse(sample)))("сохраняет $meta.name без потери данных", async (definition) => {
  open(definition);
  await userEvent.click(screen.getByText(/^Проверки ·/));
  expect(await screen.findByLabelText("Название проверки")).toHaveValue(definition.checks[0].name);
  await userEvent.click(screen.getByText(/^Лист персонажа игрока/));
  expect(await screen.findByLabelText("Подпись поля")).toHaveValue("Собранность");
  await userEvent.click(screen.getByText("Сохранить"));
  expect(systemsApi.update).toHaveBeenCalledWith("s", definition);
});

it("создаёт ключи по названиям, сохраняет старый при переименовании, переставляет и удаляет с предупреждением", async () => {
  open(initial);
  expect(screen.queryByText("Составить описание по книгам")).toBeNull();
  await userEvent.click(screen.getByText("Шкалы · 1"));
  fireEvent.change(await screen.findByLabelText("Название шкалы"), { target: { value: "Силы" } });
  for (const [i, name] of ["Стойкость", "Стойкость", "Время"].entries()) {
    await userEvent.click(screen.getByText("Добавить шкалу"));
    fireEvent.change(screen.getAllByLabelText("Название шкалы")[i + 1], { target: { value: name } });
  }
  await userEvent.click(screen.getByLabelText("Ниже — Силы"));
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await userEvent.click(screen.getByLabelText("Удалить — Время"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("карточках"));
  await userEvent.click(screen.getByLabelText("Удалить — Время"));
  await userEvent.click(screen.getByText("Сохранить"));
  expect(vi.mocked(systemsApi.update).mock.calls[0][1].tracks.map((t) => t.id)).toEqual(["stoykost", "hp", "stoykost_2"]);
});

it("добавляет поля листа и сохраняет ключ при смене подписи", async () => {
  open(GameSystemSchema.parse(darkness));
  await userEvent.click(screen.getByText(/^Лист персонажа игрока/));
  fireEvent.change(await screen.findByLabelText("Подпись поля"), { target: { value: "Воля" } });
  await userEvent.click(screen.getByText("Добавить поле"));
  fireEvent.change(screen.getAllByLabelText("Подпись поля")[1], { target: { value: "Свой путь" } });
  await userEvent.click(screen.getByLabelText("Выше — Свой путь"));
  await userEvent.click(screen.getByText("Сохранить"));
  const { sheets } = vi.mocked(systemsApi.update).mock.calls[0][1];
  expect(sheets.pc[0].fields).toMatchObject([{ id: "svoy_put" }, { id: "focus", label: "Воля" }]);
  expect(sheets.npc[0].fields[0].label).toBe("Собранность");
});

it("связывает новые диапазоны с исходами и объясняет ошибку кубов", async () => {
  open(initial);
  await userEvent.click(screen.getByText("Проверки · 0"));
  await userEvent.click(await screen.findByText("Добавить проверку"));
  fireEvent.change(screen.getByLabelText("Название проверки"), { target: { value: "Сила" } });
  await userEvent.click(screen.getByLabelText("Вид проверки"));
  await userEvent.click(screen.getByRole("option", { name: "По диапазонам" }));
  const dice = screen.getByLabelText(/Кубы/);
  fireEvent.change(dice, { target: { value: "что" } });
  await userEvent.click(screen.getByText("Сохранить"));
  expect(screen.getByRole("alert")).toHaveTextContent("Проверки → 1 → Кубы");
  fireEvent.change(dice, { target: { value: "2d6" } });
  await userEvent.click(screen.getByText("Сохранить"));
  expect(vi.mocked(systemsApi.update).mock.calls[0][1].checks).toMatchObject([
    { kind: "bands", id: "sila", bands: [{ outcome: "proval" }, { outcome: "uspekh" }] },
  ]);
});

it("показывает источники, заменяет выбранные части и спрашивает перед уходом", async () => {
  const original = GameSystemSchema.parse({ ...initial, core: "Своё", examples: [{ situation: "Шум", answer: "Да" }] });
  const definition = GameSystemSchema.parse({ ...root, core: "Новое" });
  vi.mocked(systemsApi.draft).mockResolvedValue({ definition, sources: [{ bookTitle: "Том", path: ["Путь"], page: 7 }],
    warnings: ["Проверьте шкалы"] });
  const router = open(original, [book]);
  await userEvent.click(screen.getByText("Составить описание по книгам"));
  expect(await screen.findByText("Том · Путь, стр. 7")).toBeInTheDocument();
  expect(screen.getByText("Проверьте шкалы")).toBeInTheDocument();
  expect(screen.getByLabelText("Выжимка")).not.toBeChecked();
  expect(screen.getByLabelText("Проверки")).toBeChecked();
  await userEvent.click(screen.getByLabelText("Выжимка"));
  await userEvent.click(screen.getByText("Подставить выбранное"));
  expect(screen.getByLabelText(/Выжимка для ИИ/)).toHaveValue("Новое");
  expect(screen.getByText("Примеры ответов · 1")).toBeInTheDocument();
  expect(screen.getByText("Проверки · 1")).toBeInTheDocument();
  expect(systemsApi.update).not.toHaveBeenCalled();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await act(async () => { await router.navigate("/away"); });
  expect(router.state.location.pathname).toBe("/");
  await act(async () => { await router.navigate("/away"); });
  expect(await screen.findByText("Ушли")).toBeInTheDocument();
});

it("отменяет генерацию и подставляет новый результат в пустое описание без сохранения", async () => {
  vi.mocked(systemsApi.draft).mockImplementationOnce((_id, _campaign, signal, selected) => {
    selected();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("отмена"))));
  }).mockResolvedValueOnce({ definition: { ...initial, core: "Новое" }, warnings: [], sources: [] });
  open(initial, [book]);
  await userEvent.click(screen.getByText("Составить описание по книгам"));
  expect(screen.getByText(/Шаг 2/)).toBeInTheDocument();
  await userEvent.click(screen.getByText("Отменить запрос"));
  expect(vi.mocked(systemsApi.draft).mock.calls[0][2].aborted).toBe(true);
  await userEvent.click(await screen.findByText("Составить описание по книгам"));
  await waitFor(() => expect(screen.getByLabelText(/Выжимка для ИИ/)).toHaveValue("Новое"));
  expect(systemsApi.update).not.toHaveBeenCalled();
});

it("меняет редакцию, лицензию и авторство своей системы", async () => {
  open(initial);
  fireEvent.change(screen.getByLabelText("Редакция"), { target: { value: "Летняя" } });
  fireEvent.change(screen.getByLabelText("Лицензия"), { target: { value: "CC BY 4.0" } });
  fireEvent.change(screen.getByLabelText("Авторство"), { target: { value: "Группа «Остров»" } });
  await userEvent.click(screen.getByText("Сохранить"));
  expect(systemsApi.update).toHaveBeenCalledWith("s", {
    ...initial, meta: { ...initial.meta, edition: "Летняя", license: "CC BY 4.0", attribution: "Группа «Остров»" },
  });
});
