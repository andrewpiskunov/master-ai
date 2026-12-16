import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { LiveAnalysisSchema, LiveStateSchema } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { systemsApi } from "../../api/systems.js";
import { ToastProvider } from "../../ui/toast.js";
import { Transcript } from "./LivePanel.js";
import { reviewApi } from "./TranscriptReviewApi.js";
import { PlaySession } from "../play/PlaySession.js";
import { musicScene } from "../audio/music-scene.js";
import { TestBroadcastChannel, fixtureChannelId } from "../play/player-screen.test-utils.js";
import { fakeAudio, fakeStream, resetAudio, savedSpeech } from "./capture/media.test-utils.js";

vi.mock("../../api/client.js");
vi.mock("../../api/live.js");
vi.mock("../../api/systems.js");
vi.mock("../../api/speech.js");

const at = "2026-12-16T12:00:00.000Z";
const session = { id: "s", campaignId: "c", type: "session", title: "Пристань", contentJson: {}, fields: {}, createdAt: at, updatedAt: at, status: null };
const state = LiveStateSchema.parse({
  settings: {}, scene: {},
  utterances: [{ id: "u", sessionId: "s", source: "table", startedAt: at, endedAt: at, text: "Фраза игроков", speaker: null, relevant: false }],
  events: [{ id: "e", sessionId: "s", at, title: "Тайное событие", important: false }],
});
const result = LiveAnalysisSchema.parse({
  status: "done", scene: {}, sceneChecked: true,
  hints: [{ id: "h", createdAt: at, moment: "check", title: "Секретная подсказка", check: "Атлетика", rule: { id: "r", title: "Захват", page: 30 } }],
});
const a = fakeStream();
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  sessionStorage.setItem("master-ai:player-screen:s", fixtureChannelId);
  TestBroadcastChannel.instances = [];
  vi.stubGlobal("BroadcastChannel", TestBroadcastChannel);
  fakeAudio().getUserMedia.mockResolvedValue(a.stream);
  vi.mocked(api.getDocument).mockResolvedValue(session);
  vi.mocked(api.listCampaignDocuments).mockResolvedValue([{ ...session, type: "pc", id: "p", title: "Астрид" }]);
  vi.mocked(api.getCampaign).mockResolvedValue({
    id: "c", name: "Побережье", description: "", system: null, systemId: "sys", realism: "balanced",
    llmProvider: "cli", llmSettings: {}, createdAt: at,
  });
  vi.mocked(systemsApi.get).mockRejectedValue(new Error());
  vi.mocked(systemsApi.definition).mockRejectedValue(new Error());
  vi.mocked(systemsApi.rule).mockResolvedValue({ id: "r", systemId: "sys", page: 30, path: ["Захват"], text: "Текст правила", bookId: null, bookTitle: null });
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, partial: "", error: null });
  vi.mocked(api.getDocumentConversation).mockResolvedValue([{
    id: "msg", role: "assistant", createdAt: "2026-12-16T12:00:03.000Z", content: "После события", meta: { log: { title: "Событие чата", important: true } },
  }]);
  vi.mocked(liveApi.state).mockResolvedValue(state);
  vi.mocked(speechApi.get).mockResolvedValue(savedSpeech);
  vi.mocked(liveApi.edit).mockImplementation(async (_, __, patch) => ({ ...state.utterances[0], ...patch }));
  vi.mocked(liveApi.clear).mockResolvedValue({ epoch: 1 });
  vi.mocked(liveApi.analyze).mockResolvedValue(result);
});
afterEach(resetAudio);

