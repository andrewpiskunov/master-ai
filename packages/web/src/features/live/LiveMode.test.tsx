import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveAnalysisSchema, LiveStateSchema } from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { LiveMode } from "./LiveMode.js";
import { fakeAudio, fakeStream, resetAudio } from "./capture/media.test-utils.js";

vi.mock("../../api/live.js");
vi.mock("../../api/speech.js");
const props = { sessionId: "s", playerView: false, documents: [] };
let audio: ReturnType<typeof fakeAudio>;
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  audio = fakeAudio();
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [] }));
  vi.mocked(speechApi.get).mockResolvedValue({ local: true, settings: null, hasApiKey: false });
  vi.mocked(liveApi.analyze).mockResolvedValue(LiveAnalysisSchema.parse({ status: "done", scene: {} }));
});
afterEach(resetAudio);

async function setup(two = false) {
  const view = render(<LiveMode {...props} />);
  fireEvent.click(button("Голос"));
  await screen.findByText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  if (two) fireEvent.change(screen.getByLabelText("Микрофон — Игроки"), { target: { value: "b" } });
  return view;
}

it("до согласия нет доступа, при проверке нет отправки, согласие запоминается только для сессии", async () => {
  const a = fakeStream();
  audio.getUserMedia.mockResolvedValue(a.stream);
  const view = render(<LiveMode {...props} />);
  fireEvent.click(button("Голос"));
  await screen.findByText("Анализ сцены");
  expect(button("Включить голос")).toBeDisabled();
  expect(button("Проверить уровни")).toBeDisabled();
  expect(audio.getUserMedia).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.change(screen.getByLabelText("Микрофон — Игроки"), { target: { value: "default" } });
  expect(screen.getByRole("alert")).toHaveTextContent(/один и тот же/);
  expect(button("Включить голос")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Микрофон — Игроки"), { target: { value: "" } });
  fireEvent.click(button("Проверить уровни"));
  await waitFor(() => expect(audio.ports).toHaveLength(1));
  act(() => audio.talk());
  expect(liveApi.recognize).not.toHaveBeenCalled();
  view.unmount();
  expect(a.track.stop).toHaveBeenCalledOnce();
  const again = render(<LiveMode {...props} />);
  fireEvent.click(button("Голос"));
  await screen.findByText("Анализ сцены");
  expect(screen.getByLabelText(/Все участники/)).toBeChecked();
  again.unmount();
  render(<LiveMode {...props} sessionId="another" />);
  fireEvent.click(button("Голос"));
  await screen.findByText("Анализ сцены");
  expect(screen.getByLabelText(/Все участники/)).not.toBeChecked();
});

it.each([["NotAllowedError", /Разрешите сайту/], ["NotReadableError", /Микрофон занят/]] as const)(
  "восстанавливается после %s и отключения во время игры", async (name, message) => {
    const a = fakeStream();
    audio.getUserMedia.mockRejectedValueOnce(new DOMException("", name)).mockResolvedValueOnce(a.stream);
    await setup();
    fireEvent.click(button("Включить голос"));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    fireEvent.click(button("Включить голос"));
    await screen.findByText("Пауза");
    await act(async () => { a.track.onended?.(); });
    expect(screen.getByRole("alert")).toHaveTextContent(/отключён/);
    expect(a.track.stop).toHaveBeenCalledOnce();
    expect(button("Включить голос")).toBeEnabled();
  },
);

it("останавливает оба потока при выходе во время запуска второго", async () => {
  const a = fakeStream(), b = fakeStream("b");
  let grant!: (stream: typeof b.stream) => void;
  audio.getUserMedia.mockResolvedValueOnce(a.stream).mockReturnValueOnce(new Promise((resolve) => { grant = resolve; }));
  const view = await setup(true);
  fireEvent.click(button("Включить голос"));
  await waitFor(() => expect(audio.getUserMedia).toHaveBeenCalledTimes(2));
  expect(audio.getUserMedia).toHaveBeenLastCalledWith({ audio: {
    deviceId: { exact: "b" }, echoCancellation: true, noiseSuppression: true,
  } });
  view.unmount();
  expect(a.track.stop).toHaveBeenCalledOnce();
  grant(b.stream);
  await waitFor(() => expect(b.track.stop).toHaveBeenCalledOnce());
  expect(audio.close).toHaveBeenCalledOnce();
});

it("замечает совпадение устройства по умолчанию с явно выбранным и освобождает оба потока", async () => {
  const first = fakeStream("b"), second = fakeStream("b");
  audio.getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  await setup(true);
  fireEvent.click(button("Включить голос"));
  expect(await screen.findByRole("alert")).toHaveTextContent("один микрофон");
  expect(first.track.stop).toHaveBeenCalledOnce();
  expect(second.track.stop).toHaveBeenCalledOnce();
  expect(audio.ports).toHaveLength(0);
});

it("не передаёт фрагменты между очередями и останавливает все дорожки при pagehide", async () => {
  const a = fakeStream(), b = fakeStream("b");
  audio.getUserMedia.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream);
  vi.mocked(liveApi.recognize).mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ utterance: null, skipped: "echo", replacedIds: [] });
  await setup(true);
  fireEvent.click(button("Включить голос"));
  await screen.findByText("Пауза");
  await act(async () => { audio.talk(); audio.talk(1); });
  expect(vi.mocked(liveApi.recognize).mock.calls.map((args) => args[1])).toEqual(["gm", "table"]);
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  expect(vi.mocked(liveApi.recognize).mock.calls[0][5].aborted).toBe(true);
  expect(a.track.stop).toHaveBeenCalledOnce();
  expect(b.track.stop).toHaveBeenCalledOnce();
  expect(screen.queryByText("Микрофоны включены")).toBeNull();
});

