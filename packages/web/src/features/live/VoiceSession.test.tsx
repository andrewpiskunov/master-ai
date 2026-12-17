import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { AudioTrackSchema, GameSystemSchema, LiveAnalysisSchema, LiveStateSchema, combatChanges, parseCombat, type LiveHint, type TableAction } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { audioApi } from "../../api/audio.js";
import { speechApi } from "../../api/speech.js";
import { systemsApi } from "../../api/systems.js";
import { ToastProvider } from "../../ui/toast.js";
import { Transcript } from "./LivePanel.js";
import { reviewApi } from "./TranscriptReviewApi.js";
import { PlaySession } from "../play/PlaySession.js";
import { musicScene } from "../audio/music-scene.js";
import { TestBroadcastChannel, fixtureChannelId } from "../play/player-screen.test-utils.js";
import { fakeAudio, fakeStream, resetAudio, savedSpeech } from "./capture/media.test-utils.js";
import { fakeSuggestions } from "../suggestions/suggestions.test-utils.js";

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
const result = LiveAnalysisSchema.parse({ status: "done", scene: {}, sceneChecked: true });
const secret: LiveHint = { id: "h", createdAt: at, moment: "check", title: "Секретная подсказка", check: "Атлетика",
  rule: { id: "r", title: "Захват", page: 30 }, outcomes: [] };
let offers: ReturnType<typeof fakeSuggestions>;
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
  offers = fakeSuggestions();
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

it("показывает мастеру последнюю реплику без записи, даёт сразу запросить разбор и проверить факт для журнала", async () => {
  const audio = fakeAudio();
  audio.getUserMedia.mockResolvedValue(a.stream);
  const line = { ...state.utterances[0], id: "speech", source: "gm" as const, relevant: null, text: "На пергаменте видна синяя печать." };
  vi.mocked(liveApi.recognize)
    .mockResolvedValueOnce({ utterance: line, skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: { ...line, id: "second", text: "Кто читает на эльфийском?" }, skipped: null, replacedIds: [] });
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: "recorded", role, content, createdAt: at }));
  vi.mocked(liveApi.analyze).mockResolvedValue(LiveAnalysisSchema.parse({ status: "done", scene: {} }));
  await play();
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  await act(async () => { audio.talk(); });
  const feed = document.querySelector<HTMLElement>(".game-conversation")!;
  expect(feed).toHaveTextContent(line.text);
  expect(api.addDocumentMessage).not.toHaveBeenCalled();
  click("Меню сессии");
  fireEvent.click(screen.getByText("Скрыть секреты от игроков"));
  expect(feed).not.toHaveTextContent(line.text);
  click("Меню сессии");
  fireEvent.click(screen.getByText("Показать секреты"));
  click("Разобрать сейчас");
  await waitFor(() => expect(liveApi.analyze).toHaveBeenCalledWith("s", true, expect.any(AbortSignal)));
  click("Записать реплику в журнал");
  const fact = screen.getByLabelText("Факт из речи");
  expect(fact).toHaveValue(line.text);
  const edited = "Герои нашли письмо с синей печатью";
  fireEvent.change(fact, { target: { value: edited } });
  await act(async () => { audio.talk(0, 80); });
  expect(fact).toHaveValue(edited);
  click("Сохранить факт");
  await waitFor(() => expect(api.addDocumentMessage).toHaveBeenCalledWith("s", "user", edited, true));
  expect(feed).toHaveTextContent(edited);
  expect(document.querySelector(".game-log-item")).toBeTruthy();
  expect(api.startAssistant).not.toHaveBeenCalled();
});

it("показывает журнал среди сообщений в порядке игры, прячет от игроков и обновляет после правки", async () => {
  await play();
  const feed = document.querySelector(".game-conversation")!;
  await waitFor(() => expect(feed).toHaveTextContent(/Тайное событие.*После события/));
  click("Изменить событие «Тайное событие»");
  fireEvent.change(screen.getByLabelText("Заголовок события"), { target: { value: "Потайной ход открыт" } });
  click("Сохранить заголовок");
  await waitFor(() => expect(feed).toHaveTextContent("Потайной ход открыт"));
  expect(feed).not.toHaveTextContent("Тайное событие");
  click("Меню сессии");
  fireEvent.click(screen.getByText("Скрыть секреты от игроков"));
  expect(feed).not.toHaveTextContent("Потайной ход открыт");
});

