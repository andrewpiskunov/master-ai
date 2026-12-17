import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AUDIO_SCENES, AudioTagsSchema, LiveSceneSchema, type AudioScene, type AudioSuggestion, type AudioTrack, type Document } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { api } from "../../api/client.js";
import { AudioPlayer } from "./AudioPlayer.js";
import { CardMusic } from "./CardMusic.js";
import { TrackPicker } from "./TrackPicker.js";
import { MusicPage } from "./MusicPage.js";
import { musicScene } from "./music-scene.js";
import { TestBroadcastChannel } from "../play/player-screen.test-utils.js";

function track(title: string, scene: AudioScene): AudioTrack {
  return {
    id: crypto.randomUUID(), title, artist: null, album: null, kind: "music", source: "file",
    tags: AudioTagsSchema.parse({ scenes: [scene] }), tagsConfirmed: true, createdAt: "", updatedAt: "",
    size: null, attribution: null, sourceUrl: null, externalId: null, durationMs: 10000, loudness: -24, mimeType: "audio/wav",
  };
}

const tavern = track("Кружка", "tavern");
const battle = track("Battle Theme", "combat");
const road = track("Странствие", "travel");
const card: Document = { campaignId: "c", id: "d", type: "location", title: "Кабак", fields: {},
  contentJson: { type: "doc", content: [] }, createdAt: "", updatedAt: "", status: null };
