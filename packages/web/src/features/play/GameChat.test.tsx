import { useEffect, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { LiveHintSchema, type LiveEvent } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { ToastProvider } from "../../ui/toast.js";
import { CheckCard } from "../live/LivePanel.js";
import { GameChat, GameLogPanel, useGameChat } from "./GameChat.js";

vi.mock("../../api/client.js");
vi.mock("../../api/live.js");
beforeEach(() => { vi.resetAllMocks(); });
const at = new Date(0).toISOString();
const event: LiveEvent = { sessionId: "s", id: "e", at, title: "Рина вошла", important: true };

it("показывает действия с изображениями только мастеру и сохраняет подтверждённый результат под ответом", async () => {
  const updated = vi.fn();
  const target = { id: crypto.randomUUID(), title: "Лада", type: "npc" };
  const message = { id: "answer", role: "assistant" as const, content: "Есть идея.", createdAt: at };
  const imageReview = { version: at, sceneKey: "scene", requests: [{ documentId: target.id, prompt: "Портрет на берегу", setAsAvatar: true }] };
  vi.mocked(api.getDocumentConversation).mockResolvedValue([{ ...message, meta: { imageReview } }]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  function Session({ hidden }: { hidden: boolean }) {
    const chat = useGameChat("s", undefined, updated);
    return <GameChat docId="s" campaignId="c" chat={chat} pcs={[]} npcs={[target]} documents={[target]} docUpdatedAt={at}
      playerView={hidden} currentText="" appliedBlocks={[]} onApply={vi.fn()} onCreateEntity={vi.fn()} onEditEntity={vi.fn()} />;
  }
  const page = (hidden: boolean) => <MemoryRouter><ToastProvider><Session hidden={hidden} /></ToastProvider></MemoryRouter>;
  const view = render(page(true));
  await screen.findByText("Есть идея.");
  expect(screen.queryByText("Портрет на берегу")).toBeNull();
  view.rerender(page(false));
  const form = await screen.findByLabelText("Действия с изображениями");
  expect(form).toHaveTextContent("Лада");
  expect(form).toHaveTextContent("Портрет на берегу");
  expect(form).toHaveTextContent("сделать главным");
  expect(api.reviewGameImages).not.toHaveBeenCalled();
  vi.mocked(api.reviewGameImages).mockResolvedValue({ ...message, meta: { imageAttachments: [{
    documentId: target.id, documentTitle: "Лада", image: { id: "img", name: "Портрет", mimeType: "image/png" }, isAvatar: true,
  }] } });
  await userEvent.click(within(form).getByRole("button", { name: "Подтвердить действия" }));
  expect(api.reviewGameImages).toHaveBeenCalledWith("s", "answer", true);
  expect(updated).toHaveBeenCalledOnce();
  expect(screen.queryByLabelText("Действия с изображениями")).toBeNull();
  expect(await screen.findByText("Главное изображение")).toBeVisible();
});

function Journal({ onCorrection }: { onCorrection?: (title: string, table: object) => void }) {
  const [events, setEvents] = useState([event]);
  return <GameLogPanel events={events} onEvents={(next, correction) => {
    setEvents(next);
    if (correction) onCorrection?.(correction.text, correction.table);
  }} messages={[]} onJump={vi.fn()} onToggleImportant={vi.fn()} />;
}

it("передаёт мастеру исправленную обстановку вместе с новой записью журнала", async () => {
  const onCorrection = vi.fn();
  vi.mocked(liveApi.renameEvent).mockResolvedValueOnce({ table: { signal: "victory" } });
  render(<Journal onCorrection={onCorrection} />);
  await userEvent.click(screen.getByLabelText("Изменить событие «Рина вошла»"));
  const title = "Противники сдались";
  fireEvent.change(screen.getByLabelText("Заголовок события"), { target: { value: title } });
  await userEvent.keyboard("{Enter}");
  expect(onCorrection).toHaveBeenCalledWith(title, { signal: "victory" });
});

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
    <CheckCard hint={hint} addNote={chat.addNote} done={vi.fn()} />
    <GameLogPanel messages={chat.messages} onJump={vi.fn()} onToggleImportant={vi.fn()} />
  </>;
}

it("даёт сохранить событие и вызвать реакцию, пока ответ ИИ ещё идёт", async () => {
  vi.mocked(api.getDocumentConversation).mockResolvedValue([]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: true, error: null, partial: "Продолжаю" });
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: "m", role, content, createdAt: at }));
  const react = vi.fn().mockReturnValue(true);
  function Pending() {
    const chat = useGameChat("s", undefined, undefined, undefined, react);
    return <>
      <button onClick={() => void chat.addNote("Начался бой", "Начался бой")}>Записать</button>
      <span>{chat.messages.map((row) => row.content).join(" → ")}</span>
    </>;
  }
  render(<ToastProvider><Pending /></ToastProvider>);
  expect(await screen.findByText("Продолжаю")).toBeVisible();
  await userEvent.click(screen.getByText("Записать"));
  expect(react).toHaveBeenCalledWith("Начался бой", "m", undefined, true);
  expect(screen.getByText("Начался бой → Продолжаю")).toBeVisible();
});