it("в ход героя D&D с нулём хитов предлагает спасбросок, запрашивает подтверждение и даёт отменить результат", async () => {
  const definition = GameSystemSchema.parse(JSON.parse(readFileSync("../server/systems/dnd5e/system.json", "utf8")));
  vi.mocked(api.getCampaign).mockResolvedValue({ id: "c", name: "Остров", description: "", system: null, systemId: "dnd5e",
    realism: "balanced", llmProvider: "cli", llmSettings: {}, createdAt: at });
  vi.mocked(systemsApi.definition).mockResolvedValue(definition);
  const combat = { systemId: "dnd5e", turnId: "a", combatants: [
    { id: "a", documentId: "p", name: "Астрид", side: "Герои", hp: 0, maxHp: 14, init: 8 },
  ] };
  vi.mocked(api.getDocument).mockResolvedValue({ ...session, fields: { combat } });
  vi.mocked(api.updateDocument).mockImplementation(async (_, patch) => ({ ...session, ...patch }));
  await play();
  const roll = await screen.findByLabelText("Спасбросок от смерти · результат d20");
  expect(screen.getByText(/Астрид · 0 хитов/)).toBeVisible();
  expect(screen.queryByText("Все погибли")).toBeNull();
  fireEvent.change(roll, { target: { value: "1" } });
  click("Проверить бросок");
  expect(await screen.findByText(/Спасброски от смерти · провалы 0 → 2/)).toBeVisible();
  expect(api.updateDocument).not.toHaveBeenCalled();
  click("Применить изменения");
  await screen.findByText("Отменить изменения");
  expect(vi.mocked(api.updateDocument).mock.calls[0][1].fields).toMatchObject({
    combat: { combatants: [{ tracks: { hp: { value: 0 }, death_failures: { value: 2 } } }] },
  });
  click("Отменить изменения");
  await waitFor(() => expect(api.updateDocument).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.updateDocument).mock.calls[1][1].fields).toMatchObject({
    combat: { combatants: [{ tracks: { death_failures: { value: 0 } } }] },
  });
  expect(api.startAssistant).not.toHaveBeenCalled();
});

it("из ручного события открывает инициативу в чате без микрофона и сохраняет во вкладке Бой", async () => {
  vi.mocked(api.getCampaign).mockResolvedValue({ id: "c", name: "Остров", description: "", system: null, systemId: "dnd5e",
    realism: "balanced", llmProvider: "cli", llmSettings: {}, createdAt: at });
  vi.mocked(systemsApi.definition).mockResolvedValue(GameSystemSchema.parse({ meta: { name: "D&D" }, core: "", turnOrder: { kind: "initiative" } }));
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: "new", role, content, createdAt: at }));
  vi.mocked(api.updateDocument).mockImplementation(async (_, patch) => ({ ...session, ...patch }));
  await play();
  click("Добавить событие");
  const form = screen.getByRole("dialog", { name: "Добавить событие" });
  fireEvent.change(within(form).getByRole("textbox"), { target: { value: "В комнату врываются два орка, завязалась схватка" } });
  fireEvent.submit(form.querySelector("form")!);
  const feed = within(document.querySelector<HTMLElement>(".game-conversation")!);
  const field = await feed.findByLabelText("Инициатива · Астрид");
  fireEvent.change(field, { target: { value: "18" } });
  expect(feed.getByLabelText("Количество · Орк")).toHaveValue(2);
  fireEvent.change(feed.getByLabelText("Инициатива · Орк"), { target: { value: "10" } });
  vi.mocked(api.updateDocument).mockRejectedValueOnce(new Error("Нет связи"));
  fireEvent.click(feed.getByRole("button", { name: "Добавить выбранных" }));
  await feed.findByText(/Состав не сохранён/);
  expect(feed.getByLabelText("Инициатива · Астрид")).toHaveValue(18);
  fireEvent.click(feed.getByRole("button", { name: "Добавить выбранных" }));
  await feed.findByText("Состав боя сохранён");
  expect(screen.getByRole("tab", { name: "Бой" })).toHaveAttribute("aria-selected", "true");
  const combat = vi.mocked(api.updateDocument).mock.calls.at(-1)?.[1].fields?.combat;
  expect(combat).toMatchObject({ combatants: [{ name: "Астрид", init: 18 }, { name: "Орк 1", init: 10 }, { name: "Орк 2", init: 10 }] });
  click("Отменить добавление");
  await waitFor(() => expect(vi.mocked(api.updateDocument).mock.calls.at(-1)?.[1].fields?.combat).toBeNull());
});

