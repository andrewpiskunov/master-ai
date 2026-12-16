import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { Proposal, Utterance } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { ToastProvider } from "../../ui/toast.js";
import { WorkshopChatProvider } from "../assistant/WorkshopChatContext.js";
import { TranscriptReview } from "./TranscriptReview.js";
import { reviewApi } from "./TranscriptReviewApi.js";

vi.mock("../../api/live.js");
vi.mock("../../api/client.js");
vi.mock("./TranscriptReviewApi.js", async (original) => {
  const values = await original<typeof import("./TranscriptReviewApi.js")>();
  return { ...values, reviewApi: { page: vi.fn(), journal: vi.fn(), preview: vi.fn(), suggest: vi.fn(), record: vi.fn() } };
});

const at = "2026-12-10T12:23:15.000Z";
const line: Utterance = { id: "l", sessionId: "s", startedAt: at, endedAt: at, source: "table", speaker: "Мира", relevant: true, text: "Отдаю медяк" };
const event = { at, id: "e", important: true, source: "live" as const, title: "Барон вернул долг" };
const prompt = JSON.stringify({ cards: [{ type: "npc", title: "Барон", text: "Долг не уплачен" },
  { type: "location", title: "Замок", text: "Закрыт" }] });
const selection = { eventIds: ["e"], utteranceIds: [] };
const proposal: Proposal = {
  id: "p", campaignId: "c", conversationId: "conv", type: "npc", title: "Барон", content: "Долг погашен",
  action: "update", fields: {}, createdAt: at, status: "pending",
  target: { documentId: "card2", updatedAt: at, review: { sessionId: "s", changes: [
    { before: "Долг не уплачен", after: "Долг погашен", events: [{ title: "Выплатили долг", id: "e" }] },
  ] } },
};
const page = { lines: [line], speakers: ["Мира"], earlier: true, later: false };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const select = () => fireEvent.click(screen.getByLabelText(/Выбрать реплику/));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getConversation).mockResolvedValue([{ id: "msg", createdAt: at, content: "Привет", role: "assistant" }]);
  vi.mocked(api.brainstormStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  vi.mocked(api.listProposals).mockResolvedValue([]);
  vi.mocked(reviewApi.journal).mockResolvedValue([event, { ...event, id: "m", title: "Спор", important: false, source: "chat" }]);
  vi.mocked(reviewApi.page).mockResolvedValue(page);
  vi.mocked(reviewApi.preview).mockResolvedValue({ system: "Задание модели", text: prompt, signature: "hash" });
  vi.mocked(reviewApi.suggest).mockResolvedValue({ proposals: [], skipped: 0 });
});

async function setup() {
  const session = { id: "s", type: "session", campaignId: "c", title: "Сессия 1", status: "played" };
  render(<MemoryRouter initialEntries={["/review/s"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <ToastProvider><WorkshopChatProvider campaignId="c" onApproved={vi.fn()}>
      <Routes>
        <Route element={<Outlet context={{ campaignId: "c", documents: [session] }} />}>
          <Route path="review/:documentId" element={<TranscriptReview />} />
        </Route>
      </Routes>
    </WorkshopChatProvider></ToastProvider>
  </MemoryRouter>);
  await screen.findByText(line.text);
}

it("запрашивает страницы и сбрасывает поиск при переходе от речевого события", async () => {
  await setup();
  expect(screen.queryByRole("separator")).toBeNull();
  expect(liveApi.state).not.toHaveBeenCalled();
  expect(liveApi.recognize).not.toHaveBeenCalled();
  click("Раньше");
  await waitFor(() => expect(reviewApi.page).toHaveBeenLastCalledWith("s", {}, { at, cursorId: "l", direction: "before" }, expect.any(AbortSignal)));
  fireEvent.change(screen.getByLabelText("Поиск по расшифровке"), { target: { value: "ёж" } });
  click("Фильтры и действия");
  click("Кто говорит");
  fireEvent.click(screen.getByRole("option", { name: "Мира" }));
  click("Отношение к игре");
  fireEvent.click(screen.getByRole("option", { name: "Вне игры" }));
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(reviewApi.page).toHaveBeenLastCalledWith("s", expect.objectContaining({
    q: "ёж", relevance: "outside", speaker: "Мира",
  }), undefined, expect.any(AbortSignal)));
  click(/^\d{2}:\d{2} Барон вернул долг/);
  expect(await screen.findByText("Реплики рядом")).toBeInTheDocument();
  await waitFor(() => expect(reviewApi.page).toHaveBeenLastCalledWith("s", { around: at }, undefined, expect.any(AbortSignal)));
});

it("копирует с подписью и временем, даёт исправить запись до сохранения", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.mocked(reviewApi.record).mockResolvedValue({ ...event, sessionId: "s", id: "new", title: "Вернули медяк" });
  await setup();
  select();
  click("Скопировать со временем");
  expect(writeText).toHaveBeenCalledWith(`[${new Date(at).toLocaleTimeString("ru-RU")}] Мира: Отдаю медяк`);
  await screen.findByText("Реплики скопированы.");
  click("Сделать запись журнала");
  expect(reviewApi.record).not.toHaveBeenCalled();
  const field = screen.getByLabelText("Запись журнала");
  expect(field).toHaveValue(line.text);
  fireEvent.change(field, { target: { value: "я".repeat(201) } });
  expect(button("Сохранить")).toBeDisabled();
  fireEvent.change(field, { target: { value: "Вернули медяк" } });
  fireEvent.click(screen.getByLabelText("Отметить звездой"));
  click("Сохранить");
  await screen.findByLabelText(/Для правок — Вернули медяк/);
  expect(reviewApi.record).toHaveBeenCalledWith("s", "l", "Вернули медяк", true);
});

