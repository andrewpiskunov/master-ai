import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveAnalysisSchema, LiveStateSchema } from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { musicScene } from "../audio/music-scene.js";
import { LiveMode } from "./LiveMode.js";
import * as panel from "./TablePanel.js";
import { fakeAudio, fakeCall, fakeStream, resetAudio, savedSpeech } from "./capture/media.test-utils.js";

vi.mock("../../api/live.js");
vi.mock("../../api/speech.js");
const props = { sessionId: "s", playerView: false, documents: [] };
const cloud = { ...savedSpeech, local: false, fingerprint: "b".repeat(64), settings: { ...savedSpeech.settings, baseUrl: "https://voice.example" } };
const noise = { skipped: "noise" as const, utterance: null, replacedIds: [] };
let audio: ReturnType<typeof fakeAudio>;
function select(label: string, name: string) {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("option", { name }));
}
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  audio = fakeAudio();
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [] }));
  vi.mocked(speechApi.get).mockResolvedValue(savedSpeech);
  vi.mocked(liveApi.analyze).mockResolvedValue(LiveAnalysisSchema.parse({ status: "done", scene: {} }));
});
afterEach(resetAudio);

async function setup(two = false) {
  const view = render(<LiveMode {...props} />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  if (two) {
    fireEvent.click(button("Общий микрофон"));
    select("Микрофон — Игроки", "Стол");
  }
  return view;
}

it.each(["", "a"])("открывает старый выбор устройств, включая один общий вход (мастер %s)", async (gm) => {
  localStorage.setItem("master-ai:voice-devices", JSON.stringify({ gm, table: "b" }));
  audio.getUserMedia.mockImplementation(async ({ audio }) => fakeStream(audio.deviceId.exact).stream);
  await setup();
  expect(screen.getByLabelText("Микрофон — Игроки")).toHaveValue("b");
  if (gm) expect(screen.getByLabelText("Микрофон — Мастер")).toHaveValue("a");
  else expect(screen.queryByLabelText("Микрофон — Мастер")).toBeNull();
  expect(screen.queryByText("Звук звонка")).toBeNull();
  expect(screen.getByText(/Звук звонка недоступен/)).toBeVisible();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  expect(audio.getUserMedia).toHaveBeenCalledTimes(gm ? 2 : 1);
});

it("позволяет оставить подбор по готовым фразам, выключив ранний прогноз GigaAM", async () => {
  vi.mocked(speechApi.get).mockResolvedValue({ ...savedSpeech, active: "gigaam-v4" });
  await setup();
  const early = await screen.findByLabelText("Менять музыку до конца фразы");
  expect(early).toBeChecked();
  fireEvent.click(early);
  await waitFor(() => expect(liveApi.settings).toHaveBeenLastCalledWith("s", expect.objectContaining({ music: true, earlyMusic: false })));
  // Без автоматической музыки прогнозировать нечего.
  fireEvent.click(within(screen.getByRole("group", { name: "Музыка" })).getByRole("button", { name: "Предлагать" }));
  await waitFor(() => expect(screen.queryByLabelText("Менять музыку до конца фразы")).toBeNull());
});

it("не включает голос в завершённой встрече", async () => {
  const session = { id: "s", campaignId: "c", type: "session", title: "Сессия 1", status: "played", contentJson: null, fields: {}, createdAt: "", updatedAt: "" };
  const view = render(<LiveMode {...props} documents={[session]} />);
  fireEvent.click(button("Включить голос"));
  await screen.findByText(/Встреча уже завершена/);
  fireEvent.click(screen.getByLabelText(/Все участники/));
  expect(button("Начать слушать")).toBeDisabled();
  view.rerender(<LiveMode {...props} documents={[{ ...session, status: "planned" }]} />);
  expect(button("Начать слушать")).toBeEnabled();
});

it("разрешает один звонок, показывает уровень без отправки и открывает выбор заново только по нажатию", async () => {
  const first = fakeCall(), second = fakeCall();
  const getDisplayMedia = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  Object.assign(audio.media, { getDisplayMedia });
  vi.mocked(liveApi.recognize).mockResolvedValue(noise);
  await setup();
  fireEvent.click(button("Убрать · Мой микрофон"));
  expect(button("Начать слушать")).toBeDisabled();
  fireEvent.click(button("Звук звонка"));
  fireEvent.click(button("Проверить звук"));
  expect(getDisplayMedia).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(button("Подключить звонок")); });
  expect(first.video.stop).toHaveBeenCalledOnce();
  act(() => audio.talk(0, 0, 0, 45));
  expect(Number(screen.getByLabelText("Уровень — Звук звонка").getAttribute("aria-valuenow"))).toBeGreaterThan(0);
  expect(liveApi.recognize).not.toHaveBeenCalled();
  vi.mocked(speechApi.get).mockResolvedValue({ ...savedSpeech, active: "gigaam-v4" });
  vi.mocked(speechApi.prepare).mockResolvedValue({});
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Подключите звонок");
  expect(first.audio.stop).toHaveBeenCalledOnce();
  expect(getDisplayMedia).toHaveBeenCalledOnce();
  fireEvent.click(button("Подключите звонок"));
  expect(speechApi.prepare).toHaveBeenCalledOnce();
  await act(async () => { fireEvent.click(button("Подключить звонок")); });
  await act(async () => audio.talk(1));
  expect(getDisplayMedia).toHaveBeenCalledTimes(2);
  expect(audio.getUserMedia).not.toHaveBeenCalled();
  expect(vi.mocked(liveApi.recognize).mock.calls[0][1]).toBe("table");
  fireEvent.click(button("Пауза"));
  expect(second.audio.stop).toHaveBeenCalledOnce();
});

