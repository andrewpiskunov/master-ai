import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AudioTagsSchema, LiveSceneSchema, type AudioScene, type AudioTrack } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { audioApi } from "../../api/audio.js";
import { AudioPlayer } from "./AudioPlayer.js";
import { MusicPage } from "./MusicPage.js";
import { musicScene } from "./music-scene.js";
import { UploadTracks } from "./UploadTracks.js";

function track(i: number): AudioTrack {
  return {
    id: crypto.randomUUID(), title: `Трек ${i}`, artist: null, album: null, kind: "music", source: "file",
    tags: AudioTagsSchema.parse({ scenes: i === 1 ? ["tavern"] : ["combat"] }),
    size: null, attribution: null, sourceUrl: null, externalId: null, durationMs: 10000, loudness: -24, mimeType: "audio/wav",
    tagsConfirmed: false, createdAt: "", updatedAt: "",
  };
}

const list = [track(1), track(2)];
beforeEach(() => {
  vi.spyOn(audioApi, "list").mockResolvedValue(list);
  vi.spyOn(audioApi, "hidden").mockResolvedValue({ count: 0 });
  vi.spyOn(audioApi, "links").mockResolvedValue([]);
  vi.spyOn(api, "listCampaigns").mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("при добавлении файлов двумя способами загружает не более двух, ошибка не останавливает очередь", async () => {
  const finishes: (() => void)[] = [];
  const upload = vi.spyOn(audioApi, "upload").mockImplementation((file, _, progress) => new Promise((resolve, reject) => {
    progress(42);
    finishes.push(() => file.name === "1" ? reject(Error("Неверный файл")) : resolve(list[0]));
  }));
  const onUpload = vi.fn();
  render(<UploadTracks onUpload={onUpload} />);
  const files = ["1", "2", "3"].map((name) => new File(["test"], name));
  fireEvent.change(screen.getByLabelText("Звуковые файлы"), { target: { files: files.slice(0, 2) } });
  fireEvent.drop(screen.getByText("Добавить треки"), { dataTransfer: { files: files.slice(2) } });
  expect(await screen.findAllByText("42%")).toHaveLength(2);
  expect(upload).toHaveBeenCalledTimes(2);
  await act(async () => { finishes[0](); });
  expect(screen.getByRole("alert")).toHaveTextContent("Неверный файл");
  expect(upload).toHaveBeenCalledTimes(3);
  await act(async () => { finishes[1](); finishes[2](); });
  expect(onUpload).toHaveBeenCalledTimes(2);
});

it("ищет по всей фонотеке, удаляет только после подтверждения в диалоге", async () => {
  vi.mocked(audioApi.list).mockResolvedValue(Array.from({ length: 500 }, (_, i) => track(i)));
  const remove = vi.spyOn(audioApi, "delete").mockResolvedValue({ deleted: true });
  render(<MusicPage />);
  expect(await screen.findAllByRole("listitem")).toHaveLength(40);
  fireEvent.change(screen.getByLabelText("Поиск трека"), { target: { value: "499" } });
  fireEvent.click(screen.getByLabelText("Удалить Трек 499"));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Отмена"));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Удалить Трек 499"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Удалить"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(remove).toHaveBeenCalledOnce();
  expect(screen.queryByRole("listitem")).toBeNull();
});

it("отправляет добавление и снятие массовых меток, не меняет остальное", async () => {
  const batch = vi.spyOn(audioApi, "batch").mockResolvedValue([]);
  render(<MusicPage />);
  fireEvent.click(await screen.findByText("Выбрать все (2)"));
  fireEvent.click(screen.getByText("Разметить"));
  const modal = within(screen.getByRole("dialog"));
  fireEvent.click(modal.getByText("Таверна"));
  fireEvent.click(modal.getByText("+ Таверна"));
  fireEvent.click(modal.getByText("Страх"));
  fireEvent.click(modal.getByText("Сохранить"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(batch).toHaveBeenCalledWith(expect.objectContaining({
    ids: list.map((t) => t.id), add: expect.objectContaining({ moods: ["scary"] }),
    remove: expect.objectContaining({ scenes: ["tavern"] }), energy: undefined, vocals: undefined,
  }));
});

it("предлагает метки для выбранного трека и оставляет их непроверенными до подтверждения", async () => {
  const track = list[0];
  const suggested = { ...track, tags: AudioTagsSchema.parse({ genres: ["horror"] }) };
  const tags = vi.spyOn(audioApi, "tags").mockResolvedValue([suggested]);
  const patch = vi.spyOn(audioApi, "patch").mockResolvedValue({ ...suggested, tagsConfirmed: true });
  render(<MusicPage />);
  fireEvent.click(await screen.findByLabelText("Выбрать Трек 1"));
  fireEvent.click(screen.getByText("Предложить метки"));
  expect(await screen.findByText(/Ответов ИИ/)).toBeInTheDocument();
  expect(tags).toHaveBeenCalledWith([track.id], undefined);
  const confirm = screen.getByLabelText("Подтвердить метки трека Трек 1");
  fireEvent.click(confirm);
  await waitFor(() => expect(confirm).not.toBeInTheDocument());
  expect(patch).toHaveBeenCalledWith(track.id, { tagsConfirmed: true });
});

it("в игре фильтрует без ИИ, запоминает громкость и останавливается при выходе", async () => {
  const suggest = vi.spyOn(audioApi, "suggest");
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const view = render(<AudioPlayer campaignId="c" sessionId="s" />);
  await waitFor(() => expect(screen.getByLabelText("Воспроизвести")).toBeEnabled());
  fireEvent.click(screen.getByText("Выбрать трек"));
  fireEvent.change(screen.getByLabelText("Сцена"), { target: { value: "combat" } });
  expect(screen.queryByText("Трек 1")).toBeNull();
  fireEvent.click(screen.getByText("Трек 2"));
  expect(suggest).not.toHaveBeenCalled();
  expect(play).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByLabelText("Громкость"), { target: { value: "0.37" } });
  expect(localStorage.getItem("master-ai.music.volume")).toBe("0.37");
  view.rerender(<AudioPlayer campaignId="c" sessionId="s" documents={[]} />);
  expect(screen.getByLabelText("Пауза")).toBeInTheDocument();
  pause.mockClear();
  view.unmount();
  expect(pause).toHaveBeenCalledTimes(2);
});

it("после конца трека включает следующий с той же сценой", async () => {
  const combat = { ...list[1], id: "c", title: "Трек 3" };
  vi.spyOn(audioApi, "list").mockResolvedValue([list[1], { ...track(4), kind: "ambient" }, list[0], combat]);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const { container } = render(<AudioPlayer campaignId="c" sessionId="s" />);
  await waitFor(() => expect(screen.getByLabelText("Воспроизвести")).toBeEnabled());
  fireEvent.click(screen.getByLabelText("Воспроизвести"));
  expect(container.querySelector(".audio-name")).toHaveTextContent("Трек 2");
  const playing = [...container.querySelectorAll("audio")].find((a) => a.src)!;
  fireEvent.ended(playing);
  expect(container.querySelector(".audio-name")).toHaveTextContent("Трек 3");
  expect(screen.getByLabelText("Пауза")).toBeInTheDocument();
});

it("выбирает вид при загрузке, фильтрует, показывает авторство, скрывает комплект и возвращает его", async () => {
  const song: AudioTrack = {
    ...track(7), source: "bundle", kind: "ambient", attribution: "Ветер · CC-BY-4.0", sourceUrl: "https://example.org/song",
  };
  vi.mocked(audioApi.list).mockResolvedValue([song, ...list]);
  vi.spyOn(audioApi, "delete").mockResolvedValue({ deleted: true });
  vi.spyOn(audioApi, "restore").mockResolvedValue([song, ...list]);
  const upload = vi.spyOn(audioApi, "upload").mockResolvedValue({ ...track(8), kind: "effect" });
  render(<MusicPage />);
  expect(await screen.findByText(/Ветер · CC-BY-4.0/)).toBeInTheDocument();
  expect(screen.getByText("Источник")).toHaveAttribute("href", song.sourceUrl);
  fireEvent.change(screen.getByLabelText("Вид загружаемых файлов"), { target: { value: "effect" } });
  fireEvent.change(screen.getByLabelText("Звуковые файлы"), { target: { files: [new File([""], "a.wav")] } });
  await waitFor(() => expect(upload).toHaveBeenCalledWith(expect.any(File), { kind: "effect", energy: null, loudness: null }, expect.any(Function)));
  fireEvent.change(screen.getByLabelText("Вид трека"), { target: { value: "ambient" } });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("Удалить Трек 7"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Удалить"));
  const restore = await screen.findByText("Вернуть треки комплекта (1)");
  expect(screen.queryByText("Трек 7")).toBeNull();
  fireEvent.click(restore);
  expect(await screen.findByText("Трек 7")).toBeInTheDocument();
});

it("добавляет ссылки построчно, сообщает о повторе и ручном названии, запрещает смену вида", async () => {
  const song = video(4);
  const add = vi.spyOn(audioApi, "youtube").mockResolvedValueOnce({ track: song, created: true, needsTitle: true })
    .mockResolvedValue({ track: song, created: false });
  render(<MusicPage />);
  fireEvent.click(await screen.findByText("Добавить ссылку YouTube"));
  fireEvent.change(screen.getByLabelText(/Ссылки на видео/), { target: { value: " https://youtu.be/abcdefghijk\n\nhttps://youtu.be/abcdefghijk?t=42 " } });
  fireEvent.click(screen.getByText("Добавить"));
  expect(await screen.findByText(/Уже в фонотеке — 1.*карандаш/)).toBeInTheDocument();
  expect(add.mock.calls.flat()).toEqual(["https://youtu.be/abcdefghijk", "https://youtu.be/abcdefghijk?t=42"]);
  fireEvent.click(screen.getByLabelText("Изменить Трек 4"));
  expect(screen.getByLabelText("Вид")).toBeDisabled();
});

function video(i: number): AudioTrack {
  return { ...track(i), source: "youtube", externalId: "abcdefghij" + i, durationMs: null };
}

function stubPlayer() {
  type Options = {
    videoId: string; host: string; width: string; height: number;
    events: { onReady(): void; onStateChange(e: { data: number }): void; onError(e: { data: number }): void };
  };
  const players: Player[] = [];
  class Player {
    playVideo = vi.fn();
    pauseVideo = vi.fn();
    setVolume = vi.fn();
    seekTo = vi.fn();
    getCurrentTime = () => 10;
    getDuration = () => 40;
    destroy = vi.fn();
    constructor(target: HTMLElement, readonly options: Options) {
      target.replaceWith(document.createElement("iframe"));
      players.push(this);
    }
  }
  vi.stubGlobal("YT", { Player });
  return players;
}

async function game(items: AudioTrack[]) {
  vi.mocked(audioApi.list).mockResolvedValue(items);
  const playing = new Set<HTMLMediaElement>();
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    playing.add(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    playing.delete(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (this: HTMLMediaElement) {
    return !playing.has(this);
  });
  const view = render(<AudioPlayer campaignId="c" sessionId="s" />);
  await waitFor(() => expect(screen.getByLabelText("Воспроизвести")).toBeEnabled());
  vi.useFakeTimers();
  return { ...view, play, playing };
}

const press = (label: string) => fireEvent.click(screen.getByLabelText(label));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("затухает файл → YouTube → файл, синхронизирует время, повтор, паузу и громкость", async () => {
  const players = stubPlayer();
  const { playing, container } = await game([track(1), video(2)]);
  press("Воспроизвести");
  press("Следующий трек");
  await tick(1500);
  expect([...playing][0].volume).toBe(0.25);
  expect(players).toHaveLength(0);
  await tick(1500);
  expect(playing.size).toBe(0);
  const yt = players[0];
  expect(yt.options).toMatchObject({ host: "https://www.youtube-nocookie.com", height: 200, videoId: "abcdefghij2" });
  expect(container.querySelectorAll("iframe")).toHaveLength(1);
  const events = yt.options.events;
  act(() => { events.onReady(); events.onStateChange({ data: 1 }); });
  expect(yt.playVideo).toHaveBeenCalledOnce();
  await tick(500);
  expect(screen.getByLabelText("Перемотка")).toHaveValue("10");
  fireEvent.change(screen.getByLabelText("Перемотка"), { target: { value: "20" } });
  expect(yt.seekTo).toHaveBeenCalledWith(20, true);
  fireEvent.change(screen.getByLabelText("Громкость"), { target: { value: "0.68" } });
  expect(yt.setVolume).toHaveBeenLastCalledWith(68);
  press("Пауза");
  expect(yt.pauseVideo).toHaveBeenCalledOnce();
  press("Воспроизвести");
  press("Повтор");
  act(() => events.onStateChange({ data: 0 }));
  expect(yt.seekTo).toHaveBeenLastCalledWith(0, true);
  expect(yt.playVideo).toHaveBeenCalledTimes(3);
  press("Следующий трек");
  await tick(1500);
  expect(playing.size).toBe(0);
  expect(yt.setVolume).toHaveBeenLastCalledWith(34);
  await tick(1500);
  expect(yt.destroy).toHaveBeenCalledOnce();
  expect(container.querySelector("iframe")).toBeNull();
  expect(playing.size).toBe(1);
});

it("меняет музыку по сцене голосового режима, но не снимает паузу мастера", async () => {
  const { container, unmount } = await game([track(1), track(2), { ...track(3), kind: "ambient" }]);
  const name = () => container.querySelector(".audio-name");
  // Сцену подтверждают два анализа подряд.
  const twice = (scene: AudioScene) => act(() => {
    for (let i = 0; i < 2; i++) musicScene.send(LiveSceneSchema.parse({ scene }));
  });
  twice("tavern");
  expect(name()).toHaveTextContent("Трек 1");
  expect(name()).toHaveAttribute("title", expect.stringContaining("по сцене: таверна"));
  press("Пауза");
  twice("combat");
  expect(name()).toHaveTextContent("Трек 1");
  expect(screen.getByLabelText("Воспроизвести")).toBeInTheDocument();
  press("Воспроизвести");
  await tick(90_000);
  twice("combat");
  expect(name()).toHaveTextContent("Трек 2");
  press("Следующий трек");
  expect(name()?.getAttribute("title")).toBe("Трек 1");
  unmount();
  expect(() => twice("combat")).not.toThrow();
});

it("не монтирует отменённое видео и игнорирует запоздалые ответы при быстром переключении", async () => {
  const players = stubPlayer();
  const { playing, unmount } = await game([video(1), track(2)]);
  press("Воспроизвести");
  press("Следующий трек");
  await tick(3000);
  expect(players).toHaveLength(0);
  press("Следующий трек");
  await tick(3000);
  press("Следующий трек");
  await tick(3000);
  act(() => {
    players[0].options.events.onReady();
    players[0].options.events.onError({ data: 100 });
  });
  expect(players[0].playVideo).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(playing.size).toBe(1);
  press("Следующий трек");
  unmount();
  await tick(5000);
  expect(players).toHaveLength(1);
  expect(playing.size).toBe(0);
});

it("после ошибок встраивания и 153 пропускает заблокированные треки ровно один раз", async () => {
  const players = stubPlayer();
  await game([video(1), video(2), { ...track(3), kind: "ambient" }]);
  press("Повтор");
  press("Воспроизвести");
  await tick(0);
  act(() => players[0].options.events.onError({ data: 101 }));
  await tick(0);
  expect(screen.getByRole("alert")).toHaveTextContent("встраивание");
  expect(players[0].destroy).toHaveBeenCalledOnce();
  act(() => players[1].options.events.onError({ data: 153 }));
  await tick(60000);
  expect(screen.getByRole("alert")).toHaveTextContent("153");
  expect(screen.getByLabelText("Воспроизвести")).toBeEnabled();
  expect(players).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("после конца видео переходит к следующему, при зависании плеера выбирает файл", async () => {
  const players = stubPlayer();
  const { playing } = await game([video(1), video(2), track(3)]);
  press("Воспроизвести");
  await tick(0);
  const { events } = players[0].options;
  act(() => { events.onReady(); events.onStateChange({ data: 2 }); });
  expect(screen.getByLabelText("Воспроизвести")).toBeEnabled();
  act(() => { events.onStateChange({ data: 1 }); events.onStateChange({ data: 0 }); });
  await tick(0);
  expect(players[0].destroy).toHaveBeenCalledOnce();
  expect(players[1].options.videoId).toBe("abcdefghij2");
  await tick(12000);
  expect(players[1].destroy).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).toHaveTextContent("YouTube недоступен");
  expect(playing.size).toBe(1);
});

it("при прослушивании в фонотеке оставляет одно окно YouTube и закрывает его при правке", async () => {
  const players = stubPlayer();
  vi.mocked(audioApi.list).mockResolvedValue([video(1), video(2)]);
  const { container } = render(<MusicPage />);
  fireEvent.click(await screen.findByLabelText("Слушать Трек 1"));
  await waitFor(() => expect(players).toHaveLength(1));
  press("Слушать Трек 2");
  await waitFor(() => expect(players).toHaveLength(2));
  expect(players[0].destroy).toHaveBeenCalledOnce();
  expect(container.querySelectorAll("iframe")).toHaveLength(1);
  press("Изменить Трек 1");
  expect(players[1].destroy).toHaveBeenCalledOnce();
  expect(container.querySelector("iframe")).toBeNull();
});

it("загружает API только по нажатию, при блокировке скрипта переходит к музыке", async () => {
  const append = vi.spyOn(document.head, "append").mockImplementation(() => {});
  const { playing } = await game([video(1), { ...track(3), kind: "effect" }, track(2)]);
  expect(append).not.toHaveBeenCalled();
  press("Воспроизвести");
  const script = append.mock.calls[0][0] as HTMLScriptElement;
  expect(script.src).toBe("https://www.youtube.com/iframe_api");
  fireEvent.error(script);
  await tick(0);
  expect(screen.getByRole("alert")).toHaveTextContent("интернет");
  expect(playing.size).toBe(1);
  expect(screen.getByText("Трек 2")).toBeInTheDocument();
});

it("выбор музыки исключает звуки, фон переживает переключение, закрытие и повторный рендер, но не выход", async () => {
  const { playing, rerender, unmount } = await game([track(1), { ...track(3), kind: "ambient" }, { ...track(4), kind: "effect" }]);
  fireEvent.click(screen.getByText("Выбрать трек"));
  expect(screen.queryByText("Трек 3")).toBeNull();
  expect(screen.queryByText("Трек 4")).toBeNull();
  fireEvent.click(screen.getByText("Трек 1"));
  fireEvent.click(screen.getByText("Звуки"));
  fireEvent.click(screen.getByText("Трек 3"));
  fireEvent.change(screen.getByLabelText("Громкость звуков"), { target: { value: "0.24" } });
  fireEvent.click(screen.getByText("Закрыть"));
  press("Следующий трек");
  rerender(<AudioPlayer campaignId="c" sessionId="s" documents={[]} />);
  await tick(3000);
  const ambient = [...playing].find((item) => item.loop)!;
  expect(ambient.volume).toBe(0.24);
  expect(localStorage.getItem("master-ai.sounds.volume")).toBe("0.24");
  fireEvent.click(screen.getByText("Звуки (1)"));
  fireEvent.click(screen.getByText("Выключить все звуки"));
  await tick(1000);
  expect(ambient.paused).toBe(true);
  fireEvent.click(screen.getByText("Трек 3"));
  expect(playing.size).toBe(2);
  unmount();
  expect(playing.size).toBe(0);
});
