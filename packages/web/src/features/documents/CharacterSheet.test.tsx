import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { GameSystemSchema, type Document } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { systemsApi } from "../../api/systems.js";
import { windowWidth } from "../../hooks/media-query.test-utils.js";
import { ToastProvider } from "../../ui/toast.js";
import { CharacterSheet } from "./CharacterSheet.js";
import { DocumentPage } from "./DocumentPage.js";
import { PrintReader } from "./PrintReader.js";

vi.mock("../../api/client.js");
vi.mock("../../api/systems.js");

const campaign = { id: "c", name: "Остров", system: "Остров", systemId: "s", description: null, realism: "balanced" as const, llmProvider: "cli" as const, llmSettings: {}, createdAt: "x" };
const definition = GameSystemSchema.parse({
  meta: { name: "Остров" }, core: "", turnOrder: { kind: "free" },
  sheets: { pc: [{ title: "Бой", fields: [
    { type: "number", id: "life", label: "Жизнь" },
    { type: "number", id: "life_max", label: "Максимум" },
    { type: "number", id: "str", label: "Сила" },
    { type: "longtext", id: "story", label: "История" },
    { type: "checkbox", id: "hidden", label: "Скрыт" },
    { type: "select", id: "team", label: "Команда", options: ["Лес", "Город"] },
  ] }] },
  tracks: [{ id: "life", name: "Жизнь", kind: "number", max: null, direction: "down" },
    { id: "fear", name: "Страх", kind: "boxes", max: 4, direction: "up" }],
});
const doc: Document = { id: "d", type: "pc", campaignId: "c", title: "Барон", status: null, contentJson: null,
  createdAt: "x", updatedAt: "y", fields: { tags: ["лес"], sheet: { other: { str: 11 } } } };