const pin = { trackId: tavern.id, campaignId: "c", id: "l", relation: "pinned" as const, documentId: card.id };
const music = { enabled: true, voiceActive: false, saving: false, toggle: vi.fn() };
const props = { campaignId: "c", sessionId: "s", music, documents: [card], combat: false };
function result(scene: AudioScene, moment: AudioSuggestion["scene"]["moment"] = scene === "combat" ? "combat_start" : "scene_change"): AudioSuggestion {
  return { scene: { scene, moment,
    reason: "Секрет мастера", energy: 3, moods: [] }, tracks: [] };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(audioApi, "list").mockResolvedValue([road, battle, tavern]);
  vi.spyOn(audioApi, "links").mockResolvedValue([]);
  vi.spyOn(audioApi, "hidden").mockResolvedValue({ count: 0 });
  vi.spyOn(audioApi, "trackLinks").mockResolvedValue([]);
  vi.spyOn(api, "listCampaigns").mockResolvedValue([]);
  vi.spyOn(audioApi, "suggest").mockResolvedValue(result("tavern"));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const current = () => document.querySelector(".audio-controls .audio-name");
function playerTools() {
  const button = screen.getByRole("button", { name: "Управление музыкой" });
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
  return within(screen.getByRole("dialog", { name: "Управление музыкой" }));
}
function choose(value: AudioScene) {
  fireEvent.click(playerTools().getByLabelText("Сейчас"));
  fireEvent.click(screen.getByRole("option", { name: AUDIO_SCENES[value] }));
}
// Мастер включает «Авто»: так подбор начинается сам, не дожидаясь событий за столом.
function turnOn(extra: Partial<Parameters<typeof AudioPlayer>[0]> = {}, page = (player: ReactNode) => player) {
  const view = render(<>{page(<AudioPlayer {...props} {...extra} music={{ ...music, enabled: false }} />)}</>);
  view.rerender(<>{page(<AudioPlayer {...props} {...extra} />)}</>);
  return { ...view, rerender: (node: ReactNode) => view.rerender(<>{node}</>) };
}
const delayed = "Сцена сменилась, музыка — чуть позже";

it.each(["file", "bundle"] as const)("по прогнозу меняет фон из %s, при исправлении речи возвращает трек и не перебивает ручной выбор", async (source) => {
  vi.mocked(audioApi.list).mockResolvedValue([road, battle, tavern].map((t) => ({ ...t, source })));
  turnOn();
  await tick();
  const scene = LiveSceneSchema.parse({ scene: "combat", moods: ["tense"] });
  const predict = () => {
    let revert: (() => void) | undefined;
    act(() => { revert = musicScene.preview(scene, "combat_start"); });
    expect(current()).toHaveTextContent("Battle Theme");
    return () => { act(() => { revert?.(); }); };
  };
  expect(current()).toHaveTextContent("Кружка");
  const restore = predict();
  restore();
  expect(current()).toHaveTextContent("Кружка");
  const stale = predict();
  choose("travel");
  expect(current()).toHaveTextContent("Странствие");
  stale();
  expect(current()).toHaveTextContent("Странствие");
});

it("после подтверждения прогноза трек не перезапускается, пауза сохраняется", async () => {
  turnOn();
  await tick();
  const scene = LiveSceneSchema.parse({ scene: "combat" });
  act(() => { musicScene.preview(scene, "combat_start"); });
  const calls = vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length;
  expect(current()).toHaveTextContent("Battle Theme");
  act(() => musicScene.send(scene, "combat_start", "table"));
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(calls);
  fireEvent.click(screen.getByRole("button", { name: "Пауза" }));
  act(() => { musicScene.preview(LiveSceneSchema.parse({ scene: "travel" }), "scene_change"); });
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(calls);
  expect(current()).toHaveTextContent("Battle Theme");
});

it("предлагает звуки по месту и сохраняет последний переход до загрузки фонотеки", async () => {
  const forest = { ...track("Птицы", "travel"), kind: "ambient" as const };
  forest.tags.moods = ["calm"];
  const hearth = { ...track("Костёр (Fireplace)", "tavern"), kind: "ambient" as const };
  let ready!: () => void;
  vi.mocked(audioApi.list).mockImplementation(() => new Promise((resolve) => {
    ready = () => resolve([road, tavern, forest, hearth]);
  }));
  vi.mocked(audioApi.suggest).mockResolvedValue(result("travel"));
  const panel = document.createElement("div");
  render(<AudioPlayer {...props} panel={panel} />);
  await act(async () => {
    musicScene.send(LiveSceneSchema.parse({ scene: "tavern", moods: ["calm"] }), "scene_change", "table");
  });
  await act(async () => ready());
  expect(current()).toHaveTextContent("Кружка");
  expect(panel).toHaveTextContent("Костёр");
  expect(panel).not.toHaveTextContent("Птицы");
  expect(audioApi.suggest).not.toHaveBeenCalled();
});

it("в бою сохраняет доступ к фону последнего места, но не предлагает его чужую музыку и эффекты", async () => {
  const hearth = { ...track("Костёр", "tavern"), kind: "ambient" as const };
  const mugs = { ...track("Звон кружек", "tavern"), kind: "effect" as const };
  const cry = { ...track("Клич", "combat"), kind: "effect" as const };
  const cave = { ...track("Эхо пещеры", "dungeon"), kind: "ambient" as const };
  const panel = document.createElement("div");
  vi.mocked(audioApi.list).mockResolvedValue([tavern, battle, road, hearth, mugs, cry, cave]);
  turnOn({ panel });
  await tick();
  expect(panel).toHaveTextContent("Костёр");
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "combat" }), "combat_start", "table"));
  await tick();
  expect(panel).toHaveTextContent("Костёр");
  expect(panel).toHaveTextContent("Клич");
  expect(panel).not.toHaveTextContent("Звон кружек");
  expect(panel).not.toHaveTextContent("Эхо пещеры");
  const controls = within(panel);
  expect(controls.queryByRole("button", { name: "Кружка" })).toBeNull();
  expect(controls.getByRole("button", { name: "Костёр" })).toHaveAttribute("aria-pressed", "false");
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "travel" }), "combat_end", "table"));
  await tick();
  expect(panel).not.toHaveTextContent("Костёр");
  expect(panel).not.toHaveTextContent("Клич");
});

it("учитывает конкретные звуки даже без перехода музыки, скрывает их от игроков и не включает сам", async () => {
  const rain = { ...track("Дождь (Loop)", "travel"), kind: "ambient" as const };
  const gong = { ...track("Гонг", "ritual"), kind: "effect" as const };
  const marsh = { ...track("Болото", "exploration"), kind: "ambient" as const };
  const discovery = track("Холодный свет", "exploration");
  vi.mocked(audioApi.list).mockResolvedValue([discovery, rain, gong, marsh]);
  const panel = document.createElement("div");
  const describe = (text: string, playerView = false) => <AudioPlayer {...props} panel={panel} playerView={playerView}
    music={{ ...music, heard: { id: text, text } }} />;
  const view = render(describe("Над долиной открывается ледяной замок"));
  await tick();
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "exploration" }), "scene_change", "table"));
  await tick();
  expect(panel).not.toHaveTextContent("Болото");
  const calls = vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length;
  view.rerender(describe("Сквозь шум дождя слышны удары гонга"));
  expect(panel).toHaveTextContent("Дождь");
  expect(panel).toHaveTextContent("Гонг");
  expect(panel).not.toHaveTextContent("Болото");
  view.rerender(describe("Дождь прекратился."));
  expect(panel).not.toHaveTextContent("Дождь");
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(calls);
  view.rerender(describe("Если услышите гонг?", true));
  expect(panel).toBeEmptyDOMElement();
  view.rerender(describe("Если услышите гонг?"));
  expect(panel).not.toHaveTextContent("Гонг");
  view.rerender(describe("Вы оказываетесь посреди болота"));
  expect(panel).toHaveTextContent("Болото");
});