it("после развязки открывает проверку завершения боя и сохраняет участников до решения мастера", async () => {
  const fields = { combat: { combatants: [{ name: "Мира", hp: 12 }, { name: "Страж", hp: 0 }] } };
  vi.mocked(api.getDocument).mockResolvedValue({ ...session, fields });
  vi.mocked(api.getCampaign).mockResolvedValue({ id: "c", name: "Остров", description: "", system: null, systemId: null,
    realism: "balanced", llmProvider: "cli", llmSettings: {}, createdAt: at });
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: "new", role, content, createdAt: at }));
  await play();
  click("Добавить событие");
  const form = screen.getByRole("dialog", { name: "Добавить событие" });
  fireEvent.change(within(form).getByRole("textbox"), { target: { value: "Мы победили" } });
  fireEvent.submit(form.querySelector("form")!);
  fireEvent.click(await screen.findByRole("button", { name: "Проверить итог боя" }));
  await screen.findByText("Завершить бой?");
  expect(api.updateDocument).not.toHaveBeenCalled();
  click("Вернуться");
  expect(screen.getByText("Страж")).toBeVisible();
});

it("применяет предложение чатбота только после проверки, отмену запоминает и даёт вернуть", async () => {
  const fighter = { name: "Мира", id: "m", hp: 12, maxHp: 14, conditions: "Холодно" };
  const fields = { combat: { combatants: [fighter] } };
  vi.mocked(api.getDocument).mockResolvedValue({ ...session, fields });
  vi.mocked(api.getCampaign).mockResolvedValue({ id: "c", name: "Остров", description: "", system: null, systemId: null,
    realism: "balanced", llmProvider: "cli", llmSettings: {}, createdAt: at });
  vi.mocked(api.updateDocument).mockImplementation(async (_, patch) => ({ ...session, ...patch }));
  await play();
  const actions: TableAction[] = [{ kind: "track", target: "Мира", track: "hp", value: 7 }, { kind: "condition", target: "Мира", text: "Сбита с ног" }];
  offers.add({ kind: "combat", actions, changes: combatChanges(parseCombat(fields.combat), actions).changes }, { source: "chat" });
  vi.mocked(api.getDocumentConversation).mockResolvedValue([{
    id: "plan", role: "assistant", content: "После падения осталось семь хитов.", createdAt: at,
  }]);
  fireEvent.change(screen.getByLabelText("Сообщение ИИ-мастеру"), { target: { value: "Мира упала и потеряла пять хитов" } });
  click("Отправить");
  const proposal = await screen.findByRole("region", { name: /^Изменения боя/ });
  expect(proposal).toHaveTextContent(/Мира.*12 → 7/);
  expect(proposal).toHaveTextContent(/Холодно → Сбита с ног/);
  expect(api.updateDocument).not.toHaveBeenCalled();
  click("Применить изменения");
  await screen.findByText("Бой обновлён");
  expect(liveApi.accept).toHaveBeenCalledOnce();
  const saved = () => vi.mocked(api.updateDocument).mock.calls.at(-1)?.[1].fields?.combat;
  expect(saved()).toMatchObject({ combatants: [{ conditions: "Сбита с ног", tracks: { hp: { value: 7 } } }] });
  click("Меню сессии");
  fireEvent.click(screen.getByText("Скрыть секреты от игроков"));
  expect(screen.queryByText("Бой обновлён")).toBeNull();
  click("Меню сессии");
  fireEvent.click(screen.getByText("Показать секреты"));
  expect(screen.getByText("Бой обновлён")).toBeVisible();
  click("Отменить изменения");
  await waitFor(() => expect(saved()).toMatchObject({ combatants: [{ conditions: "Холодно", tracks: { hp: { value: 12 } } }] }));
  await screen.findByText(/Не нужно · Изменения боя/);
  expect(liveApi.decide).toHaveBeenCalledWith("s", offers.items[0].id, "dismissed");
  expect(screen.queryByRole("button", { name: "Применить изменения" })).toBeNull();
  click("Вернуть");
  expect(await screen.findByRole("button", { name: "Применить изменения" })).toBeVisible();
});