it("обновляет подпись и текст, объясняет последствия удаления и сохраняет журнал", async () => {
  await setup();
  const changed = { ...line, speaker: "Иван", text: "Платим" };
  vi.mocked(liveApi.edit).mockResolvedValue(changed);
  vi.mocked(reviewApi.page).mockResolvedValue({ ...page, lines: [changed] });
  click(/Действия с репликой/);
  fireEvent.click(screen.getByRole("menuitem", { name: "Изменить реплику" }));
  fireEvent.change(screen.getByLabelText("Подпись"), { target: { value: "Иван" } });
  fireEvent.change(screen.getByLabelText("Текст реплики"), { target: { value: "Платим" } });
  click("Сохранить");
  await screen.findByLabelText(/Выбрать реплику .*Иван/);
  expect(screen.getByText("Платим")).toBeInTheDocument();
  expect(liveApi.edit).toHaveBeenCalledWith("s", "l", { speaker: "Иван", text: "Платим" });
  click("Фильтры и действия");
  click("Удалить расшифровку");
  expect(screen.getByText(/События журнала и заметки останутся/)).toBeInTheDocument();
  expect(liveApi.clear).not.toHaveBeenCalled();
  vi.mocked(reviewApi.page).mockResolvedValue({ ...page, lines: [], speakers: [] });
  fireEvent.click(screen.getByLabelText("Очистить и сводку сцены"));
  click("Удалить все реплики");
  await screen.findByText("Реплик пока нет.");
  expect(liveApi.clear).toHaveBeenCalledWith("s", true);
  expect(screen.getByLabelText(/Для правок — Барон/)).toHaveAttribute("aria-pressed", "true");
});

it("отмечает звёзды и показывает запрос до отправки, реплики включаются отдельно", async () => {
  await setup();
  expect(screen.getByLabelText(/Для правок — Спор/)).toHaveAttribute("aria-pressed", "false");
  select();
  click("Предложить правки карточек");
  expect(await screen.findByText("Расшифровка не отправляется.")).toBeVisible();
  expect(screen.getByText(/1 событие из журнала/)).toBeVisible();
  expect(screen.getByText("Тексты карточек · 2")).toBeVisible();
  expect(screen.getByText("Барон")).toBeVisible();
  expect(screen.getByText("Замок")).toBeVisible();
  expect(screen.queryByText(prompt)).toBeNull();
  expect(screen.queryByText("Задание модели")).toBeNull();
  click("Показать запрос целиком");
  expect(screen.getByText(prompt)).toBeVisible();
  expect(screen.getByText("Задание модели")).toBeVisible();
  expect(reviewApi.preview).toHaveBeenCalledWith("s", selection, expect.any(AbortSignal));
  expect(reviewApi.suggest).not.toHaveBeenCalled();
  click("Отправить запрос");
  await screen.findByText("Менять в карточках нечего");
  expect(reviewApi.suggest).toHaveBeenCalledWith("s", selection, "hash", expect.any(AbortSignal));
  fireEvent.click(screen.getByLabelText(/Добавить выбранные реплики/));
  click("Предложить правки карточек");
  await screen.findByText("Включены только выбранные реплики (1).");
  click("Показать запрос целиком");
  expect(screen.getByText(prompt)).toBeVisible();
  expect(reviewApi.preview).toHaveBeenLastCalledWith("s", { ...selection, utteranceIds: ["l"] }, expect.any(AbortSignal));
});

it("показывает основание и разницу, при конфликте оставляет предложение для отклонения", async () => {
  vi.mocked(reviewApi.suggest).mockResolvedValue({ proposals: [proposal], skipped: 1 });
  vi.mocked(api.approveProposal).mockRejectedValue({ status: 409, message: "Карточка изменилась" });
  vi.mocked(api.rejectProposal).mockResolvedValue({ ...proposal, status: "rejected" });
  await setup();
  click("Предложить правки карточек");
  await screen.findByText("Расшифровка не отправляется.");
  click("Отправить запрос");
  await screen.findByText("Выплатили долг");
  expect(screen.getByRole("link", { name: /Барон/ })).toHaveAttribute("href", "/campaigns/c/documents/card2");
  expect(screen.getByText("Долг не уплачен")).toBeInTheDocument();
  expect(screen.getByText("Долг погашен")).toBeInTheDocument();
  expect(screen.getByText("Было")).toBeVisible();
  expect(screen.getByText("Станет")).toBeVisible();
  const toggle = screen.getByRole("switch", { name: /Применить · Барон/ });
  fireEvent.click(toggle);
  expect(button("Применить правки")).toBeDisabled();
  fireEvent.click(toggle);
  click("Применить правки");
  await screen.findByText("Карточка изменилась");
  click(/Действия с правкой/);
  fireEvent.click(screen.getByRole("menuitem", { name: "Отклонить" }));
  await waitFor(() => expect(screen.queryByText("Правки карточек")).toBeNull());
  expect(api.rejectProposal).toHaveBeenCalledWith("p");
});

