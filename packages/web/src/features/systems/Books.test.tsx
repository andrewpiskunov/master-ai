import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { GameSystemSchema, type BookDetails } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { SystemsPage } from "./SystemsPage.js";
import { SystemView } from "./SystemView.js";

vi.mock("../../api/systems.js");
const definition = GameSystemSchema.parse({ meta: { name: "Остров" }, core: "", turnOrder: { kind: "free" } });
const system = { id: "s", definition, builtin: true, books: [], toc: [] };
const base = { bookId: "b", bookTitle: "Паруса", systemId: "s", page: 19 };
const draft: BookDetails = {
  systemId: "s", id: "b", title: "Паруса", fileName: "Паруса.md", format: "md", pageCount: null,
  createdAt: "", status: "draft", ruleCount: 3,
  toc: [
    { ...base, id: "a", path: ["Море", "Туман"] },
    { ...base, id: "b", path: ["Море", "Ветер"] },
    { ...base, id: "c", path: ["Содержание"], suggestedExclude: true },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(systemsApi.list).mockResolvedValue([{ id: "s", key: "s", builtin: true, status: "ready", name: "Остров", edition: "", ruleCount: 0, updatedAt: "" }]);
  vi.mocked(systemsApi.get).mockResolvedValue(system);
  vi.mocked(systemsApi.reviewBook).mockImplementation(async (_s, _b, data) => ({ revision: data.revision + 1 }));
});

async function select() {
  render(<MemoryRouter><SystemsPage /></MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: /Остров/ }));
  await userEvent.click(await screen.findByRole("tab", { name: "Книги" }));
  await screen.findByText("Добавить книгу");
}

it("проверяет черновик по главам, показывает таблицу, не запрашивает внешние картинки и подтверждает выбор", async () => {
  vi.mocked(systemsApi.upload).mockResolvedValue(draft);
  vi.mocked(systemsApi.saveBook).mockResolvedValue({ ...draft, status: "ready" });
  vi.mocked(systemsApi.rule).mockResolvedValue({ ...draft.toc[0],
    text: "| Свет | Видимость |\n| --- | --- |\n| **Фонарь** | 4 \\| 5 |\n\n![Карта](https://example.org/map.png)" });
  await select();
  await userEvent.click(screen.getByText("Добавить книгу"));
  await userEvent.click(screen.getByText("Вставить текст"));
  await userEvent.type(screen.getByLabelText("Название книги"), "Паруса");
  await userEvent.type(screen.getByLabelText("Текст книги"), "Облака");
  await userEvent.click(screen.getByText("Проверить книгу"));
  expect(systemsApi.upload).toHaveBeenCalledWith("s", expect.objectContaining({ name: "Паруса.md" }), expect.anything());
  expect(await screen.findByText("Выбрано разделов 2 из 3")).toBeInTheDocument();
  expect(screen.getByLabelText("Содержание")).not.toBeChecked();
  const chapter = screen.getByLabelText("Глава «Море»");
  expect(chapter).toBeChecked();
  await userEvent.click(screen.getByRole("button", { name: /Море/ }));
  await userEvent.click(screen.getByLabelText("Ветер"));
  expect(chapter).toBePartiallyChecked();
  await userEvent.click(chapter);
  expect(screen.getByLabelText("Ветер")).toBeChecked();
  await userEvent.click(chapter);
  expect(screen.getByText("Добавить в систему")).toBeDisabled();
  await userEvent.click(screen.getByLabelText("Туман"));
  await userEvent.click(screen.getByRole("button", { name: /^Туман/ }));
  expect(await screen.findByRole("cell", { name: "4 | 5" })).toBeInTheDocument();
  expect(screen.getByText("Фонарь").tagName).toBe("STRONG");
  expect(screen.queryByRole("img")).toBeNull();
  await userEvent.click(screen.getByText("Добавить в систему"));
  expect(systemsApi.saveBook).toHaveBeenCalledWith("s", "b", "Паруса", expect.arrayContaining(["b", "c"]), expect.any(Number));
});

it("открывает сохранённый черновик и требует подтверждения удаления", async () => {
  vi.mocked(systemsApi.get).mockResolvedValue({ ...system, books: [draft] });
  vi.mocked(systemsApi.book).mockResolvedValue(draft);
  await select();
  await userEvent.click(screen.getByText("Проверить"));
  await userEvent.click(await screen.findByText("Удалить черновик"));
  expect(systemsApi.deleteBook).not.toHaveBeenCalled();
  await userEvent.click(within(screen.getByRole("dialog")).getByText("Удалить"));
  expect(systemsApi.deleteBook).toHaveBeenCalledWith("s", "b");
});