it("закрепляет карточку по подтверждённому предложению и сохраняет остальные поля при отмене", async () => {
  vi.mocked(api.getDocument).mockResolvedValue({ ...session, fields: { pins: ["other"] } });
  vi.mocked(api.updateDocument).mockImplementation(async (_, patch) => ({ ...session, ...patch }));
  offers.add({ kind: "pin", documentId: "p", title: "Астрид" }, { source: "chat" });
  await play();
  const pin = await screen.findByRole("region", { name: "Закрепить · Астрид" });
  expect(api.updateDocument).not.toHaveBeenCalled();
  fireEvent.click(within(pin).getByRole("button", { name: "Закрепить" }));
  const undo = await screen.findByRole("button", { name: "Открепить" });
  expect(vi.mocked(api.updateDocument).mock.calls[0][1].fields).toEqual({ pins: ["other", "p"] });
  fireEvent.click(undo);
  await waitFor(() => expect(api.updateDocument).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.updateDocument).mock.calls[1][1].fields).toEqual({ pins: ["other"] });
});

it.each([false, true])("предлагает ключевой кадр и запускает генерацию единожды, разрешение рисовать сразу — %s", async (auto) => {
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, settings: { ...state.settings, autoImages: auto } });
  const reveal = "Перед вами открывается огромная долина, над рекой парит замок из льда";
  // Сервер находит кадр, когда сохраняет запись.
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => {
    if (content === reveal) offers.add({ kind: "image", text: reveal }, { source: "journal" });
    return { id: crypto.randomUUID(), role, content, createdAt: at };
  });
  await play();
  const note = async (text: string) => {
    click("Добавить событие");
    const form = screen.getByRole("dialog", { name: "Добавить событие" });
    fireEvent.change(within(form).getByRole("textbox"), { target: { value: text } });
    await act(async () => { fireEvent.submit(form.querySelector("form")!); });
  };
  await note("Вы заходите в таверну");
  expect(screen.queryByText("Создать иллюстрацию")).toBeNull();
  await note(reveal);
  expect(await screen.findByLabelText("Описание иллюстрации")).toHaveValue(reveal);
  expect(liveApi.accept).not.toHaveBeenCalled();
  if (!auto) click("Создать иллюстрацию");
  expect(await screen.findByText("Создаю иллюстрацию…", undefined, { timeout: 3000 })).toBeVisible();
  expect(liveApi.accept).toHaveBeenCalledOnce();
  expect(liveApi.accept).toHaveBeenCalledWith("s", offers.items[0].id, auto ? { automatic: true } : { text: reveal });
  offers.set(offers.items[0].id, { result: { image: { state: "done", image: { id: "frame", name: "Вид долины", mimeType: "image/png" } } } });
  expect(await screen.findByText("Иллюстрация готова", undefined, { timeout: 3000 })).toBeVisible();
  expect(screen.getByRole("button", { name: "Открыть в галерее" })).toBeVisible();
  expect(liveApi.accept).toHaveBeenCalledOnce();
});