it("предлагает эффект по названию при выключенной автоматике", async () => {
  const bell = { ...track("Колокол", "city"), kind: "effect" as const };
  vi.mocked(audioApi.list).mockResolvedValue([bell]);
  const panel = document.createElement("div");
  render(<AudioPlayer {...props} panel={panel} music={{ ...music, enabled: false,
    heard: { id: "n", text: "Раздался звон колокола" } }} />);
  await tick();
  expect(panel).toHaveTextContent("Колокол");
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
});

it("при открытии сессии молчит, пока за столом ничего не произошло, недавнюю сцену продолжает", async () => {
  const view = render(<AudioPlayer {...props} />);
  await tick(5000);
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  expect(audioApi.suggest).not.toHaveBeenCalled();
  view.rerender(<AudioPlayer {...props} eventId="дорога" />);
  await tick();
  expect(current()).toHaveTextContent("Кружка");
  view.unmount();
  const last = LiveSceneSchema.parse({ scene: "travel", lastSignal: { key: "travel", id: "road", at: new Date().toISOString() } });
  render(<AudioPlayer {...props} music={{ ...music, last }} />);
  await tick();
  expect(current()).toHaveTextContent("Странствие");
  expect(audioApi.suggest).toHaveBeenCalledOnce();
});

it("после перезагрузки помнит завершение боя при оставшихся в трекере участниках", async () => {
  const end = track("Прощание", "finale");
  end.tags.moods = ["sad"];
  vi.mocked(audioApi.list).mockResolvedValue([battle, end]);
  const saved = LiveSceneSchema.parse({ scene: "finale", moods: ["sad"],
    lastSignal: { key: "loss", id: "last", at: new Date().toISOString() } });
  const resume = { ...props, music: { ...music, resume: saved } };
  const view = render(<AudioPlayer {...resume} combat />);
  await tick();
  expect(current()).toHaveTextContent("Прощание");
  view.rerender(<AudioPlayer {...resume} />);
  await tick();
  expect(current()).toHaveTextContent("Прощание");
  view.rerender(<AudioPlayer {...resume} combat />);
  await tick();
  expect(current()).toHaveTextContent("Battle Theme");
});

it("по трекеру сразу начинает бой и сразу возвращается в таверну без второго запроса", async () => {
  const view = turnOn();
  await tick();
  expect(current()).toHaveTextContent("Кружка");
  view.rerender(<AudioPlayer {...props} combat />);
  expect(playerTools().getByText("Бой начался → Battle Theme")).toBeVisible();
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("combat");
  view.rerender(<AudioPlayer {...props} combat={false} />);
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("tavern");
  expect(current()).toHaveTextContent("Кружка");
  expect(screen.getByText("Таверна → Кружка")).toBeVisible();
  expect(screen.queryByText(delayed)).toBeNull();
  expect(audioApi.suggest).toHaveBeenCalledOnce();
});

it("если прежняя сцена неизвестна, после завершения в трекере сразу применяет ответ модели", async () => {
  const view = render(<AudioPlayer {...props} combat />);
  await tick();
  expect(current()).toHaveTextContent("Battle Theme");
  expect(audioApi.suggest).not.toHaveBeenCalled();
  view.rerender(<AudioPlayer {...props} combat={false} />);
  await tick();
  expect(current()).toHaveTextContent("Кружка");
  expect(audioApi.suggest).toHaveBeenCalledOnce();
});