it("отменяет загрузку без ошибки, при повторе объясняет отказ", async () => {
  vi.mocked(systemsApi.upload).mockImplementationOnce((_id, _file, signal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("отмена")))))
    .mockRejectedValueOnce(new Error("Выберите PDF без пароля."));
  await select();
  const choose = () => fireEvent.change(screen.getByLabelText("Файл книги"), { target: { files: [new File([""], "Дом.pdf")] } });
  await userEvent.click(screen.getByText("Добавить книгу"));
  expect(screen.getByText("Проверить книгу")).toBeDisabled();
  choose();
  expect(screen.getByLabelText("Название книги")).toHaveValue("Дом");
  expect(systemsApi.upload).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("Проверить книгу"));
  expect(screen.getByRole("status")).toHaveTextContent("Читаем книгу");
  await userEvent.click(screen.getByText("Отменить загрузку"));
  expect(vi.mocked(systemsApi.upload).mock.calls[0][2].aborted).toBe(true);
  await screen.findByText("Добавить книгу");
  expect(screen.queryByRole("alert")).toBeNull();
  await userEvent.click(screen.getByText("Добавить книгу"));
  choose();
  await userEvent.click(screen.getByText("Проверить книгу"));
  expect(await screen.findByRole("alert")).toHaveTextContent("без пароля");
});

it("создаёт оглавление только при открытии книги и главы, выводит источник в поиске", async () => {
  vi.mocked(systemsApi.get).mockResolvedValue({ ...system, toc: draft.toc.slice(0, 2) });
  vi.mocked(systemsApi.search).mockResolvedValue([{ ...draft.toc[0], snippet: "Видимость" }]);
  render(<MemoryRouter><SystemView id="s" play /></MemoryRouter>);
  await screen.findByText("Оглавление");
  expect(screen.queryByText("Море")).toBeNull();
  await userEvent.click(screen.getByText("Паруса"));
  expect(screen.queryByText("Туман")).toBeNull();
  await userEvent.click(screen.getByText("Море"));
  expect(screen.getByText("Туман")).toBeInTheDocument();
  expect(systemsApi.rule).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "видимость" } });
  await screen.findByText("Видимость");
  expect(screen.getByRole("button", { name: /Паруса/ })).toHaveTextContent(/Паруса.*Туман.*стр. 19/);
});

it("открывает созданную систему, ограничивает выжимку, показывает кампании при запрете удаления", async () => {
  const custom = { ...system, builtin: false, id: "custom" };
  vi.mocked(systemsApi.create).mockResolvedValue(custom);
  vi.mocked(systemsApi.get).mockResolvedValue(custom);
  vi.mocked(systemsApi.delete).mockRejectedValue(new Error("Смените систему в кампании «Гроза»."));
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: <SystemsPage /> }])} />);
  await userEvent.click(screen.getByText("Создать систему"));
  await userEvent.type(screen.getByLabelText("Название системы"), "Остров");
  const template = screen.getByLabelText("Заготовка");
  await userEvent.click(template);
  expect(screen.getAllByRole("option")).toHaveLength(6);
  expect(template).toHaveValue("empty");
  await userEvent.click(screen.getByRole("option", { name: "2d6 с диапазонами" }));
  await userEvent.click(screen.getByText("Создать"));
  expect(systemsApi.create).toHaveBeenCalledWith("Остров", "", "bands");
  await userEvent.click(await screen.findByRole("button", { name: "Изменить систему" }));
  const input = screen.getByLabelText(/Выжимка для ИИ/);
  expect(input).toHaveAttribute("maxlength", "6000");
  await userEvent.type(input, "Маяк");
  expect(screen.getByText("4 / 6000")).toBeInTheDocument();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await userEvent.click(screen.getByText("Отмена"));
  expect(input).toHaveValue("Маяк");
  await userEvent.click(screen.getByText("Отмена"));
  expect(confirm).toHaveBeenCalledTimes(2);
  confirm.mockRestore();
  await userEvent.click(await screen.findByLabelText("Действия с системой"));
  await userEvent.click(await screen.findByText("Удалить систему"));
  await userEvent.click(screen.getByText("Удалить"));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Гроза"));
});