it.each(["вручную", "автоматически", "с правкой", "не нужно"])("дополняет описание кадра вслед за речью и рисует только после паузы · %s", async (mode) => {
  const audio = fakeAudio();
  audio.getUserMedia.mockResolvedValue(a.stream);
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, settings: { ...state.settings, autoImages: mode !== "вручную" } });
  vi.mocked(liveApi.analyze).mockImplementation(() => new Promise(() => {}));
  const description = ["Перед вами открывается огромный зал.", "А в центре возвышается", "Статуя древнего бога."];
  let heard = 0;
  // Сервер собирает части описания в одно предложение, пока мастер на него не ответил.
  vi.mocked(liveApi.recognize).mockImplementation(async () => {
    const index = heard++;
    const open = offers.items.find((item) => item.status === "new");
    const text = description.slice(0, heard).join(" ");
    if (open) offers.set(open.id, { data: { kind: "image", text } });
    else if (!offers.items.length) offers.add({ kind: "image", text });
    return { skipped: null, replacedIds: [], suggested: true, signal: index === 1 ? undefined : "reveal",
      utterance: { ...state.utterances[0], id: String(index), source: "gm" as const, text: description[index], relevant: null,
        startedAt: new Date(Date.parse(at) + index * 2000).toISOString(),
        endedAt: new Date(Date.parse(at) + index * 2000 + 1800).toISOString() } };
  });
  await play();
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  await act(async () => { audio.talk(); audio.talk(0, 80, 0, 40); });
  const field = screen.getByLabelText("Описание иллюстрации");
  if (mode === "автоматически") expect(screen.getByText(/Создам после паузы/)).toBeVisible();
  if (mode === "с правкой") fireEvent.change(field, { target: { value: "Пустой зал" } });
  if (mode === "не нужно") await act(async () => { click("Не нужно"); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
  expect(liveApi.accept).not.toHaveBeenCalled();
  await act(async () => { audio.talk(0, 80, 40); });
  await act(async () => { audio.talk(0, 160); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
  if (mode === "автоматически") {
    expect(liveApi.accept).toHaveBeenCalledOnce();
    expect(liveApi.accept).toHaveBeenCalledWith("s", offers.items[0].id, { automatic: true });
    expect(offers.items[0].data).toMatchObject({ text: description.join(" ") });
  } else {
    expect(liveApi.accept).not.toHaveBeenCalled();
    if (mode === "не нужно") expect(screen.queryByLabelText("Описание иллюстрации")).toBeNull();
    else expect(screen.getByLabelText("Описание иллюстрации")).toHaveValue(mode === "с правкой" ? "Пустой зал" : description.join(" "));
  }
});

it("использует распознанное по карточке место и игнорирует запоздалый исход боя в чате", async () => {
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, settings: { ...state.settings, music: true } });
  const music = vi.spyOn(musicScene, "send");
  onTestFinished(() => music.mockRestore());
  await play();
  vi.mocked(api.startAssistant).mockResolvedValueOnce({ started: true, table: { signal: "dungeon", documents: ["crypt"] } });
  vi.mocked(api.getDocumentConversation).mockResolvedValue([{
    id: "after", role: "assistant", createdAt: at, content: "Поздний ответ",
    meta: { log: { title: "Начался бой", important: true }, table: { stale: true } },
  }]);
  fireEvent.change(screen.getByLabelText("Сообщение ИИ-мастеру"), { target: { value: "Переходим в Зев" } });
  click("Отправить");
  await screen.findByText("Поздний ответ");
  expect(music).toHaveBeenCalledTimes(1);
  expect(music).toHaveBeenCalledWith(expect.objectContaining({ scene: "dungeon", documents: ["crypt"] }), "scene_change", "table");
});

// Сцена, на которой страницу закрыли минуту назад. С неё музыка и продолжается.
const onRoad = () => ({ ...state.scene, scene: "travel" as const, lastSignal: { key: "travel", id: "road", at: new Date(Date.now() - 60_000).toISOString() } });

const track = (id: string, scene: string, kind = "music") => AudioTrackSchema.parse({
  id, title: id, artist: null, album: null, kind, source: "file", externalId: null, sourceUrl: null,
  mimeType: "audio/wav", size: null, durationMs: null, loudness: null, attribution: null,
  tagsConfirmed: true, createdAt: at, updatedAt: at, tags: { scenes: [scene], moods: scene === "finale" ? ["sad"] : [] },
});