it("добавляет до четырёх личных входов, требует разных персонажей и отклоняет сохранённый чужой выбор", async () => {
  const at = new Date().toISOString();
  const documents = ["Ли", "Лада"].map((title) => ({
    id: title, campaignId: "c", type: "pc", title, contentJson: {}, fields: {}, createdAt: at, updatedAt: at, status: null,
  }));
  const view = render(<LiveMode {...props} documents={documents} />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.click(button("Убрать · Мой микрофон"));
  const add = () => fireEvent.click(button("Микрофон игрока"));
  add();
  select("Персонаж — Игрок 1", "Ли");
  add();
  select("Микрофон — Игрок 2", "Стол");
  select("Персонаж — Игрок 2", "Ли");
  expect(button("Начать слушать")).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("своего персонажа");
  select("Персонаж — Игрок 2", "Лада");
  expect(button("Начать слушать")).toBeEnabled();
  view.unmount();
  render(<LiveMode {...props} />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  expect(button("Начать слушать")).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("этой кампании");
  add();
  add();
  expect(screen.queryByText("Микрофон игрока")).toBeNull();
});

it("до согласия нет доступа, при проверке нет отправки, согласие запоминается только для сессии", async () => {
  const a = fakeStream();
  audio.getUserMedia.mockResolvedValue(a.stream);
  const view = render(<LiveMode {...props} />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  expect(button("Начать слушать")).toBeDisabled();
  expect(button("Проверить звук")).toBeDisabled();
  expect(audio.getUserMedia).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.click(button("Общий микрофон"));
  select("Микрофон — Игроки", "По умолчанию");
  expect(screen.getByRole("alert")).toHaveTextContent(/один и тот же/);
  expect(button("Начать слушать")).toBeDisabled();
  fireEvent.click(button("Убрать · Общий микрофон"));
  fireEvent.click(button("Проверить звук"));
  await waitFor(() => expect(audio.ports).toHaveLength(1));
  act(() => audio.talk());
  expect(liveApi.recognize).not.toHaveBeenCalled();
  view.unmount();
  expect(a.track.stop).toHaveBeenCalledOnce();
  const again = render(<LiveMode {...props} />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  expect(screen.getByLabelText(/Все участники/)).toBeChecked();
  again.unmount();
  render(<LiveMode {...props} sessionId="another" />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  expect(screen.getByLabelText(/Все участники/)).not.toBeChecked();
});

it.each([["NotAllowedError", /Разрешите сайту/], ["NotReadableError", /Микрофон занят/]] as const)(
  "восстанавливается после %s и отключения во время игры", async (name, message) => {
    const a = fakeStream();
    audio.getUserMedia.mockRejectedValueOnce(new DOMException("", name)).mockResolvedValueOnce(a.stream);
    await setup();
    fireEvent.click(button("Начать слушать"));
    fireEvent.click(await screen.findByRole("button", { name: "Микрофон потерян" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    fireEvent.click(button("Подключить снова · Мастер"));
    await screen.findByText("Подключён");
    await act(async () => { a.track.onended?.(); });
    expect(screen.getByRole("alert")).toHaveTextContent(/отключён/);
    expect(a.track.stop).toHaveBeenCalledOnce();
    expect(button("Подключить снова · Мастер")).toBeEnabled();
  },
);

it("останавливает оба потока при выходе во время запуска второго", async () => {
  const a = fakeStream(), b = fakeStream("b");
  let grant!: (stream: typeof b.stream) => void;
  audio.getUserMedia.mockResolvedValueOnce(a.stream).mockReturnValueOnce(new Promise((resolve) => { grant = resolve; }));
  const view = await setup(true);
  fireEvent.click(button("Начать слушать"));
  await waitFor(() => expect(audio.getUserMedia).toHaveBeenCalledTimes(2));
  expect(audio.getUserMedia).toHaveBeenLastCalledWith({ audio: {
    deviceId: { exact: "b" }, echoCancellation: true, noiseSuppression: true,
  } });
  view.unmount();
  expect(a.track.stop).toHaveBeenCalledOnce();
  grant(b.stream);
  await waitFor(() => expect(b.track.stop).toHaveBeenCalledOnce());
  expect(audio.close).toHaveBeenCalledTimes(2);
});

it("замечает совпадение устройства по умолчанию с явно выбранным и освобождает дублирующий поток", async () => {
  const first = fakeStream("b"), second = fakeStream("b");
  audio.getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  await setup(true);
  fireEvent.click(button("Начать слушать"));
  fireEvent.click(await screen.findByRole("button", { name: "Микрофон потерян" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("один микрофон");
  expect(first.track.stop).not.toHaveBeenCalled();
  expect(second.track.stop).toHaveBeenCalledOnce();
  expect(audio.ports).toHaveLength(1);
});

it("не передаёт фрагменты между очередями и останавливает все дорожки при pagehide", async () => {
  const a = fakeStream(), b = fakeStream("b");
  audio.getUserMedia.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream);
  vi.mocked(liveApi.recognize).mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ utterance: null, skipped: "echo", replacedIds: [] });
  await setup(true);
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => { audio.talk(); audio.talk(1); });
  expect(vi.mocked(liveApi.recognize).mock.calls.map((args) => args[1])).toEqual(["gm", "table"]);
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  expect(vi.mocked(liveApi.recognize).mock.calls[0][5].aborted).toBe(true);
  expect(a.track.stop).toHaveBeenCalledOnce();
  expect(b.track.stop).toHaveBeenCalledOnce();
  expect(screen.queryByText("Слушаю")).toBeNull();
});

it("анализирует распознанное после паузы, ошибка не прерывает захват, Alt+H не мешает вводу", async () => {
  const a = fakeStream();
  const at = new Date().toISOString();
  const utterance = { id: "1", sessionId: "s", source: "gm" as const, speaker: null, startedAt: at, endedAt: at, text: "Шаги", relevant: null };
  audio.getUserMedia.mockResolvedValue(a.stream);
  vi.mocked(liveApi.recognize).mockResolvedValue({ utterance, skipped: null, replacedIds: [] });
  vi.mocked(liveApi.analyze).mockRejectedValueOnce(new Error());
  await setup();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  act(() => audio.talk());
  fireEvent.click(button("Слушаю"));
  await screen.findByText(/Ошибка анализа/);
  expect(liveApi.analyze).toHaveBeenCalledWith("s", false, expect.any(AbortSignal));
  act(() => audio.talk(0, 80));
  expect(liveApi.recognize).toHaveBeenCalledTimes(2);
  const key = { code: "KeyH", altKey: true };
  fireEvent.click(button("Микрофоны и модель"));
  fireEvent.keyDown(screen.getByLabelText("Показывать подсказки"), key);
  fireEvent.keyDown(window, { key: "Escape" });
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
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  fireEvent.click(button("Слушаю"));
  fireEvent.click(button("Вся расшифровка"));
  expect(screen.getByText("Эхо")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Изменить реплику/ }));
  await act(async () => { audio.talk(); });
  expect(screen.getByText("Речь")).toBeInTheDocument();
  expect(screen.queryByText("Эхо")).toBeNull();
  expect(screen.getByRole("button", { name: /Изменить реплику/ })).toBeEnabled();
  fireEvent.click(button("Слушаю"));
  fireEvent.click(button("Микрофоны и модель"));
  expect(screen.getByText("Первая фраза — Речь")).toBeVisible();
  await act(async () => { audio.talk(0, 80); });
  expect(screen.getByText(/Укажите сервер распознавания/)).toBeInTheDocument();
});

it("до выбора модели блокирует запись, из строки открывает таблицу, после выбора разрешает запись", async () => {
  const local = { ...savedSpeech, settings: null, active: "gigaam-v4" as const };
  vi.mocked(speechApi.get).mockResolvedValue({ ...local, active: null, fingerprint: null });
  vi.mocked(speechApi.select).mockResolvedValue(local);
  await setup();
  expect(button("Начать слушать")).toBeDisabled();
  expect(screen.getByText("Выберите речевую модель")).toBeVisible();
  fireEvent.click(button("Выбрать"));
  expect(screen.getByRole("dialog", { name: "Речевая модель" })).toBeVisible();
  fireEvent.click(button("Использовать"));
  await screen.findByText("✓ Используется");
  fireEvent.keyDown(screen.getAllByRole("button", { name: "Закрыть" }).at(-1)!, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Речевая модель" })).toBeNull();
  expect(screen.getByText("GigaAM v4 · на этом компьютере")).toBeVisible();
  expect(button("Начать слушать")).toBeEnabled();
  expect(audio.getUserMedia).not.toHaveBeenCalled();
});

it("при ошибке загрузки не предполагает локальное распознавание и даёт повторить", async () => {
  vi.mocked(speechApi.get).mockRejectedValueOnce(new Error());
  await setup();
  expect(button("Начать слушать")).toBeDisabled();
  fireEvent.click(button("Повторить загрузку"));
  await waitFor(() => expect(button("Начать слушать")).toBeEnabled());
});

it("показывает получателя в одной строке и не меняет его при отмене правки", async () => {
  vi.mocked(speechApi.get).mockResolvedValue(cloud);
  await setup();
  const line = "Совместимый сервис · звук уходит на voice.example";
  expect(screen.getByText(line)).toBeVisible();
  expect(screen.queryByLabelText("Адрес сервера")).toBeNull();
  fireEvent.click(button("Сменить"));
  fireEvent.click(button("Изменить"));
  fireEvent.change(screen.getByLabelText("Адрес сервера"), { target: { value: savedSpeech.settings.baseUrl } });
  fireEvent.click(screen.getAllByRole("button", { name: "Закрыть" }).at(-1)!);
  fireEvent.click(screen.getAllByRole("button", { name: "Закрыть" }).at(-1)!);
  expect(screen.getByText(line)).toBeVisible();
  expect(speechApi.save).not.toHaveBeenCalled();
});

it("проверяет адрес после паузы и не запускает микрофон при смене получателя в другом окне", async () => {
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  await setup();
  fireEvent.click(button("Начать слушать"));
  fireEvent.click(await screen.findByRole("button", { name: "Пауза" }));
  vi.mocked(speechApi.get).mockResolvedValue(cloud);
  fireEvent.click(button("Продолжить"));
  await screen.findByText(/Получатель звука изменился/);
  expect(await screen.findByText(/звук уходит на voice.example/)).toBeVisible();
  expect(audio.getUserMedia).toHaveBeenCalledOnce();
  expect(liveApi.recognize).not.toHaveBeenCalled();
});

it("смена встроенной модели оставляет микрофон включённым, переход в облако останавливает его", async () => {
  const local = { ...savedSpeech, active: "gigaam-v4" as const, settings: cloud.settings, models: [
    ...savedSpeech.models, { ...savedSpeech.models[0], id: "parakeet-v3" as const, name: "Parakeet TDT v3" },
  ] };
  vi.mocked(speechApi.get).mockResolvedValue(local);
  vi.mocked(speechApi.prepare).mockResolvedValue({});
  const mic = fakeStream();
  audio.getUserMedia.mockResolvedValue(mic.stream);
  await setup();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  fireEvent.click(button("Слушаю"));
  fireEvent.click(button("Микрофоны и модель"));
  fireEvent.click(button("Сменить"));
  vi.mocked(speechApi.select).mockResolvedValue({ ...local, active: "parakeet-v3" });
  fireEvent.click(button("Использовать"));
  await screen.findByText(/Parakeet TDT v3 · на этом компьютере/);
  expect(mic.track.stop).not.toHaveBeenCalled();
  expect(button("Пауза")).toBeVisible();
  vi.mocked(speechApi.select).mockResolvedValue(cloud);
  fireEvent.click(button("Облако"));
  fireEvent.click(button("Использовать"));
  await screen.findByText(/Получатель звука изменился/);
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(audio.getUserMedia).toHaveBeenCalledOnce();
});

it("ждёт загрузку модели до включения микрофонов, отмена и сбой запуска их не включают", async () => {
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  vi.mocked(speechApi.get).mockResolvedValue({ ...savedSpeech, settings: null, active: "gigaam-v4" });
  let loaded!: (value: unknown) => void;
  vi.mocked(speechApi.prepare).mockReturnValueOnce(new Promise((resolve) => { loaded = resolve; }))
    .mockRejectedValueOnce(new ApiError(409, "Недостаточно памяти. Выберите быструю модель.")).mockResolvedValue({});
  await setup();
  fireEvent.click(button("Начать слушать"));
  expect(await screen.findByText("Готовим модель")).toBeVisible();
  await waitFor(() => expect(speechApi.prepare).toHaveBeenCalledOnce());
  fireEvent.click(button("Отмена"));
  await act(async () => loaded({}));
  expect(audio.getUserMedia).not.toHaveBeenCalled();
  fireEvent.click(button("Включить голос"));
  fireEvent.click(button("Начать слушать"));
  await waitFor(() => expect(screen.getByText("Недостаточно памяти. Выберите быструю модель.")).toBeVisible());
  expect(audio.getUserMedia).not.toHaveBeenCalled();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  fireEvent.click(button("Слушаю"));
  expect(screen.getByText("Звук → этот компьютер")).toBeVisible();
});

it("при 409 выключает захват и передаёт с каждой попыткой исходный отпечаток и поколение", async () => {
  const stream = fakeStream();
  audio.getUserMedia.mockResolvedValue(stream.stream);
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, epoch: 5, events: [], utterances: [] }));
  vi.mocked(liveApi.recognize).mockRejectedValue(new ApiError(409, "Адрес изменился"));
  await setup();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => { audio.talk(); audio.talk(0, 80); });
  expect(screen.getByText(/Получатель звука изменился/)).toBeVisible();
  expect(stream.track.stop).toHaveBeenCalledOnce();
  expect(liveApi.recognize).toHaveBeenCalledOnce();
  expect(vi.mocked(liveApi.recognize).mock.calls[0][6]).toEqual({
    fragmentId: expect.any(String), epoch: 5, fingerprint: savedSpeech.fingerprint,
  });
  expect(screen.getByText(/Потеряно фрагментов — 2/)).toHaveTextContent(/последний — Мастер, \d\d:\d\d:\d\d/);
});

it("запоминает устройства на компьютере, но запрашивает согласие для другой сессии", async () => {
  const view = await setup(true);
  view.unmount();
  render(<LiveMode {...props} sessionId="другая" />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  expect(screen.getByLabelText("Микрофон — Игроки")).toHaveValue("b");
  expect(screen.getByLabelText(/Все участники/)).not.toBeChecked();
  expect(button("Начать слушать")).toBeDisabled();
});

it("держит блокировку сессии до паузы и отклоняет запись во втором окне без захвата", async () => {
  let locked = true;
  const request = vi.fn(async (_: string, _options: LockOptions, callback: LockGrantedCallback<void>) => {
    if (locked) return callback(null);
    locked = true;
    await callback({} as Lock);
    locked = false;
  });
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  await setup();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Запись уже идёт в другом окне");
  expect(request).toHaveBeenCalledWith("master-ai:voice:s", { ifAvailable: true }, expect.any(Function));
  expect(audio.getUserMedia).not.toHaveBeenCalled();
  locked = false;
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  expect(locked).toBe(true);
  await act(async () => { fireEvent.click(button("Пауза")); });
  expect(locked).toBe(false);
});

it("при потере одного входа оставляет обе очереди и рабочий поток, восстанавливает устройство при появлении", async () => {
  const a = fakeStream(), b = fakeStream("b");
  audio.getUserMedia.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream).mockResolvedValueOnce(fakeStream("b").stream);
  let resolve!: (value: typeof noise) => void;
  const wait = new Promise<typeof noise>((done) => { resolve = done; });
  vi.mocked(liveApi.recognize).mockReturnValueOnce(wait).mockReturnValueOnce(wait).mockResolvedValue(noise);
  const view = await setup(true);
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  act(() => {
    audio.talk();
    audio.talk(1);
    audio.talk(1, 80);
    b.track.onended?.();
    audio.talk(0, 80);
  });
  expect(a.track.stop).not.toHaveBeenCalled();
  fireEvent.click(button("Микрофон потерян"));
  expect(screen.getByText(/Микрофон отключён/)).toBeVisible();
  expect(vi.mocked(liveApi.recognize).mock.calls.every((args) => !args[5].aborted)).toBe(true);
  view.rerender(<LiveMode {...props} playerView />);
  expect(screen.getByLabelText("Сбой записи")).toBeVisible();
  expect(screen.queryByText(/Микрофон отключён|127.0.0.1|Игроки/)).toBeNull();
  await act(async () => { resolve(noise); });
  expect(vi.mocked(liveApi.recognize).mock.calls.map((args) => args[1]).sort()).toEqual(["gm", "gm", "table", "table"]);
  await act(async () => { audio.media.dispatchEvent(new Event("devicechange")); });
  expect(screen.queryByLabelText("Сбой записи")).toBeNull();
  expect(audio.getUserMedia).toHaveBeenCalledTimes(3);
  await act(async () => { audio.talk(2); });
  expect(vi.mocked(liveApi.recognize).mock.calls.at(-1)?.[1]).toBe("table");
});

it("передаёт плееру границы общей речи, включая паузу в середине фразы", async () => {
  audio.getUserMedia.mockResolvedValueOnce(fakeStream().stream).mockResolvedValueOnce(fakeStream("b").stream);
  vi.mocked(liveApi.recognize).mockResolvedValue(noise);
  await setup(true);
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  const speaking = vi.fn();
  const disconnect = musicScene.connectSpeech(speaking);
  try {
    await act(async () => {
      audio.talk(0, 0, 0, 45);
      audio.talk(1, 0, 0, 45);
      audio.talk(0, 0, 45);
    });
    expect(speaking.mock.calls).toEqual([[true]]);
    await act(async () => { audio.talk(1, 0, 45); audio.talk(0, 80, 0, 45); });
    fireEvent.click(button("Пауза"));
    expect(speaking.mock.calls).toEqual([[true], [false], [true], [false]]);
  } finally { disconnect(); }
});

it("подхватывает необработанную речь только при запуске и показывает пропуски даже при idle", async () => {
  const at = new Date().toISOString();
  const line = { id: "m", sessionId: "s", source: "table", startedAt: at, endedAt: at, text: "Кто там?", speaker: null, relevant: null };
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [line] }));
  vi.mocked(liveApi.analyze).mockResolvedValue(LiveAnalysisSchema.parse({
    status: "idle", scene: {}, utterances: [{ ...line, missed: true, relevant: false }],
  }));
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  await setup();
  expect(liveApi.analyze).not.toHaveBeenCalled();
  fireEvent.click(button("Начать слушать"));
  await waitFor(() => expect(liveApi.analyze).toHaveBeenCalledWith("s", false, expect.any(AbortSignal)));
  fireEvent.click(button("Слушаю"));
  fireEvent.click(button("Вся расшифровка"));
  expect(await screen.findByText("Не анализировалось")).toBeVisible();
  expect(screen.queryByText("Вне игры")).toBeNull();
  expect(screen.queryByText(/Последний ответ/)).toBeNull();
});