it("после очистки трекера отклоняет старый бой и выбирает дорогу на следующем ходе чата", async () => {
  vi.mocked(audioApi.suggest).mockResolvedValueOnce(result("combat", null)).mockResolvedValueOnce(result("travel", null));
  const view = render(<AudioPlayer {...props} combat />);
  await tick();
  expect(current()).toHaveTextContent("Battle Theme");
  view.rerender(<AudioPlayer {...props} />);
  await tick();
  expect(audioApi.suggest).toHaveBeenLastCalledWith("c", "s", [battle.id], "combat", false);
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("");
  expect(screen.getByLabelText("Воспроизвести")).toBeEnabled();
  expect(current()).not.toHaveTextContent("Battle Theme");
  view.rerender(<AudioPlayer {...props} eventId="дорога" />);
  await tick();
  expect(audioApi.suggest).toHaveBeenLastCalledWith("c", "s", [battle.id], null, false);
  expect(current()).toHaveTextContent("Странствие");
  expect(screen.getByLabelText("Пауза")).toBeEnabled();
});

it("при сбое после боя останавливает боевую тему и учитывает паузу после ошибки", async () => {
  vi.mocked(audioApi.suggest).mockRejectedValueOnce(Error()).mockResolvedValueOnce(result("travel", null));
  const view = render(<AudioPlayer {...props} combat />);
  await tick();
  view.rerender(<AudioPlayer {...props} />);
  await tick();
  expect(screen.getByLabelText("Воспроизвести")).toBeEnabled();
  expect(screen.getByText(/Не удалось определить сцену/)).toBeVisible();
  view.rerender(<AudioPlayer {...props} eventId="дорога" />);
  await tick(119_999);
  expect(audioApi.suggest).toHaveBeenCalledOnce();
  await tick(1);
  expect(current()).toHaveTextContent("Странствие");
});

it.each([null, "scene_change", "combat_end"] as const)("выходит из боя по чату с moment=%s и показывает ожидание до смены трека", async (moment) => {
  const view = turnOn();
  await tick();
  vi.mocked(audioApi.suggest).mockResolvedValueOnce(result("combat")).mockResolvedValueOnce(result("travel", moment));
  view.rerender(<AudioPlayer {...props} eventId="нападение" />);
  await tick(120);
  expect(current()).toHaveTextContent("Battle Theme");
  expect(playerTools().getByText("Бой начался → Battle Theme")).toBeVisible();
  view.rerender(<AudioPlayer {...props} eventId="дорога" />);
  await tick(120);
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("travel");
  const header = screen.getByRole("button", { name: "Управление музыкой" });
  expect(header).toHaveTextContent("Скоро сменится");
  expect(header).not.toHaveTextContent(delayed);
  expect(playerTools().getByText(delayed)).toBeVisible();
  expect(screen.queryByText("Бой начался → Battle Theme")).toBeNull();
  await tick(89_879);
  expect(current()).toHaveTextContent("Battle Theme");
  await tick(1);
  expect(current()).toHaveTextContent("Странствие");
  expect(screen.getByText("Дорога → Странствие")).toBeVisible();
  expect(screen.queryByText(delayed)).toBeNull();
  expect(audioApi.suggest).toHaveBeenCalledTimes(3);
});

it("не показывает ожидание игрокам и снимает его при ручном выборе", async () => {
  const view = turnOn();
  await tick();
  vi.mocked(audioApi.suggest).mockResolvedValueOnce(result("travel"));
  view.rerender(<AudioPlayer {...props} eventId="дорога" />);
  await tick(20_000);
  expect(playerTools().getByText(delayed)).toBeVisible();
  view.rerender(<AudioPlayer {...props} eventId="дорога" playerView />);
  expect(screen.queryByText(delayed)).toBeNull();
  view.rerender(<AudioPlayer {...props} eventId="дорога" />);
  choose("combat");
  expect(screen.queryByText(delayed)).toBeNull();
  await tick(90_000);
  expect(current()).toHaveTextContent("Battle Theme");
});

it("при голосовом анализе без трекера остаётся в бою до двух одинаковых ответов подряд", async () => {
  render(<AudioPlayer {...props} music={{ ...music, voiceActive: true }} />);
  await tick();
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "combat" }), "combat_start"));
  await tick(90_000);
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "dungeon" }), "scene_change"));
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("combat");
  expect(current()).toHaveTextContent("Battle Theme");
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "travel" }), null));
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("combat");
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "travel" }), null));
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("travel");
  expect(current()).toHaveTextContent("Странствие");
});