it.each(["речь", "чат"])("включает тему вошедшего NPC по найденной карточке без смены сцены и запроса к модели музыки — %s", async (source) => {
  const audio = fakeAudio();
  audio.getUserMedia.mockResolvedValue(a.stream);
  vi.mocked(api.listCampaignDocuments).mockResolvedValue([{ ...session, type: "npc", id: "p", title: "Багровый монах" }]);
  vi.spyOn(audioApi, "list").mockResolvedValue([track("В дороге", "travel"), track("Хорал", "ritual")]);
  vi.spyOn(audioApi, "links").mockResolvedValue([{ id: "link", documentId: "p", trackId: "Хорал", campaignId: "c", relation: "pinned" }]);
  vi.spyOn(audioApi, "suggest").mockResolvedValue({ scene: { scene: "travel", moods: [], reason: "дорога", energy: 2 }, tracks: [] });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  onTestFinished(() => { vi.restoreAllMocks(); });
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, scene: onRoad(), settings: { ...state.settings, hints: false, music: true } });
  const text = "Перед вами стоит Багровый монах.";
  await play();
  await screen.findByText("В дороге", { selector: ".audio-name" });
  if (source === "речь") {
    vi.mocked(liveApi.analyze).mockImplementation(() => new Promise(() => {}));
    vi.mocked(liveApi.recognize).mockResolvedValue({ skipped: null, replacedIds: [], documents: ["p"],
      utterance: { ...state.utterances[0], id: "monk", source: "gm", text, relevant: null } });
    click("Включить голос");
    fireEvent.click(screen.getByLabelText(/Все участники/));
    click("Начать слушать");
    await screen.findByText("Слушаю");
    await act(async () => audio.talk());
  } else {
    vi.mocked(api.startAssistant).mockResolvedValueOnce({ started: true, table: { documents: ["p"] } });
    fireEvent.change(screen.getByLabelText("Сообщение ИИ-мастеру"), { target: { value: text } });
    await act(async () => { click("Отправить"); });
  }
  expect(document.querySelector(".audio-name")).toHaveTextContent("Хорал");
  expect(document.querySelector(".game-conversation")).toHaveTextContent("Багровый монах");
  expect(audioApi.suggest).not.toHaveBeenCalled();
});