async function review() {
  vi.mocked(systemsApi.get).mockResolvedValue({ ...system, books: [draft] });
  vi.mocked(systemsApi.book).mockResolvedValue(draft);
  vi.mocked(systemsApi.rule).mockResolvedValue({ ...draft.toc[0], text: "Маяк. Ночь." });
  await select();
  await userEvent.click(screen.getByText("Проверить"));
  await userEvent.click(await screen.findByRole("button", { name: /Море/ }));
  await userEvent.click(screen.getByRole("button", { name: /^Туман/ }));
}

it("сохраняет правки одного раздела с названием книги и выбором при закрытии", async () => {
  await review();
  await userEvent.click(screen.getByLabelText("Ветер"));
  await userEvent.click(await screen.findByText("Править раздел"));
  expect(screen.getByText("Объединить с предыдущим")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Название книги"), { target: { value: "Легенды" } });
  fireEvent.change(screen.getByLabelText("Заголовок раздела"), { target: { value: "Путь" } });
  fireEvent.change(screen.getByLabelText("Текст раздела"), { target: { value: "Маяк зажжён." } });
  await userEvent.click(screen.getByLabelText("Уровень"));
  await userEvent.click(screen.getByRole("option", { name: "1" }));
  fireEvent.change(screen.getByLabelText("Страница"), { target: { value: "-1" } });
  expect(screen.getByText("Проверить позже")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Страница"), { target: { value: "23" } });
  await userEvent.click(screen.getByText("Проверить позже"));
  expect(systemsApi.reviewBook).toHaveBeenLastCalledWith("s", "b", expect.objectContaining({
    title: "Легенды", opened: "a", excluded: expect.arrayContaining(["b", "c"]),
    edit: { id: "a", heading: "Путь", text: "Маяк зажжён.", page: 23, level: 1 },
  }));
  expect(systemsApi.saveBook).not.toHaveBeenCalled();
  vi.mocked(systemsApi.book).mockResolvedValue({ ...draft, title: "Легенды", review: { revision: 1, opened: "a", excluded: ["b", "c"] } });
  await userEvent.click(await screen.findByText("Проверить"));
  expect(await screen.findByText("Восстановлен ваш выбор")).toBeInTheDocument();
  expect(screen.getByLabelText("Название книги")).toHaveValue("Легенды");
  expect(screen.getByLabelText("Ветер")).not.toBeChecked();
  expect(await screen.findByText("Маяк. Ночь.")).toBeInTheDocument();
  await userEvent.click(screen.getByText("Вернуть рекомендации"));
  expect(screen.getByLabelText("Ветер")).toBeChecked();
});

it("проверяет курсор, открывает вторую часть и разрешает объединить с предыдущим", async () => {
  await review();
  await userEvent.click(await screen.findByText("Править раздел"));
  const text = screen.getByLabelText("Текст раздела") as HTMLTextAreaElement;
  text.setSelectionRange(0, 0);
  await userEvent.click(screen.getByText("Разделить у курсора"));
  expect(screen.getByRole("alert")).toHaveTextContent("Поставьте курсор");
  const second = { ...draft.toc[0], id: "d" };
  vi.mocked(systemsApi.reviewBook).mockResolvedValueOnce({ revision: 1, book: {
    ...draft, toc: [draft.toc[0], second, ...draft.toc.slice(1)], review: { revision: 1, opened: "d", excluded: ["c"] },
  } });
  vi.mocked(systemsApi.rule).mockResolvedValue({ ...second, text: "Ночь." });
  text.setSelectionRange(5, 5);
  await userEvent.click(screen.getByText("Разделить у курсора"));
  expect(systemsApi.reviewBook).toHaveBeenLastCalledWith("s", "b", expect.objectContaining({ edit: expect.objectContaining({ splitAt: 5 }) }));
  await userEvent.click(await screen.findByText("Править раздел"));
  expect(screen.getByLabelText("Текст раздела")).toHaveValue("Ночь.");
  expect(systemsApi.book).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByText("Объединить с предыдущим"));
  expect(systemsApi.reviewBook).toHaveBeenLastCalledWith("s", "b", expect.objectContaining({ edit: expect.objectContaining({ id: "d", merge: true }) }));
});

it("не закрывает черновик при ошибке записи и спрашивает перед сбросом", async () => {
  await review();
  vi.mocked(systemsApi.reviewBook).mockRejectedValueOnce(new Error("Проверьте соединение"));
  await userEvent.click(screen.getByText("Проверить позже"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Проверьте соединение");
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    await userEvent.click(screen.getByText("Вернуть исходную разметку"));
    expect(systemsApi.reviewBook).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByText("Вернуть исходную разметку"));
    expect(systemsApi.reviewBook).toHaveBeenLastCalledWith("s", "b", expect.objectContaining({ reset: true }));
  } finally { confirm.mockRestore(); }
});

it("открывает редактор по ссылке из игры", async () => {
  vi.mocked(systemsApi.get).mockResolvedValue({ ...system, builtin: false });
  render(<RouterProvider router={createMemoryRouter([{ path: "/systems", element: <SystemsPage /> }],
    { initialEntries: ["/systems?system=s&edit=1"] })} />);
  expect(await screen.findByLabelText("Название системы")).toHaveValue("Остров");
});

it("открывает сохранённую главу большой книги без загрузки текстов других разделов", async () => {
  const toc = Array.from({ length: 2100 }, (_, i) => ({ ...base, id: "p" + i, path: ["Море", "Часть " + i] }));
  const book = { ...draft, toc, ruleCount: toc.length, review: { revision: 2, excluded: [], opened: null, chapter: "p0" } };
  vi.mocked(systemsApi.get).mockResolvedValue({ ...system, books: [book] });
  vi.mocked(systemsApi.book).mockResolvedValue(book);
  vi.mocked(systemsApi.rule).mockResolvedValue({ ...toc[100], text: "Штиль." });
  await select();
  await userEvent.click(screen.getByText("Проверить"));
  expect(await screen.findByText("1–100 из 2100")).toBeInTheDocument();
  expect(screen.queryByText("Часть 100")).toBeNull();
  expect(systemsApi.rule).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("Дальше"));
  await userEvent.click(screen.getByText("Часть 100"));
  expect(await screen.findByText("Штиль.")).toBeInTheDocument();
  expect(systemsApi.rule).toHaveBeenCalledTimes(1);
});