it("голосовой combat_end подтверждает сцену сразу и ждёт 90 секунд с начала трека", async () => {
  render(<AudioPlayer {...props} music={{ ...music, voiceActive: true }} />);
  await tick();
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "combat" }), "combat_start"));
  act(() => musicScene.send(LiveSceneSchema.parse({ scene: "travel" }), "combat_end"));
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("travel");
  expect(playerTools().getByText(delayed)).toBeVisible();
  await tick(89_999);
  expect(current()).toHaveTextContent("Battle Theme");
  await tick(1);
  expect(current()).toHaveTextContent("Странствие");
  expect(screen.queryByText(delayed)).toBeNull();
});

it("опоздавший ответ из чата до начала боя не возвращает боевую тему после завершения", async () => {
  const view = turnOn();
  await tick();
  let finish!: (data: AudioSuggestion) => void;
  vi.mocked(audioApi.suggest).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  view.rerender(<AudioPlayer {...props} eventId="нападение" />);
  await tick(20_000);
  expect(audioApi.suggest).toHaveBeenCalledTimes(2);
  view.rerender(<AudioPlayer {...props} eventId="нападение" combat />);
  await tick(90_000);
  view.rerender(<AudioPlayer {...props} eventId="нападение" />);
  expect(current()).toHaveTextContent("Кружка");
  finish(result("combat"));
  await tick(90_000);
  expect(current()).toHaveTextContent("Кружка");
  expect(playerTools().getByLabelText("Сейчас")).toHaveValue("tavern");
});

it("объединяет одновременные события старого чата в локальную проверку и отменяет её при голосе", async () => {
  const view = turnOn();
  await tick();
  vi.mocked(audioApi.suggest).mockResolvedValue(result("combat"));
  const chat = (id: string, voiceActive = false) => view.rerender(
    <AudioPlayer {...props} eventId={id} music={{ ...music, voiceActive }} />);
  chat("a");
  await tick(60);
  chat("b");
  await tick(59);
  expect(audioApi.suggest).toHaveBeenCalledOnce();
  await tick(1);
  expect(audioApi.suggest).toHaveBeenLastCalledWith("c", "s", [tavern.id], "tavern", false);
  expect(current()).toHaveTextContent("Battle Theme");
  chat("c");
  await tick(119);
  chat("d");
  expect(audioApi.suggest).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(audioApi.suggest).toHaveBeenCalledTimes(3);
  chat("e");
  chat("e", true);
  chat("f", true);
  await tick(120_000);
  chat("f");
  await tick(20_000);
  expect(audioApi.suggest).toHaveBeenCalledTimes(3);
});

it.each(["scene", "pause", "selection", "off", "session"])("запоздавший ответ не меняет музыку после %s", async (action) => {
  const view = turnOn();
  await tick();
  await tick(90_000);
  let finish!: (data: AudioSuggestion) => void;
  vi.mocked(audioApi.suggest).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  view.rerender(<AudioPlayer {...props} eventId="new" />);
  expect(audioApi.suggest).toHaveBeenCalledTimes(2);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
  if (action === "scene") choose("travel");
  if (action === "pause") {
    fireEvent.click(screen.getByLabelText("Пауза"));
    fireEvent.click(screen.getByLabelText("Воспроизвести"));
  }
  if (action === "selection") {
    fireEvent.click(playerTools().getByLabelText("Выбрать трек"));
    fireEvent.click(screen.getByText("Странствие"));
  }
  if (action === "off") view.rerender(<AudioPlayer {...props} music={{ ...music, enabled: false }} />);
  if (action === "session") view.rerender(<AudioPlayer {...props} sessionId="next" />);
  finish(result("combat"));
  await tick(120_000);
  // В другой сессии ещё ничего не произошло, там музыка не начинается.
  if (action === "session") expect(current()).not.toHaveTextContent(/Battle Theme|Кружка/);
  else expect(current()).toHaveTextContent(["selection", "scene"].includes(action) ? "Странствие" : "Кружка");
});

it("ручная сцена действует сразу, возврат прежнего считается ручным выбором, секреты скрыты", async () => {
  const view = turnOn();
  await tick();
  choose("travel");
  expect(current()).toHaveTextContent("Странствие");
  fireEvent.click(screen.getByText("Вернуть прежний"));
  expect(current()).toHaveTextContent("Кружка");
  await tick(90_000);
  vi.mocked(audioApi.suggest).mockResolvedValue(result("travel", null));
  view.rerender(<AudioPlayer {...props} eventId="a" />);
  await tick();
  expect(current()).toHaveTextContent("Кружка");
  view.rerender(<AudioPlayer {...props} combat />);
  view.rerender(<AudioPlayer {...props} playerView combat />);
  expect(view.container.innerHTML).not.toMatch(/Кружка|Battle Theme|Кабак|Таверна|Бой|Секрет|Вернуть прежний/);
});

