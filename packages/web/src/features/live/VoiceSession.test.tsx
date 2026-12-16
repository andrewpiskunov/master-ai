import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveAnalysisSchema, LiveStateSchema } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { systemsApi } from "../../api/systems.js";
import { ToastProvider } from "../../ui/toast.js";
import { PlaySession } from "../play/PlaySession.js";
import { musicScene } from "../audio/music-scene.js";
import { TestBroadcastChannel, fixtureChannelId } from "../play/player-screen.test-utils.js";
import { fakeAudio, fakeStream, resetAudio } from "./capture/media.test-utils.js";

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
  status: "done", scene: {},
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
  vi.mocked(speechApi.get).mockResolvedValue({ settings: null, local: true, hasApiKey: false });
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
  click("Голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Включить голос");
  await screen.findByText("Пауза");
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
  click("Расшифровка");
  expect(screen.getByText("Фраза игроков")).toHaveClass("muted");
  fireEvent.change(screen.getByLabelText(/Кто говорит/), { target: { value: "Астрид" } });
  await waitFor(() => expect(screen.getByLabelText(/Кто говорит/)).toHaveValue("Астрид"));
  expect(liveApi.speaker).toHaveBeenCalledWith("s", "u", "Астрид");
  click("Всё видно");
  expect(container).not.toHaveTextContent(/Секретная подсказка|Фраза игроков|Тайное событие/);
  expect(container.querySelector(".play-head")).toHaveTextContent("Микрофоны включены");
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
    click("Голос");
    fireEvent.click(screen.getByLabelText(/Все участники/));
    click("Включить голос");
    await screen.findByText("Пауза");
    click("Подскажи сейчас");
    await screen.findByText("Секретная подсказка");
    expect(onScene).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Музыка сама"));
    await waitFor(() => expect(screen.getByLabelText("Музыка сама")).toBeChecked());
    click("Подскажи сейчас");
    await waitFor(() => expect(onScene).toHaveBeenCalledWith(result.scene, result.moment));
    expect(liveApi.settings).toHaveBeenCalledWith("s", { ...state.settings, music: true });
    fireEvent.click(screen.getAllByRole("button", { name: "Скрыть" })[0]);
    expect(screen.queryByText("Секретная подсказка")).toBeNull();
  } finally { disconnect(); }
});

it("сохраняет реплику при сбое удаления и останавливает микрофоны до очистки расшифровки", async () => {
  await play();
  vi.mocked(liveApi.remove).mockRejectedValueOnce(new Error());
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    click("Голос");
    fireEvent.click(screen.getByLabelText(/Все участники/));
    click("Включить голос");
    await screen.findByText("Пауза");
    click("Расшифровка");
    fireEvent.click(screen.getByRole("button", { name: /Удалить реплику/ }));
    await screen.findByText(/Не удалось изменить расшифровку/);
    expect(screen.getByText("Фраза игроков")).toBeInTheDocument();
    click("Удалить расшифровку");
    expect(liveApi.clear).not.toHaveBeenCalled();
    expect(a.track.stop).not.toHaveBeenCalled();
    click("Удалить расшифровку");
    await screen.findByText("Реплик пока нет.");
    expect(liveApi.clear).toHaveBeenCalledWith("s");
    expect(a.track.stop.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(liveApi.clear).mock.invocationCallOrder[0]);
    expect(screen.getByText("Тайное событие")).toBeInTheDocument();
  } finally { confirm.mockRestore(); }
});