async function play() {
  const view = render(<ToastProvider>
    <MemoryRouter initialEntries={["/campaigns/c/sessions/s/play"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes><Route path="/campaigns/:campaignId/sessions/:documentId/play" element={<PlaySession />} /></Routes>
    </MemoryRouter>
  </ToastProvider>);
  await screen.findByText("Тайное событие");
  return view;
}

it("окно модели поверх игры и под уведомлениями, Esc оставляет панель голоса и игру открытыми", async () => {
  const styles = document.createElement("style");
  styles.textContent = readFileSync("src/app/styles.css", "utf8");
  document.head.append(styles);
  onTestFinished(() => styles.remove());
  await play();
  click("Включить голос");
  const panel = screen.getByRole("region", { name: "Голосовой режим" });
  await userEvent.click(await within(panel).findByRole("button", { name: "Сменить" }));
  const dialog = screen.getByRole("dialog", { name: "Речевая модель" });
  const layer = (element: Element) => Number(getComputedStyle(element).zIndex);
  expect(layer(dialog.parentElement!)).toBeGreaterThan(layer(panel.closest(".play-mode")!));
  expect(layer(document.querySelector(".toaster")!)).toBeGreaterThan(layer(dialog.parentElement!));
  expect(dialog).toHaveFocus();
  await userEvent.tab();
  expect(within(dialog).getByRole("button", { name: "Закрыть" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(dialog).not.toBeInTheDocument();
  expect(panel).toBeVisible();
  expect(screen.getByText("Тайное событие")).toBeVisible();
});

it.each([false, true])("создаёт следующую сессию один раз после финальной фразы, пропустить ожидание — %s", async (skip) => {
  const audio = fakeAudio(), mic = fakeStream();
  audio.getUserMedia.mockResolvedValue(mic.stream);
  const line = { ...state.utterances[0], text: "Отдаю ключ", id: "last", relevant: null };
  const recognized = { utterance: line, skipped: null, replacedIds: [] };
  let send!: (value: typeof recognized) => void, answer!: (value: typeof result) => void;
  vi.mocked(liveApi.recognize).mockReturnValue(new Promise((resolve) => { send = resolve; }));
  vi.mocked(liveApi.analyze).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  vi.mocked(api.nextSession).mockReturnValue(new Promise(() => {}));
  await play();
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  act(() => audio.talk(0, 0, 0, 45));
  click("Меню сессии");
  fireEvent.click(screen.getByRole("menuitem", { name: "Завершить встречу" }));
  expect(api.nextSession).not.toHaveBeenCalled();
  click("Завершить встречу");
  expect(screen.getByText(/Дослушиваем/)).toBeVisible();
  await act(async () => audio.talk(0, 0, 45));
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(screen.getByText(/Осталось распознать фрагментов — 1/)).toBeVisible();
  expect(api.nextSession).not.toHaveBeenCalled();
  if (skip) {
    click("Не ждать");
    await screen.findByText(/Ожидание прервано/);
    expect(vi.mocked(liveApi.recognize).mock.calls[0][5].aborted).toBe(true);
    await act(async () => send(recognized));
    expect(liveApi.analyze).not.toHaveBeenCalled();
    expect(screen.getByText(/пропущено фрагментов — 1/)).toBeVisible();
  } else {
    await act(async () => send(recognized));
    expect(screen.getByText(/Завершаем анализ/)).toBeVisible();
    expect(api.nextSession).not.toHaveBeenCalled();
    await act(async () => answer({ ...result, utterances: [{ ...line, relevant: true }],
      events: [{ ...state.events[0], id: "final", title: "Ключ передан" }] }));
    expect(screen.getByText(/Последние события — .*Ключ передан/)).toBeVisible();
    expect(screen.getByText(/Распознано в конце — 1/)).toBeVisible();
  }
  expect(api.nextSession).toHaveBeenCalledOnce();
  expect(api.nextSession).toHaveBeenCalledWith("s");
  expect(screen.queryByText("Не ждать")).toBeNull();
});

it("объединяет журнал по времени, меняет важность и удаляет событие речи", async () => {
  const { container } = await play();
  const entries = container.querySelectorAll(".game-log-item");
  expect(entries[0]).toHaveTextContent("Речь · Тайное событие");
  expect(entries[1]).toHaveTextContent("Событие чата");
  fireEvent.click(within(entries[0] as HTMLElement).getByTitle("Пометить важным"));
  await waitFor(() => expect(entries[0]).toHaveClass("important"));
  expect(liveApi.important).toHaveBeenCalledWith("s", "e", true);
  click("Удалить событие «Тайное событие»");
  await waitFor(() => expect(entries[0]).not.toBeInTheDocument());
  expect(liveApi.deleteEvent).toHaveBeenCalledWith("s", "e");
});

it("не передаёт голос экрану игроков, скрывает заметки и панель при показе, оставляет паузу", async () => {
  const { container, unmount } = await play();
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  const input = screen.getByLabelText("Сообщение ИИ-мастеру");
  input.focus();
  fireEvent.keyDown(input, { code: "KeyH", altKey: true });
  expect(liveApi.analyze).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { code: "KeyH", altKey: true });
  await screen.findByText("Секретная подсказка");
  expect(input).toHaveFocus();
  click("Захват · с. 30");
  await screen.findByText("Текст правила");
  expect(systemsApi.rule).toHaveBeenCalledWith("sys", "r");
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: content, role, content, createdAt: at }));
  vi.mocked(api.updateMessageMeta).mockImplementation(async (id, meta) => ({ id, role: "user", content: id, meta, createdAt: at }));
  click("В чат");
  await screen.findByText("Добавлено в чат");
  expect(container.querySelector(".game-feed")).toHaveTextContent("Секретная подсказка");
  click("В журнал");
  await screen.findByText("Добавлено в журнал");
  expect(container.querySelector(".game-log")).toHaveTextContent("Секретная подсказка");
  expect(api.startAssistant).not.toHaveBeenCalled();
  click("Слушаю");
  click("Вся расшифровка");
  expect(screen.getByText("Фраза игроков")).toHaveClass("muted");
  fireEvent.click(screen.getByLabelText(/Кто говорит/));
  fireEvent.click(screen.getByRole("option", { name: "Астрид" }));
  await waitFor(() => expect(screen.getByLabelText(/Кто говорит/)).toHaveValue("Астрид"));
  expect(liveApi.edit).toHaveBeenCalledWith("s", "u", { speaker: "Астрид" });
  click("Закрыть");
  click("Меню сессии");
  fireEvent.click(screen.getByRole("menuitem", { name: "Скрыть секреты от игроков" }));
  expect(container).not.toHaveTextContent(/Секретная подсказка|Фраза игроков|Тайное событие/);
  expect(container.querySelector(".play-head")).toHaveTextContent("Слушаю");
  const channel = TestBroadcastChannel.instances.find((c) => c.name.includes(fixtureChannelId))!;
  act(() => channel.onmessage?.({ data: { type: "ready", channelId: fixtureChannelId } } as MessageEvent));
  const blank = { type: "state", channelId: fixtureChannelId, image: null, captionVisible: false };
  expect(channel.sent).toEqual([blank, blank]);
  click("Пауза");
  unmount();
  expect(a.track.stop).toHaveBeenCalledOnce();
});

it("передаёт сцену плееру только после включения автоматики", async () => {
  await play();
  const onScene = vi.fn();
  const disconnect = musicScene.connect(onScene);
  try {
    click("Включить голос");
    fireEvent.click(screen.getByLabelText(/Все участники/));
    click("Начать слушать");
    await screen.findByText("Слушаю");
    click("Слушаю"); click("Подсказать сейчас");
    await screen.findByText("Секретная подсказка");
    expect(onScene).not.toHaveBeenCalled();
    click("Управление музыкой");
    const control = screen.getByRole("switch", { name: "Подбирать самой" });
    expect(screen.queryByText("Музыка сама")).toBeNull();
    fireEvent.click(control);
    await waitFor(() => expect(control).toBeChecked());
    fireEvent.keyDown(window, { key: "Escape" });
    vi.mocked(liveApi.analyze).mockResolvedValueOnce({ ...result, sceneChecked: false, hints: [] });
    click("Слушаю");
    await act(async () => { click("Подсказать сейчас"); });
    expect(onScene).not.toHaveBeenCalled();
    click("Слушаю"); click("Подсказать сейчас");
    await waitFor(() => expect(onScene).toHaveBeenCalledWith(result.scene, result.moment));
    expect(liveApi.settings).toHaveBeenCalledWith("s", { ...state.settings, music: true });
    fireEvent.click(screen.getAllByRole("button", { name: "Скрыть" })[0]);
    expect(screen.queryByText("Секретная подсказка")).toBeNull();
  } finally { disconnect(); }
});

it("сохраняет реплику при сбое удаления и останавливает микрофоны до очистки расшифровки", async () => {
  await play();
  vi.mocked(liveApi.remove).mockRejectedValueOnce(new Error());
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  click("Слушаю");
  click("Вся расшифровка");
  fireEvent.click(screen.getByRole("button", { name: /Удалить реплику/ }));
  await screen.findByText(/Не удалось изменить расшифровку/);
  expect(screen.getByText("Фраза игроков")).toBeInTheDocument();
  click("Удалить расшифровку");
  expect(liveApi.clear).not.toHaveBeenCalled();
  expect(a.track.stop).not.toHaveBeenCalled();
  expect(screen.getByText(/Сводка сцены и события журнала останутся/)).toBeVisible();
  click("Отмена");
  click("Удалить расшифровку");
  fireEvent.click(screen.getByLabelText("Очистить и сводку сцены"));
  click("Удалить все реплики");
  await screen.findByText("Реплик пока нет.");
  expect(liveApi.clear).toHaveBeenCalledWith("s", true);
  expect(a.track.stop.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(liveApi.clear).mock.invocationCallOrder[0]);
  expect(screen.getByText("Тайное событие")).toBeInTheDocument();
});

it("показывает пропуск отдельно, отменяет правку по Esc и сохраняет текст по Enter после ошибки", async () => {
  const missed = { ...state.utterances[0], id: "m", missed: true, text: "Ранняя фраза" };
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, utterances: [missed, ...state.utterances] });
  await play();
  click("Включить голос");
  click("Вся расшифровка");
  expect(screen.getByText("Не анализировалось")).toBeVisible();
  expect(screen.getByText("Вне игры")).toBeVisible();
  click("Вернуть в игру");
  await waitFor(() => expect(screen.queryByText("Вне игры")).toBeNull());
  expect(liveApi.edit).toHaveBeenCalledWith("s", "u", { relevant: true });
  const start = () => fireEvent.click(screen.getAllByRole("button", { name: /Изменить реплику/ })[0]);
  const input = () => screen.getByLabelText("Текст реплики");
  start();
  fireEvent.keyDown(input(), { key: "Escape" });
  expect(screen.queryByLabelText("Текст реплики")).toBeNull();
  expect(screen.getByText("Фраза игроков")).toBeVisible();
  start();
  vi.mocked(liveApi.edit).mockRejectedValueOnce(new Error());
  fireEvent.change(input(), { target: { value: "  Это Рита  " } });
  await userEvent.type(input(), "{Enter}");
  await screen.findByText(/Не удалось изменить расшифровку/);
  expect(input()).toHaveValue("  Это Рита  ");
  await userEvent.type(input(), "{Enter}");
  expect(await screen.findByText("Это Рита")).toBeVisible();
  expect(liveApi.edit).toHaveBeenLastCalledWith("s", "u", { text: "Это Рита" });
  expect(screen.getByText("Тайное событие")).toBeVisible();
});