it("после ошибки ждёт две минуты, блокировку браузера показывает как подсказку и продолжает по кнопке", async () => {
  vi.mocked(audioApi.suggest).mockRejectedValueOnce(Error());
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
  const view = turnOn();
  await tick();
  expect(screen.getByText(/Не удалось определить сцену/)).toBeVisible();
  view.rerender(<AudioPlayer {...props} eventId="new" />);
  await tick(119_999);
  expect(audioApi.suggest).toHaveBeenCalledOnce();
  await tick(1);
  expect(screen.getByText(/Нажмите ▶/)).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByLabelText("Воспроизвести"));
  expect(screen.queryByText(/Нажмите ▶/)).toBeNull();
  expect(current()).toHaveTextContent("Кружка");
});

it("уточняет только описание, оставляет список при сбое и запоминает результат", async () => {
  let finish!: (hits: { id: string; reason: string }[]) => void;
  const search = vi.spyOn(audioApi, "search").mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  render(<MusicPage />);
  await tick();
  const field = screen.getByLabelText("Поиск трека");
  const type = (value: string) => fireEvent.change(field, { target: { value } });
  const enter = () => fireEvent.keyDown(field, { key: "Enter" });
  const hint = "Enter — подобрать точнее с ИИ";
  expect(screen.queryByText(hint)).toBeNull();
  type("battle");
  expect(screen.queryByText(hint)).toBeNull();
  enter();
  await tick(1500);
  type("драка в трактире");
  expect(field).toHaveAccessibleDescription(hint);
  await tick(1500);
  expect(search).not.toHaveBeenCalled();
  const local = screen.getAllByRole("listitem").map((row) => row.textContent);
  enter();
  expect(field).toHaveAccessibleDescription("Подбираю точнее с ИИ…");
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(local);
  finish([{ id: tavern.id, reason: "То самое веселье" }]);
  await tick();
  expect(field).not.toHaveAttribute("aria-describedby");
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("То самое веселье");
  type("абырвалг");
  search.mockRejectedValueOnce(Error());
  await tick(999);
  expect(search).toHaveBeenCalledOnce();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  await tick(1);
  expect(screen.getByText("Показаны похожие по меткам")).toBeVisible();
  expect(screen.queryByText(hint)).toBeNull();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  type("драка в трактире");
  enter();
  await tick();
  expect(search).toHaveBeenCalledTimes(2);
});

it("не предлагает ИИ в фильтре тем и не показывает запоздавший ответ для другого запроса", async () => {
  let finish!: (hits: { id: string; reason: string }[]) => void;
  const search = vi.spyOn(audioApi, "search").mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  turnOn();
  await tick();
  fireEvent.click(playerTools().getByLabelText("Выбрать трек"));
  const field = screen.getByLabelText("Поиск трека");
  fireEvent.change(field, { target: { value: "ночью по дороге" } });
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.change(field, { target: { value: "battle" } });
  finish([{ id: road.id, reason: "Ночная лесная дорога" }]);
  await tick();
  expect(screen.queryByText(/точнее с ИИ|Ночная лесная дорога/)).toBeNull();
  fireEvent.change(field, { target: { value: "ночью по дороге" } });
  expect(screen.getByText("Ночная лесная дорога")).toBeVisible();
  fireEvent.click(screen.getByText("Темы"));
  const themes = screen.getByLabelText("Поиск по карточке");
  fireEvent.change(themes, { target: { value: "чужая тема" } });
  fireEvent.keyDown(themes, { key: "Enter" });
  await tick(1500);
  expect(screen.queryByText(/точнее с ИИ/)).toBeNull();
  expect(search).toHaveBeenCalledOnce();
});