function page() {
  const ctx = { campaign, documents: [], reload: vi.fn() };
  return render(<ToastProvider><MemoryRouter initialEntries={["/campaigns/c/documents/d"]}>
    <Routes>
      <Route element={<Outlet context={ctx} />}>
        <Route path="/campaigns/:campaignId/documents/:documentId" element={<DocumentPage />} />
      </Route>
      <Route path="/campaigns/:campaignId/documents/:documentId/print" element={<PrintReader />} />
    </Routes>
  </MemoryRouter></ToastProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(systemsApi.definition).mockResolvedValue(definition);
  vi.mocked(api.getCampaign).mockResolvedValue(campaign);
  vi.mocked(api.getDocumentConversation).mockResolvedValue([]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  let current = doc;
  vi.mocked(api.getDocument).mockImplementation(async () => current);
  vi.mocked(api.updateDocument).mockImplementation(async (_, patch) => current = { ...current, ...patch });
});

describe("Лист в карточке", () => {
  it("показывает лист рядом с помощником и сохраняет оба поля при смене ширины", async () => {
    const resize = windowWidth(1800);
    page();
    expect(await screen.findByRole("tabpanel", { name: "Лист" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Помощник" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Помощник" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Все поля листа" }));
    const story = screen.getByLabelText("История");
    const input = screen.getByRole("textbox", { name: "Сообщение помощнику" });
    fireEvent.change(input, { target: { value: "Продолжи" } });
    resize(1799);
    expect(input).not.toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Помощник" }));
    resize(2440);
    expect(screen.getByLabelText("История")).toBe(story);
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Лист");
    expect(input).toBeVisible();
    resize(1024);
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Помощник");
    expect(screen.getByRole("textbox", { name: "Сообщение помощнику" })).toBe(input);
    expect(input).toHaveValue("Продолжи");
    expect(api.getDocumentConversation).toHaveBeenCalledTimes(1);
  });

  it("дожидается ответа помощника, даже если его колонку свернули во время генерации", async () => {
    const resize = windowWidth(1920);
    let finish!: (status: Awaited<ReturnType<typeof api.assistantStatus>>) => void;
    vi.mocked(api.assistantStatus)
      .mockResolvedValueOnce({ running: true, partial: "Продолжаю", error: null })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    vi.mocked(api.getDocumentConversation).mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "reply", role: "assistant", content: "В бухте туман.", createdAt: "x" },
    ]);
    page();
    expect(await screen.findByText("Продолжаю")).toBeVisible();
    resize(1440);
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Лист");
    finish({ running: false, partial: "", error: null });
    expect(await screen.findByText("В бухте туман.")).not.toBeVisible();
    resize(1920);
    expect(screen.getByText("В бухте туман.")).toBeVisible();
    expect(api.getDocumentConversation).toHaveBeenCalledTimes(2);
  });

  it("без листа открывает материалы с их подсказкой и запоминает выбранный инструмент", async () => {
    const resize = windowWidth(1440);
    vi.mocked(api.getDocument).mockResolvedValue({ ...doc, type: "npc" });
    page();
    fireEvent.click(await screen.findByRole("tab", { name: "Помощник" }));
    resize(1920);
    expect(screen.getByRole("tabpanel", { name: "Материалы" })).toBeVisible();
    expect(screen.getByText(/Вставьте в текст сцену/)).toBeVisible();
    expect(screen.queryByText(/Помощник дописывает/)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Связи" }));
    resize(1440);
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Связи");
    expect(screen.queryByRole("textbox", { name: "Сообщение помощнику" })).toBeNull();
  });

  it("открывает лист первым и сохраняет оба черновика при переключении с клавиатуры", async () => {
    page();
    const sheet = await screen.findByRole("tab", { name: "Лист", selected: true });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent))
      .toEqual(["Лист", "Помощник", "Материалы", "Связи", "Изображения"]);
    expect(screen.queryByRole("textbox", { name: "Сообщение помощнику" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Все поля листа" }));
    const hp = screen.getByRole("spinbutton", { name: "Жизнь" });
    expect(hp).toHaveAttribute("placeholder", "—");
    fireEvent.change(screen.getByLabelText("История"), { target: { value: "Легенда" } });
    fireEvent.keyDown(sheet, { key: "ArrowRight" });
    const assistant = screen.getByRole("tab", { name: "Помощник", selected: true });
    expect(assistant).toHaveFocus();
    fireEvent.change(screen.getByRole("textbox", { name: "Сообщение помощнику" }), { target: { value: "Черновик" } });
    fireEvent.keyDown(assistant, { key: "Home" });
    expect(screen.getByRole("textbox", { name: "История" })).toHaveValue("Легенда");
    expect(api.updateDocument).not.toHaveBeenCalled();
    fireEvent.click(assistant);
    expect(screen.getByRole("textbox", { name: "Сообщение помощнику" })).toHaveValue("Черновик");
    expect(api.getDocumentConversation).toHaveBeenCalledTimes(1);
  });

  it("показывает четыре вкладки без листа, если у системы нет шаблона для NPC", async () => {
    vi.mocked(api.getDocument).mockResolvedValue({ ...doc, type: "npc" });
    page();
    await screen.findByRole("tab", { name: "Помощник", selected: true });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent))
      .toEqual(["Помощник", "Материалы", "Связи", "Изображения"]);
    expect(screen.getByRole("tabpanel", { name: "Помощник" })).toBeVisible();
  });

  it("добавляет черновик листа к промпту помощника без изменения самого сообщения", async () => {
    vi.mocked(api.startAssistant).mockResolvedValue({ started: true });
    page();
    expect(await screen.findByText("Остров", { selector: "small" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Все поля листа" }));
    fireEvent.change(await screen.findByLabelText("Сила"), { target: { value: "16" } });
    await userEvent.click(screen.getByRole("tab", { name: "Помощник" }));
    await userEvent.type(screen.getByPlaceholderText(/Спросите про документ/), "Кто?");
    await userEvent.click(screen.getByRole("button", { name: /Отправить/ }));
    expect(api.startAssistant).toHaveBeenCalledWith("d", "Кто?", expect.stringContaining("Лист персонажа: Сила: 16"));
  });

  it("сворачивает пустой лист, сохраняет с задержкой и не теряет другую систему, тег и отметку мастера", async () => {
    const view = page();
    expect(await screen.findByText("Остров", { selector: "small" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Все поля листа" }));
    const strength = await screen.findByLabelText("Сила");
    fireEvent.change(strength, { target: { value: "16" } });
    expect(screen.getByText("Сохранение…")).toBeVisible();
    expect(api.updateDocument).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Видимость" }));
    await userEvent.click(screen.getByRole("option", { name: "Только мастер" }));
    await userEvent.click(screen.getByRole("button", { name: "Страх · клетка 2" }));
    await userEvent.click(screen.getByLabelText("Команда"));
    await userEvent.click(screen.getByRole("option", { name: "Лес" }));
    await userEvent.click(screen.getByLabelText("Скрыт"));
    await waitFor(() => expect(screen.getByText("Сохранено")).toBeVisible(), { timeout: 2000 });
    expect(api.updateDocument).toHaveBeenCalledWith("d", expect.objectContaining({ fields: { gmOnly: true } }));
    expect(api.updateDocument).toHaveBeenLastCalledWith("d", {
      expectedUpdatedAt: "y", expectedSystemId: "s", expectedFields: { sheet: { s: {} } },
      fields: { sheet: { s: { str: 16, fear: 2, team: "Лес", hidden: true } } },
    });
    fireEvent.change(strength, { target: { value: "" } });
    view.unmount();
    expect(vi.mocked(api.updateDocument).mock.calls.at(-1)?.[1].fields?.sheet).toMatchObject({ s: { fear: 2 } });
    expect(vi.mocked(api.updateDocument).mock.calls.at(-1)?.[1].fields?.sheet).not.toHaveProperty("s.str");
  });

  it("раскрывает заполненный лист и перед печатью сохраняет последние изменения", async () => {
    vi.mocked(api.getDocument).mockResolvedValueOnce({ ...doc, fields: { sheet: { s: { life: 12, life_max: 18 } } } });
    page();
    const max = await screen.findByLabelText("Максимум · Жизнь");
    await userEvent.clear(max);
    await userEvent.type(max, "20");
    expect(screen.getByRole("spinbutton", { name: "Жизнь" })).toHaveValue(12);
    await userEvent.click(screen.getByRole("button", { name: "Свернуть лист" }));
    expect(screen.queryByLabelText("История")).toBeNull();
    expect(screen.getByRole("spinbutton", { name: "Жизнь" })).toHaveValue(12);
    expect(screen.getByLabelText("Максимум · Жизнь")).toHaveValue(20);
    await userEvent.click(screen.getByRole("tab", { name: "Помощник" }));
    await userEvent.click(screen.getByRole("button", { name: "Действия с карточкой" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Печать" }));
    expect(await screen.findByText("12 из 20")).toBeVisible();
    expect(document.querySelector(".print-doc")).toHaveTextContent("Жизнь");
    expect(document.querySelector(".print-doc")).not.toHaveTextContent("Сила");
  });

  it("показывает ошибку автосохранения и оставляет ввод на месте", async () => {
    vi.mocked(api.updateDocument).mockRejectedValue(new Error("offline"));
    page();
    expect(await screen.findByText("Остров", { selector: "small" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Все поля листа" }));
    fireEvent.change(await screen.findByLabelText("История"), { target: { value: "Дождь" } });
    fireEvent(window, new Event("pagehide"));
    expect(await screen.findByText("Не сохранено")).toBeVisible();
    expect(screen.getByLabelText("История")).toHaveValue("Дождь");
  });
});

it("оставляет характеристики D&D видимыми и округляет отрицательный модификатор вниз", () => {
  const values = { str: 9 };
  render(<CharacterSheet doc={{ type: "pc", fields: { sheet: { dnd5e: values } } }}
    system={{ id: "dnd5e", definition }} status="" onChange={vi.fn()} />);
  expect(screen.queryByLabelText("История")).toBeNull();
  expect(screen.getByLabelText("Сила")).toHaveValue(9);
  expect(screen.getByText("-1")).toBeVisible();
});