it("при очистке из другого окна останавливает микрофоны даже в тишине, снимает подсказки и получает новое поколение", async () => {
  const view = await play();
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  click("Слушаю"); click("Подсказать сейчас");
  await screen.findByText("Секретная подсказка");
  const channel = TestBroadcastChannel.instances.find((c) => c.name === "master-ai:voice-clear:s")!;
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, utterances: [], epoch: 1 });
  await act(async () => { channel.onmessage?.({ data: 1 } as MessageEvent); });
  expect(a.track.stop).toHaveBeenCalledOnce();
  expect(screen.getByText(/Расшифровку удалили/)).toBeVisible();
  click("Вся расшифровка");
  expect(screen.getByText("Реплик пока нет.")).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByText("Секретная подсказка")).toBeNull();
  view.unmount();
  expect(channel.closed).toBe(true);
});

it("повторяет загрузку старых реплик и возвращается к последним без потери текста", async () => {
  const first = state.utterances[0];
  const lines = Array.from({ length: 200 }, (_, i) => ({ ...first, id: "u" + i, text: "Речь " + i }));
  const page = vi.spyOn(reviewApi, "page").mockRejectedValueOnce(new Error()).mockResolvedValueOnce({
    lines: [{ ...first, text: "Начало игры" }], earlier: false, later: true, speakers: [],
  });
  onTestFinished(() => { page.mockRestore(); });
  render(<Transcript sessionId="s" lines={lines} setLines={vi.fn()} documents={[]} clear={vi.fn()} />);
  fireEvent.click(screen.getByText("Раньше"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить реплики");
  expect(screen.getByText("Речь 199")).toBeVisible();
  fireEvent.click(screen.getByText("Раньше"));
  expect(await screen.findByText("Начало игры")).toBeVisible();
  expect(page).toHaveBeenLastCalledWith("s", {}, { direction: "before", at, cursorId: "u0" }, expect.any(AbortSignal));
  expect(screen.queryByText("Раньше")).toBeNull();
  fireEvent.click(screen.getByText("К последним репликам"));
  expect(screen.getByText("Речь 199")).toBeVisible();
});