it("анализирует распознанное после паузы, ошибка не прерывает захват, Alt+H не мешает вводу", async () => {
  const a = fakeStream();
  const at = new Date().toISOString();
  const utterance = { id: "1", sessionId: "s", source: "gm" as const, speaker: null, startedAt: at, endedAt: at, text: "Шаги", relevant: null };
  audio.getUserMedia.mockResolvedValue(a.stream);
  vi.mocked(liveApi.recognize).mockResolvedValue({ utterance, skipped: null, replacedIds: [] });
  vi.mocked(liveApi.analyze).mockRejectedValueOnce(new Error());
  await setup();
  fireEvent.click(button("Включить голос"));
  await screen.findByText("Пауза");
  act(() => audio.talk());
  await screen.findByText("Ошибка анализа");
  expect(liveApi.analyze).toHaveBeenCalledWith("s", false, expect.any(AbortSignal));
  act(() => audio.talk(0, 80));
  expect(liveApi.recognize).toHaveBeenCalledTimes(2);
  const key = { code: "KeyH", altKey: true };
  fireEvent.keyDown(screen.getByLabelText("Музыка сама"), key);
  expect(liveApi.analyze).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.keyDown(window, key); });
  expect(liveApi.analyze).toHaveBeenLastCalledWith("s", true, expect.any(AbortSignal));
  fireEvent.click(button("Пауза"));
  expect(a.track.stop).toHaveBeenCalledOnce();
  fireEvent.keyDown(window, key);
  expect(liveApi.analyze).toHaveBeenCalledTimes(2);
});

it("убирает копию речи мастера и показывает причину сбоя распознавания", async () => {
  const at = new Date().toISOString();
  const line = { id: "копия", sessionId: "s", source: "table" as const, speaker: null, startedAt: at, endedAt: at, text: "Эхо", relevant: null };
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [line] }));
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  vi.mocked(liveApi.recognize)
    .mockResolvedValueOnce({ utterance: { ...line, id: "своя", source: "gm", text: "Речь" }, skipped: null, replacedIds: ["копия"] })
    .mockRejectedValueOnce(new ApiError(400, "Укажите сервер распознавания."));
  await setup();
  fireEvent.click(button("Включить голос"));
  await screen.findByText("Пауза");
  fireEvent.click(button("Расшифровка"));
  expect(screen.getByText("Эхо")).toBeInTheDocument();
  await act(async () => { audio.talk(); });
  expect(screen.getByText("Речь")).toBeInTheDocument();
  expect(screen.queryByText("Эхо")).toBeNull();
  await act(async () => { audio.talk(0, 80); });
  expect(screen.getByText(/Укажите сервер распознавания/)).toBeInTheDocument();
});