it("предлагает тему карточки при пустом поле, даёт послушать, сразу передаёт привязку плееру и снимает её", async () => {
  vi.mocked(audioApi.suggest).mockResolvedValue(result("travel"));
  const link = vi.spyOn(audioApi, "link").mockResolvedValue(pin);
  const unlink = vi.spyOn(audioApi, "unlink").mockResolvedValue({ deleted: true });
  const app = (shownCard?: string) => <><AudioPlayer {...props} shownCard={shownCard} /><CardMusic card={card} /></>;
  const view = turnOn({}, (player) => <>{player}<CardMusic card={card} /></>);
  await tick();
  fireEvent.click(screen.getByText("Добавить тему"));
  const modal = within(screen.getByRole("dialog"));
  expect(modal.getByLabelText("Поиск трека")).toHaveValue("");
  expect(modal.queryByText(/точнее с ИИ/)).toBeNull();
  expect(modal.getByText("Подходит к карточке «Кабак»")).toBeVisible();
  expect(modal.getByText("Остальные треки")).toBeVisible();
  expect(modal.getAllByLabelText(/Слушать/)[0]).toHaveAccessibleName("Слушать Кружка");
  fireEvent.click(modal.getByLabelText("Слушать Кружка"));
  expect(modal.getByLabelText("Прослушивание")).toHaveAttribute("src", audioApi.file(tavern.id));
  fireEvent.click(modal.getByLabelText("Выбрать Кружка"));
  await tick();
  expect(link).toHaveBeenCalledWith("c", tavern.id, "pinned", card.id);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(app(card.id));
  expect(current()).toHaveTextContent("Кружка");
  expect(playerTools().getByText("Тема «Кабак» → Кружка")).toBeVisible();
  expect(audioApi.suggest).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByLabelText("Действия с темой · Кружка"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Снять тему" }));
  await tick();
  expect(unlink).toHaveBeenCalledWith("c", pin.id);
  expect(screen.getByText(/Тема заиграет/)).toBeVisible();
});

it("закрепляет за карточкой и снимает связь в правке трека", async () => {
  vi.mocked(api.listCampaigns).mockResolvedValue([{ id: "c", name: "Порт", system: null, description: "", realism: "balanced",
    llmProvider: "cli", llmSettings: {}, createdAt: "" }]);
  vi.spyOn(api, "listCampaignDocuments").mockResolvedValue([card]);
  const link = vi.spyOn(audioApi, "link").mockResolvedValue(pin);
  const unlink = vi.spyOn(audioApi, "unlink").mockResolvedValue({ deleted: true });
  render(<MusicPage />);
  await tick();
  fireEvent.click(screen.getByLabelText("Действия · Кружка"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Изменить" }));
  await tick();
  fireEvent.click(screen.getByLabelText("Кампания для музыки"));
  fireEvent.click(screen.getByRole("option", { name: "Порт" }));
  await tick();
  fireEvent.click(screen.getByLabelText("Карточка для музыки"));
  fireEvent.click(screen.getByRole("option", { name: "Кабак · Локация" }));
  fireEvent.click(screen.getByText("Закрепить"));
  await tick();
  expect(link).toHaveBeenCalledWith("c", tavern.id, "pinned", card.id);
  expect(screen.getByText("Порт · Кабак")).toBeVisible();
  fireEvent.click(screen.getByText("Открепить"));
  await tick();
  expect(unlink).toHaveBeenCalledWith("c", pin.id);
});

it("подхватывает новую тему в другой вкладке, пока карточка на экране игроков", async () => {
  vi.stubGlobal("BroadcastChannel", TestBroadcastChannel);
  vi.mocked(audioApi.suggest).mockResolvedValue(result("travel"));
  turnOn({ shownCard: card.id });
  await tick();
  expect(current()).toHaveTextContent("Странствие");
  vi.mocked(audioApi.links).mockResolvedValue([pin]);
  const channel = new TestBroadcastChannel("master-ai:audio-links");
  await act(async () => { channel.postMessage({ campaignId: "c", tab: "other" }); });
  expect(current()).toHaveTextContent("Кружка");
  expect(audioApi.suggest).toHaveBeenCalledOnce();
  channel.close();
});

it("передаёт для уточнения только разрешённые записи текущего вида и кампании", async () => {
  const effect = { ...battle, kind: "effect" as const };
  vi.mocked(audioApi.list).mockResolvedValue([tavern, road, effect]);
  vi.mocked(audioApi.links).mockResolvedValue([{ ...pin, documentId: null, relation: "excluded" }]);
  const search = vi.spyOn(audioApi, "search").mockResolvedValue([]);
  render(<AudioPlayer {...props} music={{ ...music, enabled: false }} />);
  await tick();
  const query = () => {
    const field = screen.getByRole("searchbox");
    fireEvent.change(field, { target: { value: "шумная схватка" } });
    fireEvent.keyDown(field, { key: "Enter" });
  };
  fireEvent.click(playerTools().getByLabelText("Выбрать трек"));
  query();
  await tick();
  expect(search).toHaveBeenCalledWith("шумная схватка", "c", [road.id]);
  fireEvent.click(screen.getByText("Закрыть"));
  fireEvent.click(playerTools().getByText("Все звуки"));
  query();
  await tick();
  expect(search).toHaveBeenLastCalledWith("шумная схватка", "c", [effect.id, road.id]);
  expect(audioApi.suggest).not.toHaveBeenCalled();
});

it("в игре показывает причины подбора, остальные треки и закрепление через меню", async () => {
  const onPlay = vi.fn();
  const link = vi.spyOn(audioApi, "link").mockResolvedValue(pin);
  render(<TrackPicker tracks={[road, tavern, battle]} documents={[card]} campaignId="c"
    links={[]} history={[]} playerView={false} onPlay={onPlay} onClose={vi.fn()}
    suggestion={{ ...result("tavern"), tracks: [{ track: tavern, score: 8, reason: "Весёлая музыка" }] }} />);
  expect(screen.getByRole("heading", { name: "Подходит к сцене «Таверна»" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Остальные треки" })).toBeVisible();
  const [first, ...others] = screen.getAllByRole("listitem");
  expect(first).toHaveTextContent("Весёлая музыка");
  expect(others).toHaveLength(2);
  expect(screen.getAllByText(tavern.title)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Связи · Кружка" }));
  fireEvent.click(screen.getByRole("button", { name: "Закрепить за карточкой" }));
  fireEvent.click(screen.getByRole("option", { name: card.title }));
  await tick();
  expect(link).toHaveBeenCalledWith("c", tavern.id, "pinned", card.id);
  expect(onPlay).not.toHaveBeenCalled();
});

it("не снимает прежнюю тему при ошибке добавления и объясняет частичную замену", async () => {
  vi.mocked(audioApi.links).mockResolvedValue([pin]);
  const link = vi.spyOn(audioApi, "link").mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ ...pin, trackId: road.id, id: "new" });
  const unlink = vi.spyOn(audioApi, "unlink").mockRejectedValueOnce(Error("offline"));
  render(<CardMusic card={card} />);
  await tick();
  fireEvent.click(screen.getByLabelText("Действия с темой · Кружка"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Сменить тему" }));
  expect(screen.getByLabelText("Выбрано Кружка")).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Выбрать Странствие"));
  await tick();
  expect(unlink).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toHaveTextContent("Нет связи с фонотекой");
  fireEvent.click(screen.getByLabelText("Выбрать Странствие"));
  await tick();
  expect(link).toHaveBeenLastCalledWith("c", road.id, "pinned", card.id);
  expect(unlink).toHaveBeenCalledWith("c", pin.id);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(/Новая тема добавлена.*Снять тему/);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});
it("предлагает звуки по смыслу, сохраняя место при новом действии", async () => {
  const rain = { ...track("Дождь", "travel"), kind: "ambient" as const };
  const sea = { ...track("Морские волны", "travel"), kind: "ambient" as const };
  vi.mocked(audioApi.list).mockResolvedValue([rain, sea, tavern]);
  const panel = document.createElement("div");
  render(<AudioPlayer {...props} panel={panel} music={{ ...music, heard: {
    id: "n", text: "Проходит допрос", details: { focus: "interrogation", weather: "rain", site: "port", danger: 2, important: false },
  } }} />);
  await tick();
  expect(panel).toHaveTextContent("Дождь");
  expect(panel).toHaveTextContent("Морские волны");
});

it("при открытии трекера не теряет уже начавшийся бой с боссом", async () => {
  const boss = { ...track("Кульминация", "combat"), tags: AudioTagsSchema.parse({
    scenes: ["finale", "combat"], moods: ["epic", "tense"], energy: 5 }) };
  vi.mocked(audioApi.list).mockResolvedValue([battle, boss]);
  const resume = LiveSceneSchema.parse({ scene: "combat", moods: ["epic", "dark"], energy: 5,
    lastSignal: { key: "boss", id: "a", at: new Date().toISOString() } });
  render(<AudioPlayer {...props} combat music={{ ...music, resume }} />);
  await tick();
  expect(current()).toHaveTextContent("Кульминация");
});