it.each(["заметка", "переход", "участник", "отмена"])("при готовом ответе сразу получает действия и учитывает более поздний журнал — %s", async (mode) => {
  const ask = { id: "question", role: "user" as const, content: "Кто в комнате?", createdAt: at };
  const reply = { id: "answer", role: "assistant" as const, content: "Предлагаю состав", createdAt: at, meta: {
    plan: { version: at, actions: [{ kind: "encounter" as const, names: ["Гоблин"] }] },
  } };
  const table = mode === "переход" ? { signal: "tavern" } : mode === "участник" ? { documents: ["new"] } : {};
  const note = { ...ask, id: "note", content: "Факт", meta: { table, log: { title: "Факт", important: false } } };
  const start = [{ ...reply, id: "old" }, ask];
  vi.mocked(api.getDocumentConversation).mockResolvedValueOnce(start)
    .mockResolvedValue([...start, ...(mode === "отмена" ? [] : [reply]), note]);
  vi.mocked(api.assistantStatus).mockResolvedValueOnce({ running: true, partial: "", error: null })
    .mockResolvedValueOnce({ running: true, partial: "Предлагаю", error: null })
    .mockResolvedValue({ running: false, partial: reply.content, error: null });
  const onReply = vi.fn();
  function Pending() {
    const chat = useGameChat("s", onReply);
    return <span>{chat.messages.at(-1)?.content}</span>;
  }
  vi.useFakeTimers();
  try {
    render(<ToastProvider><Pending /></ToastProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.getByText("Факт")).toBeVisible();
    if (mode === "заметка") expect(onReply).toHaveBeenCalledWith(reply.content, reply.meta);
    else expect(onReply).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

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

it("следует за появившейся панелью действий и оставляет прокрутку в покое при чтении истории", () => {
  let resize = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(update: () => void) { resize = update; }
    observe() {}
    disconnect() {}
  });
  try {
    const { container, unmount } = render(<ToastProvider><GameChat docId="s" chat={{ messages: [], send: vi.fn(),
      busy: false, stop: vi.fn(), addNote: vi.fn(), toggleImportant: vi.fn(), reviewImages: vi.fn() }} pcs={[]} npcs={[]} documents={[]}
      playerView={false} currentText="" appliedBlocks={[]} onApply={vi.fn()} onCreateEntity={vi.fn()} onEditEntity={vi.fn()} /></ToastProvider>);
    const feed = container.querySelector(".game-feed")!;
    let height = 900;
    Object.defineProperties(feed, { clientHeight: { value: 500 }, scrollHeight: { get: () => height } });
    resize();
    expect(feed.scrollTop).toBeGreaterThanOrEqual(400);
    // Карточка выросла раньше, чем браузер сообщил о прокрутке вниз.
    height += 600;
    fireEvent.scroll(feed);
    resize();
    expect(feed.scrollTop).toBe(1500);
    feed.scrollTop = 90;
    fireEvent.scroll(feed);
    height += 250;
    resize();
    expect(feed.scrollTop).toBe(90);
    unmount();
  } finally { vi.unstubAllGlobals(); }
});

it("быстрый вопрос и @ меняют только черновик, после выбора NPC отправляется одна реплика", async () => {
  const send = vi.fn().mockResolvedValue(true);
  const lada = { id: "n", type: "npc", title: "Лада" };
  render(<ToastProvider><GameChat docId="s" chat={{ messages: [], send, busy: false, stop: vi.fn(),
    addNote: vi.fn(), toggleImportant: vi.fn(), reviewImages: vi.fn() }} pcs={[]} npcs={[lada]} documents={[lada]}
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

it("ставит предложения на их место в беседе, панель держит над вводом, игрокам не показывает", async () => {
  const time = (n: number) => new Date(n * 1000).toISOString();
  vi.mocked(api.getDocumentConversation).mockResolvedValue([
    { id: "1", role: "user", content: "Кто там?", createdAt: time(1) }, { id: "2", role: "user", content: "Идём дальше", createdAt: time(9) }]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  const feed = [{ id: "offer", at: time(1), node: <p>Новый персонаж</p> }];
  function Session({ hidden = false, text }: { hidden?: boolean; text?: string }) {
    const chat = useGameChat("s");
    const [insert, setInsert] = useState<{ id: string; text: string }>();
    useEffect(() => { if (text) setInsert({ id: text, text }); }, [text]);
    return <GameChat docId="s" chat={chat} pcs={[]} npcs={[]} documents={[]} playerView={hidden} currentText="" appliedBlocks={[]}
      onApply={vi.fn()} onCreateEntity={vi.fn()} onEditEntity={vi.fn()} feed={feed} tray={<b>Ждут решения</b>} insert={insert} />;
  }
  const page = (props: { hidden?: boolean; text?: string }) => <MemoryRouter><ToastProvider><Session {...props} /></ToastProvider></MemoryRouter>;
  const view = render(page({}));
  await screen.findByText("Кто там?");
  expect(document.querySelector(".game-conversation")).toHaveTextContent(/Кто там\?.*Новый персонаж.*Идём дальше/s);
  expect(screen.getByText("Ждут решения")).toBeVisible();
  const input = screen.getByLabelText("Сообщение ИИ-мастеру");
  await userEvent.type(input, "Что дальше?");
  view.rerender(page({ text: "Развей этот ход: Лёд трещит" }));
  expect(input).toHaveValue("Что дальше?\nРазвей этот ход: Лёд трещит");
  view.rerender(page({ hidden: true }));
  expect(screen.queryByText("Новый персонаж")).toBeNull();
  expect(screen.queryByText("Ждут решения")).toBeNull();
});
