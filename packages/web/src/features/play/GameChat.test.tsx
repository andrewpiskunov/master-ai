import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { LiveHintSchema, type LiveEvent } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { ToastProvider } from "../../ui/toast.js";
import { Hints } from "../live/LivePanel.js";
import { GameChat, GameLogPanel, useGameChat } from "./GameChat.js";

vi.mock("../../api/client.js");
vi.mock("../../api/live.js");
beforeEach(() => { vi.resetAllMocks(); });
const at = new Date(0).toISOString();
const event: LiveEvent = { sessionId: "s", id: "e", at, title: "Рина вошла", important: true };

function Journal() {
  const [events, setEvents] = useState([event]);
  return <GameLogPanel events={events} onEvents={setEvents} messages={[]} onJump={vi.fn()} onToggleImportant={vi.fn()} />;
}

it("Esc отменяет правку, Enter после ошибки повторяет её без потери текста и звезды", async () => {
  vi.mocked(liveApi.renameEvent).mockRejectedValueOnce(new Error()).mockResolvedValueOnce({});
  render(<Journal />);
  const edit = () => userEvent.click(screen.getByLabelText("Изменить событие «Рина вошла»"));
  await edit();
  const input = () => screen.getByLabelText("Заголовок события");
  await userEvent.type(input(), "?!{Escape}");
  expect(liveApi.renameEvent).not.toHaveBeenCalled();
  await edit();
  fireEvent.change(input(), { target: { value: " Рита   вошла " } });
  await userEvent.type(input(), "{Enter}");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(input()).toHaveValue(" Рита   вошла ");
  await userEvent.type(input(), "{Enter}");
  expect(liveApi.renameEvent).toHaveBeenLastCalledWith("s", "e", "Рита вошла");
  expect(await screen.findByText("Рита вошла")).toBeVisible();
  expect(screen.getByTitle("Снять пометку важного")).toBeVisible();
  expect(liveApi.important).not.toHaveBeenCalled();
});

it("показывает последние сто событий из 1800 и листает журнал без повторного поиска по массиву", () => {
  let reads = 0;
  const events = Array.from({ length: 1800 }, (_, i) => ({
    ...event, get id() { reads++; return String(i); }, title: "Событие " + (i + 1),
  }));
  const { container } = render(<GameLogPanel messages={[]} events={events} onJump={vi.fn()} onToggleImportant={vi.fn()} />);
  expect(reads).toBeLessThan(18000);
  expect(container.querySelectorAll(".game-log-item")).toHaveLength(100);
  expect(container).toHaveTextContent("Событие 1800");
  fireEvent.click(screen.getByText("Раньше"));
  expect(container).not.toHaveTextContent("Событие 1800");
  expect(container).toHaveTextContent("Событие 1700");
  fireEvent.click(screen.getByText("Позже"));
  expect(container).toHaveTextContent("Событие 1800");
});

function Notes({ choice = false, onNewEvent }: { choice?: boolean; onNewEvent?: (id: string) => void }) {
  const chat = useGameChat("s", undefined, undefined, onNewEvent);
  const hint = LiveHintSchema.parse({ id: "h", createdAt: at, moment: "check", title: "Ворота",
    check: "Проверка ловкости", outcomes: [{ name: "Успех", text: "Секрет" },
      ...(choice ? [{ name: "Провал", text: "Дозор догнал" }] : [])] });
  return <>
    <Hints hints={[hint]} addNote={chat.addNote} hide={vi.fn()} />
    <GameLogPanel messages={chat.messages} onJump={vi.fn()} onToggleImportant={vi.fn()} />
  </>;
}

it("после выбора исхода Enter добавляет в общий журнал только исправленный факт", async () => {
  vi.mocked(api.getDocumentConversation).mockResolvedValue([]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: "m", role, content, createdAt: at }));
  const onNewEvent = vi.fn();
  const { container } = render(<ToastProvider><Notes choice onNewEvent={onNewEvent} /></ToastProvider>);
  expect(screen.queryByText("В журнал")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Провал/ }));
  fireEvent.change(screen.getByLabelText("Факт для журнала"), { target: { value: "Дозор задержал Ладу" } });
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(container.querySelectorAll(".game-log-item")).toHaveLength(1));
  expect(container.querySelector(".game-log")).toHaveTextContent("Дозор задержал Ладу");
  expect(container.querySelector(".game-log")).not.toHaveTextContent(/Секрет|Дозор догнал|Ворота/);
  expect(api.addDocumentMessage).toHaveBeenCalledOnce();
  expect(api.addDocumentMessage).toHaveBeenCalledWith("s", "user", "Дозор задержал Ладу", true);
  expect(onNewEvent).toHaveBeenCalledWith("m");
});