it("до ответа модели принимает финал из STT, показывает запись, трек и действия в чате", async () => {
  const audio = fakeAudio();
  audio.getUserMedia.mockResolvedValue(a.stream);
  vi.spyOn(audioApi, "list").mockResolvedValue([track("В дороге", "travel"), track("Реквием", "finale"),
    track("Элегия", "finale"), track("Колокол", "finale", "effect")]);
  vi.spyOn(audioApi, "links").mockResolvedValue([]);
  vi.spyOn(audioApi, "suggest").mockResolvedValue({ scene: { scene: "travel", moods: [], reason: "дорога", energy: 2 }, tracks: [] });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  onTestFinished(() => { vi.restoreAllMocks(); });
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, scene: onRoad(), settings: { ...state.settings, hints: false, music: true } });
  vi.mocked(liveApi.analyze).mockImplementation(() => new Promise(() => {}));
  vi.mocked(liveApi.recognize).mockResolvedValue({ skipped: null, replacedIds: [], signal: "loss",
    utterance: { ...state.utterances[0], id: "loss", source: "gm", text: "Все умерли", relevant: null },
    event: { sessionId: "s", id: "loss", at, title: "Все погибли", important: true } });
  await play();
  await screen.findByText("В дороге", { selector: ".audio-name" });
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  await act(async () => audio.talk());
  const feed = document.querySelector<HTMLElement>(".game-conversation")!;
  expect(feed).toHaveTextContent("Все погибли");
  expect(feed).toHaveTextContent(/Музыка.*Реквием/);
  expect(document.querySelector(".audio-name")).toHaveTextContent("Реквием");
  expect(within(feed).getByRole("button", { name: /Колокол/ })).toBeVisible();
  fireEvent.click(within(feed).getByRole("button", { name: /Элегия/ }));
  expect(document.querySelector(".audio-name")).toHaveTextContent("Элегия");
  fireEvent.click(within(feed).getByRole("button", { name: /Вернуть/ }));
  expect(document.querySelector(".audio-name")).toHaveTextContent("В дороге");
  expect(document.querySelectorAll(".game-log-item")).toHaveLength(3);
});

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
  vi.mocked(liveApi.analyze).mockImplementation(async () => {
    offers.add({ kind: "check", hint: secret });
    return { ...result, suggested: 1 };
  });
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
  const card = within(await screen.findByRole("article", { name: "Проверка · Секретная подсказка" }));
  expect(input).toHaveFocus();
  click("Захват · с. 30");
  await screen.findByText("Текст правила");
  expect(systemsApi.rule).toHaveBeenCalledWith("sys", "r");
  vi.mocked(api.addDocumentMessage).mockImplementation(async (_, role, content) => ({ id: content, role, content, createdAt: at }));
  vi.mocked(api.updateMessageMeta).mockImplementation(async (id, meta) => ({ id, role: "user", content: id, meta, createdAt: at }));
  fireEvent.click(card.getByRole("button", { name: "В чат" }));
  await screen.findByText("Добавлено в чат");
  expect(container.querySelector(".game-feed")).toHaveTextContent("Секретная подсказка");
  click("В журнал");
  await waitFor(() => expect(container.querySelector(".game-log")).toHaveTextContent("Секретная подсказка"));
  expect(await screen.findByText("Проверка · Секретная подсказка")).toBeVisible();
  expect(liveApi.accept).toHaveBeenCalledOnce();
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
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, settings: { ...state.settings, music: false } });
  offers.add({ kind: "check", hint: secret });
  await play();
  const onScene = vi.fn();
  const disconnect = musicScene.connect(onScene);
  try {
    click("Включить голос");
    fireEvent.click(screen.getByLabelText(/Все участники/));
    click("Начать слушать");
    await screen.findByText("Слушаю");
    click("Слушаю"); click("Подсказать сейчас");
    await waitFor(() => expect(liveApi.analyze).toHaveBeenCalledOnce());
    expect(onScene).not.toHaveBeenCalled();
    click("Управление музыкой");
    const control = screen.getByRole("button", { name: "Авто" });
    expect(screen.queryByText("Музыка сама")).toBeNull();
    fireEvent.click(control);
    await waitFor(() => expect(control).toHaveAttribute("aria-pressed", "true"));
    fireEvent.keyDown(window, { key: "Escape" });
    vi.mocked(liveApi.analyze).mockResolvedValueOnce({ ...result, sceneChecked: false });
    click("Слушаю");
    await act(async () => { click("Подсказать сейчас"); });
    expect(onScene).not.toHaveBeenCalled();
    vi.mocked(liveApi.analyze).mockResolvedValueOnce({ ...result, scene: { ...result.scene, scene: "city" } });
    click("Слушаю");
    await act(async () => { click("Подсказать сейчас"); });
    expect(onScene).not.toHaveBeenCalled();
    vi.mocked(liveApi.analyze).mockResolvedValueOnce({ ...result, moment: "combat_end",
      events: [{ id: "new", at, sessionId: "s", title: "Герои победили", important: true }],
      scene: { ...result.scene, scene: "finale", lastSignal: { id: "new", key: "victory", at } } });
    click("Слушаю"); click("Подсказать сейчас");
    await waitFor(() => expect(onScene).toHaveBeenCalledWith(expect.objectContaining({ scene: "finale", moods: ["heroic", "joyful"] }), "combat_end", "table"));
    expect(liveApi.settings).toHaveBeenCalledWith("s", { ...state.settings, music: true });
    click("Не нужно");
    expect(await screen.findByText(/Не нужно · Проверка/)).toBeVisible();
    expect(screen.queryByRole("article", { name: /Секретная подсказка/ })).toBeNull();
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
  offers.add({ kind: "check", hint: secret });
  const view = await play();
  click("Включить голос");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  click("Начать слушать");
  await screen.findByText("Слушаю");
  await screen.findByRole("article", { name: "Проверка · Секретная подсказка" });
  const channel = TestBroadcastChannel.instances.find((c) => c.name === "master-ai:voice-clear:s")!;
  vi.mocked(liveApi.state).mockResolvedValue({ ...state, utterances: [], epoch: 1 });
  // Вместе с расшифровкой сервер забывает и нерешённые предложения по речи.
  offers.items = [];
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