it("отправляет несохранённый текст при закрытии страницы", async () => {
  await review();
  await userEvent.click(await screen.findByText("Править раздел"));
  fireEvent.change(screen.getByLabelText("Текст раздела"), { target: { value: "Перед закрытием" } });
  fireEvent(window, new Event("pagehide"));
  await waitFor(() => expect(systemsApi.reviewBook).toHaveBeenLastCalledWith("s", "b", expect.objectContaining({
    edit: expect.objectContaining({ text: "Перед закрытием" }),
  })));
});

it("показывает разделы проверенной книги только для чтения, переименование доступно в меню", async () => {
  const ready = { ...draft, status: "ready" as const };
  vi.mocked(systemsApi.get).mockResolvedValue({ ...system, books: [ready], toc: ready.toc });
  await select();
  await userEvent.click(screen.getByText("Оглавление"));
  const dialog = within(screen.getByRole("dialog", { name: "Оглавление" }));
  await userEvent.click(dialog.getByText("Море"));
  expect(dialog.getByText("Туман")).toBeVisible();
  expect(dialog.queryByRole("checkbox")).toBeNull();
  await userEvent.click(dialog.getByText("Готово"));
  await userEvent.click(screen.getByLabelText(/Действия с книгой/));
  await userEvent.click(screen.getByRole("menuitem", { name: "Переименовать" }));
  expect(screen.getByLabelText("Название книги")).toHaveValue("Паруса");
  expect(systemsApi.reviewBook).not.toHaveBeenCalled();
});

it("показывает источник в результатах и открывает полный текст в окне с возвратом к поиску", async () => {
  const rule = draft.toc[0];
  vi.mocked(systemsApi.get).mockResolvedValue({ ...system, toc: [rule] });
  vi.mocked(systemsApi.search).mockResolvedValue([{ ...rule, snippet: "Видимость" }]);
  vi.mocked(systemsApi.rule).mockResolvedValue({ ...rule, text: "Дальше двух метров ничего не видно." });
  render(<MemoryRouter><SystemView id="s" /></MemoryRouter>);
  await userEvent.type(await screen.findByRole("searchbox"), "туман");
  const result = await screen.findByRole("button", { name: /Видимость/ });
  expect(result).toHaveTextContent("Море · Паруса · стр. 19");
  await userEvent.click(result);
  expect(await within(screen.getByRole("dialog", { name: "Туман" })).findByText(/Дальше двух/)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(result).toHaveFocus();
  expect(screen.getByRole("searchbox")).toHaveValue("туман");
});