it("показывает задержку от конца последней разобранной фразы, даёт отключить подсказки, шкала не обновляет панель стола", async () => {
  const at = new Date().toISOString();
  const line = { id: "m", sessionId: "s", source: "table", startedAt: at, text: "Кто там?", speaker: null, relevant: true };
  const table = vi.spyOn(panel, "TablePanel");
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  vi.mocked(liveApi.analyze).mockImplementation(async () => LiveAnalysisSchema.parse({
    status: "done", scene: {}, utterances: [
      { ...line, endedAt: new Date(Date.now() - 7000).toISOString() },
      { ...line, id: "old", endedAt: new Date(Date.now() - 10_000).toISOString() },
      { ...line, id: "skipped", endedAt: at, missed: true },
    ],
  }));
  try {
    await setup();
    fireEvent.click(button("Начать слушать"));
    await screen.findByText("Слушаю");
    fireEvent.click(button("Слушаю"));
    fireEvent.click(button("Подсказать сейчас"));
    await waitFor(() => expect(liveApi.analyze).toHaveBeenCalled());
    fireEvent.click(button("Слушаю"));
    expect(await screen.findByText(/ответ через 7 с после фразы/)).toBeVisible();
    const before = table.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    act(() => { audio.talk(0, 0, 0, 40); });
    expect(Number(screen.getByLabelText("Уровень — Мастер").getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    expect(table.mock.calls.length).toBe(before);
    fireEvent.click(button("Микрофоны и модель"));
    fireEvent.click(screen.getByLabelText("Показывать подсказки"));
    await waitFor(() => expect(liveApi.settings).toHaveBeenCalledWith("s", expect.objectContaining({ hints: false })));
    expect(await screen.findByText(/Помощник молчит/)).toBeVisible();
  } finally { table.mockRestore(); }
});

it("при ответе cleared удаляет старый текст и использует новое поколение после запуска", async () => {
  const state = LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [] });
  vi.mocked(liveApi.state).mockResolvedValueOnce(state).mockResolvedValue({ ...state, epoch: 1 });
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  vi.mocked(liveApi.recognize).mockResolvedValueOnce({ ...noise, skipped: "cleared" }).mockResolvedValue(noise);
  await setup();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => { audio.talk(); });
  expect(screen.getByText(/Расшифровку удалили/)).toBeVisible();
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => { audio.talk(1); });
  expect(vi.mocked(liveApi.recognize).mock.calls.map((args) => args[6].epoch)).toEqual([0, 1]);
});