it("в журнал отправляет только заголовок одной операцией, в чат — полную подсказку", async () => {
  vi.mocked(api.getDocumentConversation).mockResolvedValue([]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: "m", role, content, createdAt: at }));
  const { container } = render(<ToastProvider><Notes /></ToastProvider>);
  await userEvent.click(screen.getByText("В журнал"));
  await waitFor(() => expect(container.querySelector(".game-log")).toHaveTextContent("Ворота"));
  expect(api.addDocumentMessage).toHaveBeenCalledWith("s", "user", "Ворота", true);
  expect(api.updateMessageMeta).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("В чат"));
  expect(api.addDocumentMessage).toHaveBeenLastCalledWith("s", "user", expect.stringContaining("Секрет"));
});

it("быстрый вопрос и @ меняют только черновик, после выбора NPC отправляется одна реплика", async () => {
  const send = vi.fn().mockResolvedValue(true);
  const lada = { id: "n", type: "npc", title: "Лада" };
  render(<ToastProvider><GameChat docId="s" chat={{ messages: [], send, busy: false, stop: vi.fn(),
    addNote: vi.fn(), toggleImportant: vi.fn() }} pcs={[]} npcs={[lada]} documents={[lada]}
    playerView={false} currentText="Лада прячет карту" appliedBlocks={[]}
    onApply={vi.fn()} onCreateEntity={vi.fn()} onEditEntity={vi.fn()} /></ToastProvider>);
  await userEvent.click(screen.getByText("Что скажет Лада?"));
  const field = screen.getByLabelText("Сообщение ИИ-мастеру");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("Что скажет Лада?");
  await userEvent.click(screen.getByLabelText("Вставить карточку"));
  await userEvent.keyboard("{Enter}");
  expect(field).toHaveValue("Что скажет Лада? Лада ");
  expect(send).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText("Говорит · Мастер"));
  await userEvent.type(screen.getByLabelText("Найти NPC"), "лада");
  await userEvent.click(screen.getByRole("button", { name: "Лада" }));
  await userEvent.click(screen.getByLabelText("Отправить"));
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith("Что скажет Лада? Лада", { kind: "npc", id: "n", name: "Лада" }, undefined);
  expect(field).toHaveValue("");
});

it("не отправляет пустую запись, даёт повторить добавление события после ошибки", async () => {
  const addNote = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<GameLogPanel messages={[]} onJump={vi.fn()} onToggleImportant={vi.fn()} addNote={addNote} />);
  await userEvent.click(screen.getByLabelText("Добавить событие"));
  const field = screen.getByLabelText("Что произошло?");
  await userEvent.type(field, "  ");
  expect(screen.getByText("Добавить")).toBeDisabled();
  await userEvent.type(field, "Нашли карту{Enter}");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(field).toHaveValue("  Нашли карту");
  await userEvent.click(screen.getByText("Добавить"));
  expect(addNote).toHaveBeenLastCalledWith("Нашли карту", "Нашли карту");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("оставляет раскрытой последнюю подсказку и позволяет открыть предыдущую с клавиатуры", async () => {
  const hint = LiveHintSchema.parse({ id: "2", createdAt: at, moment: "check", title: "Сейчас", check: "Ловкость" });
  const hide = vi.fn();
  render(<Hints hints={[hint, { ...hint, id: "1", title: "Раньше", check: "Сила" }]} hide={hide} />);
  expect(screen.getByText("Ловкость")).toBeVisible();
  expect(screen.getByText("Сила")).not.toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Скрыть" }));
  expect(hide).toHaveBeenCalledWith("2");
  const earlier = screen.getByRole("button", { name: "Раньше" });
  earlier.focus();
  await userEvent.keyboard("{Enter}");
  expect(earlier).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("Сила")).toBeVisible();
});

it("сохраняет последнюю подсказку с тем же названием и проверкой, оставляет другую проверку", async () => {
  const hint = LiveHintSchema.parse({ id: "3", createdAt: at, moment: "check", title: "Убедить хозяйку",
    check: "Харизма", outcomes: [{ name: "Успех", text: "Лада отдаёт журнал" }] });
  const hide = vi.fn();
  render(<Hints hints={[hint, { ...hint, id: "2", check: "Мудрость", outcomes: [] },
    { ...hint, id: "1", outcomes: [{ name: "Успех", text: "Прежний исход" }] }]} hide={hide} />);
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(screen.getByText("Харизма")).toBeVisible();
  expect(screen.getByText("Мудрость")).not.toBeVisible();
  expect(screen.queryByText("Прежний исход")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Скрыть" }));
  expect(hide.mock.calls.map(([id]) => id)).toEqual(["3", "1"]);
});
