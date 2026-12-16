import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AudioTagsSchema, type AudioScene, type AudioSuggestion, type AudioTrack, type Document } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { api } from "../../api/client.js";
import { AudioPlayer } from "./AudioPlayer.js";
import { CardMusic } from "./CardMusic.js";
import { MusicPage } from "./MusicPage.js";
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
const props = { campaignId: "c", sessionId: "s", music, documents: [card] };
function result(scene: AudioScene): AudioSuggestion {
  return { scene: { scene, moment: scene === "combat" ? "combat_start" : "scene_change",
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
const choose = (value: string) => fireEvent.change(screen.getByLabelText("Сейчас"), { target: { value } });

it("начинает сразу, берёт бой из трекера без ИИ, возвращается в таверну через 90 с без второго запроса", async () => {
  const view = render(<AudioPlayer {...props} />);
  await tick();
  expect(current()).toHaveTextContent("Кружка");
  view.rerender(<AudioPlayer {...props} combat />);
  expect(screen.getByText("Бой начался → Battle Theme")).toBeVisible();
  expect(screen.getByLabelText("Сейчас")).toHaveValue("combat");
  view.rerender(<AudioPlayer {...props} combat={false} />);
  expect(screen.getByLabelText("Сейчас")).toHaveValue("tavern");
  await tick(89_999);
  expect(current()).toHaveTextContent("Battle Theme");
  await tick(1);
  expect(current()).toHaveTextContent("Кружка");
  expect(audioApi.suggest).toHaveBeenCalledOnce();
});

it("при входе в бой берёт только боевую музыку и запрашивает неизвестную сцену при выходе", async () => {
  const view = render(<AudioPlayer {...props} combat />);
  await tick();
  expect(current()).toHaveTextContent("Battle Theme");
  expect(audioApi.suggest).not.toHaveBeenCalled();
  await tick(91_000);
  view.rerender(<AudioPlayer {...props} combat={false} />);
  await tick();
  expect(current()).toHaveTextContent("Кружка");
  expect(audioApi.suggest).toHaveBeenCalledOnce();
});

it("объединяет новые события чата за минуту, передаёт прежнюю сцену и не опрашивает при голосе", async () => {
  const view = render(<AudioPlayer {...props} />);
  await tick();
  vi.mocked(audioApi.suggest).mockResolvedValue(result("combat"));
  const chat = (id: string, voiceActive = false) => view.rerender(
    <AudioPlayer {...props} eventId={id} music={{ ...music, voiceActive }} />);
  chat("a");
  await tick(35_000);
  chat("b");
  await tick(24_999);
  expect(audioApi.suggest).toHaveBeenCalledOnce();
  await tick(1);
  expect(audioApi.suggest).toHaveBeenLastCalledWith("c", "s", [tavern.id], "tavern");
  expect(current()).toHaveTextContent("Battle Theme");
  chat("b");
  await tick(120_000);
  chat("c", true);
  chat("d", true);
  await tick(120_000);
  chat("d");
  expect(audioApi.suggest).toHaveBeenCalledTimes(2);
});

it.each(["scene", "pause", "selection", "off", "session"])("запоздавший ответ не меняет музыку после %s", async (action) => {
  const view = render(<AudioPlayer {...props} />);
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
    fireEvent.click(screen.getByText("Выбрать трек"));
    fireEvent.click(screen.getByText("Странствие"));
  }
  if (action === "off") view.rerender(<AudioPlayer {...props} music={{ ...music, enabled: false }} />);
  if (action === "session") view.rerender(<AudioPlayer {...props} sessionId="next" />);
  finish(result("combat"));
  await tick(120_000);
  expect(current()).toHaveTextContent(["selection", "scene"].includes(action) ? "Странствие" : "Кружка");
});

it("ручная сцена действует сразу, возврат прежнего считается ручным выбором, секреты скрыты", async () => {
  const view = render(<AudioPlayer {...props} />);
  await tick();
  choose("travel");
  expect(current()).toHaveTextContent("Странствие");
  fireEvent.click(screen.getByText("Вернуть прежний"));
  expect(current()).toHaveTextContent("Кружка");
  await tick(90_000);
  vi.mocked(audioApi.suggest).mockResolvedValue({ ...result("travel"), scene: { ...result("travel").scene, moment: null } });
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
  const view = render(<AudioPlayer {...props} />);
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
  const search = vi.spyOn(audioApi, "search").mockResolvedValue([{ id: tavern.id, reason: "То самое веселье" }]);
  render(<MusicPage />);
  await tick();
  const field = screen.getByLabelText("Поиск трека");
  const type = (value: string) => fireEvent.change(field, { target: { value } });
  const enter = () => fireEvent.keyDown(field, { key: "Enter" });
  type("battle");
  enter();
  await tick(1500);
  type("драка в трактире");
  await tick(1500);
  expect(search).not.toHaveBeenCalled();
  enter();
  await tick();
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("То самое веселье");
  type("абырвалг");
  search.mockRejectedValueOnce(Error());
  await tick(999);
  expect(search).toHaveBeenCalledOnce();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  await tick(1);
  expect(screen.getByText("Показаны похожие по меткам")).toBeVisible();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  type("драка в трактире");
  enter();
  await tick();
  expect(search).toHaveBeenCalledTimes(2);
});

it("предлагает тему карточки при пустом поле, даёт послушать, сразу передаёт привязку плееру и снимает её", async () => {
  vi.mocked(audioApi.suggest).mockResolvedValue(result("travel"));
  const link = vi.spyOn(audioApi, "link").mockResolvedValue(pin);
  const unlink = vi.spyOn(audioApi, "unlink").mockResolvedValue({ deleted: true });
  const app = (shownCard?: string) => <><AudioPlayer {...props} shownCard={shownCard} /><CardMusic card={card} /></>;
  const view = render(app());
  await tick();
  fireEvent.click(screen.getByText("Выбрать музыку"));
  const modal = within(screen.getByRole("dialog"));
  expect(modal.getByLabelText("Поиск трека")).toHaveValue("");
  expect(modal.getAllByLabelText(/Слушать/)[0]).toHaveAccessibleName("Слушать Кружка");
  fireEvent.click(modal.getByLabelText("Слушать Кружка"));
  expect(modal.getByLabelText("Прослушивание")).toHaveAttribute("src", audioApi.file(tavern.id));
  fireEvent.click(modal.getByLabelText("Добавить Кружка"));
  await tick();
  expect(link).toHaveBeenCalledWith("c", tavern.id, "pinned", card.id);
  fireEvent.click(screen.getByText("Готово"));
  view.rerender(app(card.id));
  expect(current()).toHaveTextContent("Кружка");
  expect(screen.getByText("Тема «Кабак» → Кружка")).toBeVisible();
  expect(audioApi.suggest).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByLabelText("Убрать Кружка"));
  await tick();
  expect(unlink).toHaveBeenCalledWith("c", pin.id);
  expect(screen.getByText(/Добавьте тему/)).toBeVisible();
});

it("закрепляет за карточкой и снимает связь в правке трека", async () => {
  vi.mocked(api.listCampaigns).mockResolvedValue([{ id: "c", name: "Порт", system: null, description: "", realism: "balanced",
    llmProvider: "cli", llmSettings: {}, createdAt: "" }]);
  vi.spyOn(api, "listCampaignDocuments").mockResolvedValue([card]);
  const link = vi.spyOn(audioApi, "link").mockResolvedValue(pin);
  const unlink = vi.spyOn(audioApi, "unlink").mockResolvedValue({ deleted: true });
  render(<MusicPage />);
  await tick();
  fireEvent.click(screen.getByLabelText("Изменить Кружка"));
  await tick();
  fireEvent.change(screen.getByLabelText("Кампания для музыки"), { target: { value: "c" } });
  await tick();
  fireEvent.change(screen.getByLabelText("Карточка для музыки"), { target: { value: card.id } });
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
  render(<AudioPlayer {...props} shownCard={card.id} />);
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
  fireEvent.click(screen.getByText("Выбрать трек"));
  query();
  await tick();
  expect(search).toHaveBeenCalledWith("шумная схватка", "c", [road.id]);
  fireEvent.click(screen.getByText("Закрыть"));
  fireEvent.click(screen.getByText("Звуки"));
  query();
  await tick();
  expect(search).toHaveBeenLastCalledWith("шумная схватка", "c", [effect.id, road.id]);
  expect(audioApi.suggest).not.toHaveBeenCalled();
});