it("останавливает запрос и игнорирует запоздалый результат", async () => {
  let resolve!: (value: { proposals: Proposal[]; skipped: number }) => void;
  vi.mocked(reviewApi.suggest).mockImplementation(() => new Promise((done) => { resolve = done; }));
  await setup();
  click("Предложить правки карточек");
  await screen.findByText("Расшифровка не отправляется.");
  click("Отправить запрос");
  click("Отменить запрос");
  expect(vi.mocked(reviewApi.suggest).mock.calls[0][3].aborted).toBe(true);
  await act(async () => resolve({ proposals: [proposal], skipped: 0 }));
  expect(screen.queryByText("Правки карточек")).toBeNull();
});

it("фильтрует отмеченные события, возвращает исходный выбор и выделяет ближайшую реплику", async () => {
  await setup();
  const only = screen.getByRole("switch", { name: "Только важное" });
  fireEvent.click(only);
  expect(screen.queryByText("Спор")).toBeNull();
  fireEvent.click(screen.getByLabelText(/Для правок — Барон/));
  expect(button("Предложить правки карточек")).toBeDisabled();
  click("Показать все");
  expect(screen.getByText("Спор")).toBeVisible();
  click("Вернуть исходные отметки");
  expect(button("Предложить правки карточек")).toBeEnabled();
  vi.mocked(reviewApi.page).mockResolvedValue({ ...page, lines: [
    { ...line, id: "earlier", startedAt: "2026-12-10T12:15:00.000Z", text: "Далеко" },
    { ...line, text: "Рядом" },
  ] });
  click(/^\d{2}:\d{2} Барон/);
  expect((await screen.findByText("Рядом")).closest(".ui-row")).toHaveClass("current");
  expect(screen.getByText("Далеко").closest(".ui-row")).not.toHaveClass("current");
});

it("при применении не трогает выключенные карточки", async () => {
  vi.mocked(reviewApi.suggest).mockResolvedValue({ proposals: [proposal, { ...proposal, id: "other", title: "Мира" }], skipped: 0 });
  vi.mocked(api.approveProposal).mockResolvedValue({ ...proposal, id: "card2", updatedAt: at, status: "active" });
  await setup();
  click("Предложить правки карточек");
  await screen.findByText("Расшифровка не отправляется.");
  click("Отправить запрос");
  fireEvent.click(await screen.findByRole("switch", { name: "Применить · Мира" }));
  click("Применить правки");
  await waitFor(() => expect(screen.queryByLabelText("Применить · Барон")).toBeNull());
  expect(api.approveProposal).toHaveBeenCalledOnce();
  expect(api.approveProposal).toHaveBeenCalledWith("p");
  expect(api.rejectProposal).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Применить · Мира")).not.toBeChecked();
});

it("разделяет дни по местному времени, фильтры убирают ненужные даты", async () => {
  const first = new Date(2026, 11, 10, 23, 58).toISOString();
  const next = new Date(2026, 11, 11, 0, 5).toISOString();
  vi.mocked(reviewApi.journal).mockResolvedValue([
    { ...event, at: first }, { ...event, id: "e2", at: next, title: "Смыло мост", important: false },
  ]);
  vi.mocked(reviewApi.page).mockResolvedValue({ ...page, lines: [
    { ...line, startedAt: first }, { ...line, id: "l2", startedAt: next, text: "Не пройти" },
    { ...line, id: "l3", startedAt: next, text: "Вернёмся" },
  ] });
  await setup();
  expect(screen.getAllByRole("separator", { name: /10 декабря/ })).toHaveLength(2);
  expect(screen.getAllByRole("separator", { name: /11 декабря/ })).toHaveLength(2);
  click(/^00:05 Смыло мост/);
  await waitFor(() => expect(screen.getByText("Не пройти").closest(".ui-row")).toHaveClass("current"));
  fireEvent.click(screen.getByRole("switch", { name: "Только важное" }));
  expect(screen.getAllByRole("separator")).toHaveLength(2);
  expect(within(screen.getByRole("region", { name: "Журнал событий" })).queryByText("Смыло мост")).toBeNull();
});

it("при неизвестном формате показывает полный запрос по желанию и не отправляет его автоматически", async () => {
  vi.mocked(reviewApi.preview).mockResolvedValue({ system: "Задание", text: "Другой формат", signature: "hash" });
  await setup();
  click("Предложить правки карточек");
  await screen.findByText(/Список карточек не удалось прочитать/);
  click("Показать запрос целиком");
  expect(screen.getByText("Другой формат")).toBeVisible();
  click("Отмена");
  expect(reviewApi.suggest).not.toHaveBeenCalled();
});
