import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api/client.js";
import { AudioTagsSchema, LiveSceneSchema, type AudioScene, type AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { AudioPlayer } from "./AudioPlayer.js";
import { SessionSounds } from "./SessionSounds.js";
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
  vi.spyOn(audioApi, "trackLinks").mockResolvedValue([]);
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

function trackAction(title: string, name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Действия · " + title }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

function select(label: string, name: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  fireEvent.click(within(screen.getByRole("listbox", { name: label })).getByRole("option", { name }));
}

it("при добавлении файлов двумя способами загружает не более двух, ошибка не останавливает очередь", async () => {
  const finishes: (() => void)[] = [];
  const upload = vi.spyOn(audioApi, "upload").mockImplementation((file, _, progress) => new Promise((resolve, reject) => {
    progress(42);
    finishes.push(() => file.name === "1" ? reject(Error("Неверный файл")) : resolve(list[0]));
  }));
  const onUpload = vi.fn();
  render(<UploadTracks open onClose={vi.fn()} onUpload={onUpload} />);
  const files = ["1", "2", "3"].map((name) => new File(["test"], name));
  fireEvent.change(screen.getByLabelText("Звуковые файлы"), { target: { files: files.slice(0, 2) } });
  fireEvent.drop(document.body, { dataTransfer: { files: files.slice(2) } });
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
  trackAction("Трек 499", "Удалить");
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Отмена"));
  expect(remove).not.toHaveBeenCalled();
  trackAction("Трек 499", "Удалить");
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Удалить"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(remove).toHaveBeenCalledOnce();
  expect(screen.queryByLabelText("Действия · Трек 499")).toBeNull();
  expect(screen.getByText("Точных совпадений нет.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Самые похожие" })).toBeVisible();
});

it("отправляет добавление и снятие массовых меток, не меняет остальное", async () => {
  const batch = vi.spyOn(audioApi, "batch").mockResolvedValue([]);
  render(<MusicPage />);
  fireEvent.click(await screen.findByText("Выбрать несколько"));
  fireEvent.click(screen.getByText("Выбрать все (2)"));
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
  fireEvent.click(await screen.findByText("Выбрать несколько"));
  fireEvent.click(screen.getByRole("switch", { name: "Выбрать Трек 1" }));
  fireEvent.click(screen.getByText("Предложить метки"));
  expect(await screen.findByText(/Ответов ИИ/)).toBeInTheDocument();
  expect(tags).toHaveBeenCalledWith([track.id], undefined);
  fireEvent.click(screen.getByText("Проверить метки · 2"));
  expect(screen.getByRole("button", { name: /Музыка · Ужасы/ })).toBeVisible();
  fireEvent.click(screen.getByText("Подтвердить и дальше"));
  expect(await screen.findByText("Проверить метки · 1")).toBeVisible();
  expect(screen.getByText("Трек 2", { selector: ".tune-name strong" })).toBeVisible();
  expect(patch).toHaveBeenCalledWith(track.id, { tagsConfirmed: true });
});

it("в игре фильтрует без ИИ, запоминает громкость и останавливается при выходе", async () => {
  const suggest = vi.spyOn(audioApi, "suggest");
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const view = render(<AudioPlayer campaignId="c" sessionId="s" />);
  await waitFor(() => expect(screen.getByLabelText("Воспроизвести")).toBeEnabled());
  fireEvent.click(playerTools().getByLabelText("Выбрать трек"));
  fireEvent.click(within(screen.getByRole("group", { name: "Сцена" })).getByRole("button", { name: "Бой" }));
  expect(screen.queryByText("Трек 1")).toBeNull();
  fireEvent.click(screen.getByText("Трек 2"));
  expect(suggest).not.toHaveBeenCalled();
  expect(play).toHaveBeenCalledOnce();
  fireEvent.change(playerTools().getByLabelText("Громкость"), { target: { value: "0.37" } });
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

it("показывает отдельно свои треки, комплект и YouTube", async () => {
  vi.mocked(audioApi.list).mockResolvedValue([{ ...track(1), source: "file" }, { ...track(2), source: "bundle" }, { ...track(3), source: "youtube" }]);
  render(<MusicPage />);
  const from = within(await screen.findByRole("group", { name: "Откуда трек" }));
  fireEvent.click(from.getByRole("button", { name: "Мои · 1" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByRole("listitem")).toHaveTextContent("Трек 1");
  fireEvent.click(from.getByRole("button", { name: "YouTube · 1" }));
  expect(screen.getByRole("listitem")).toHaveTextContent("Трек 3");
});

it("группирует без запроса, сохраняет порядок поиска и даёт сменить пустой вид", async () => {
  vi.mocked(audioApi.list).mockResolvedValue([
    { ...track(4), kind: "effect" }, { ...track(3), kind: "ambient" }, list[1], list[0],
  ]);
  render(<MusicPage />);
  const kinds = within(await screen.findByRole("group", { name: "Вид трека" }));
  const names = () => screen.getAllByRole("listitem").map((item) => within(item).getByText(/^Трек /).textContent);
  expect(names()).toEqual(["Трек 2", "Трек 1", "Трек 3", "Трек 4"]);
  fireEvent.change(screen.getByLabelText("Поиск трека"), { target: { value: "Трек 4" } });
  expect(names()[0]).toBe("Трек 4");
  fireEvent.change(screen.getByLabelText("Поиск трека"), { target: { value: "" } });
  fireEvent.click(kinds.getByText("Эффекты"));
  expect(names()).toEqual(["Трек 4"]);
  fireEvent.click(screen.getByText("Фильтры"));
  expect(within(screen.getByRole("dialog")).queryByLabelText("Вид трека")).toBeNull();
  select("Сцена", "Таверна");
  fireEvent.click(screen.getByText("Показать треки"));
  expect(screen.queryByRole("listitem")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Музыка" }));
  expect(names()).toEqual(["Трек 1"]);
  fireEvent.click(screen.getByLabelText("Убрать фильтр · Таверна"));
  expect(names()).toEqual(["Трек 2", "Трек 1"]);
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
  await screen.findByText("Трек 7");
  trackAction("Трек 7", "Источник и лицензия");
  expect(await screen.findByText(/Ветер · CC-BY-4.0/)).toBeInTheDocument();
  expect(screen.getByText("Источник")).toHaveAttribute("href", song.sourceUrl);
  fireEvent.click(screen.getByLabelText("Закрыть"));
  fireEvent.click(screen.getByText("Добавить"));
  fireEvent.click(within(screen.getByRole("group", { name: "Вид загружаемых файлов" })).getByText("Эффект"));
  fireEvent.change(screen.getByLabelText("Звуковые файлы"), { target: { files: [new File([""], "a.wav")] } });
  await waitFor(() => expect(upload).toHaveBeenCalledWith(expect.any(File), { kind: "effect", energy: null, loudness: null }, expect.any(Function)));
  fireEvent.click(screen.getByText("Готово", { selector: "button" }));
  fireEvent.click(screen.getByRole("button", { name: "Фоны" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  trackAction("Трек 7", "Скрыть");
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Скрыть"));
  const restore = await screen.findByText("Вернуть треки комплекта (1)");
  expect(screen.queryByText("Трек 7")).toBeNull();
  fireEvent.click(restore);
  expect(await screen.findByText("Трек 7")).toBeInTheDocument();
});

it("показывает подборки без обращения к YouTube, проверяет выбор и не добавляет повторно имеющийся трек", async () => {
  const players = stubPlayer();
  vi.mocked(audioApi.list).mockResolvedValue([{ ...video(1), externalId: "5GUiNoIm0E4", title: "Моя тема" }]);
  const row = { ...video(2), title: "Silver For Monsters", externalId: "jRG0gyVFP60" };
  const add = vi.spyOn(audioApi, "collection").mockRejectedValueOnce(Object.assign(Error("Фонотека занята"), { name: "ApiError" }))
    .mockResolvedValue({ added: 1, tracks: [row] });
  render(<MusicPage />);
  await screen.findByText("Моя тема");
  fireEvent.click(screen.getByText("Добавить"));
  const modal = within(screen.getByRole("dialog"));
  fireEvent.click(modal.getByText("Подборки"));
  expect(modal.getByLabelText("Выбрать Kaer Morhen")).toBeDisabled();
  const taverns = modal.getByRole("link", { name: "Таверны и гвинт" });
  expect(taverns).toHaveAttribute("href", "https://www.youtube.com/playlist?list=PL0VsYCSrVyE0GNUaW1eU4Ax8KuNdRtipX");
  expect(taverns).toHaveAttribute("target", "_blank");
  expect(players).toHaveLength(0);
  fireEvent.change(modal.getByLabelText("Поиск по подборкам"), { target: { value: "допрос" } });
  expect(modal.queryByRole("link", { name: "Таверны и гвинт" })).toBeNull();
  expect(modal.getByLabelText("Послушать Tense Negotiations")).toBeVisible();
  fireEvent.change(modal.getByLabelText("Поиск по подборкам"), { target: { value: "ведьмак бой" } });
  expect(modal.getByLabelText("Послушать Silver For Monsters")).toBeVisible();
  expect(modal.queryByLabelText("Послушать Old Time Battles Part I")).toBeNull();
  fireEvent.change(modal.getByLabelText("Поиск по подборкам"), { target: { value: "охота" } });
  expect(modal.getByRole("link", { name: "Открыть Silver For Monsters на YouTube" })).toHaveAttribute("href", "https://www.youtube.com/watch?v=jRG0gyVFP60");
  fireEvent.click(modal.getByLabelText("Послушать Silver For Monsters"));
  await waitFor(() => expect(players).toHaveLength(1));
  expect(players[0].options.videoId).toBe("jRG0gyVFP60");
  act(() => players[0].options.events.onError({ data: 150 }));
  expect(modal.getByRole("alert")).toHaveTextContent("YouTube");
  await act(async () => {});
  expect(players).toHaveLength(1);
  fireEvent.click(modal.getByLabelText("Выбрать Silver For Monsters"));
  fireEvent.click(modal.getByText("Добавить выбранные (1)"));
  expect(await modal.findByText("Фонотека занята")).toBeInTheDocument();
  fireEvent.click(modal.getByText("Добавить выбранные (1)"));
  expect(await modal.findByText(/Добавлено — 1/)).toBeInTheDocument();
  expect(add).toHaveBeenLastCalledWith(["jRG0gyVFP60"]);
  expect(modal.getByLabelText("Выбрать Silver For Monsters")).toBeDisabled();
  expect(modal.getByText("Добавить выбранные (0)")).toBeDisabled();
  fireEvent.click(modal.getByText("Готово"));
  expect(screen.getByText("Silver For Monsters")).toBeInTheDocument();
  expect(screen.getByText("Моя тема")).toBeInTheDocument();
});

it("понимает привычные названия сцен и отделяет бой от болота и завершения боя", () => {
  render(<UploadTracks open onClose={vi.fn()} onUpload={vi.fn()} />);
  fireEvent.click(screen.getByText("Подборки"));
  function results(query: string) {
    fireEvent.change(screen.getByLabelText("Поиск по подборкам"), { target: { value: query } });
    return [...document.querySelectorAll(".collection-row strong")].map((node) => node.textContent);
  }
  expect(results("Ведьмак бой")).toEqual(["The Night Of Long Fangs", "Steel For Humans", "Silver For Monsters", "Welcome, Imlerith"]);
  expect(results("Ведьмак битва с боссом")).toEqual(["Welcome, Imlerith"]);
  expect(results("трактир")).toEqual(results("таверна"));
  expect(results("смерть героя")).toContain("Farewell");
  expect(results("днд босс")).toEqual(results("D&D boss"));
  expect(results("DnD битва с боссом")).toEqual(["Welcome, Imlerith", "One They Fear", "Raphael’s Final Act (Full Fight Version)", "Final Boss"]);
  expect(results("D&D улицы")).toContain("The Streets of Whiterun");
  expect(results("The Wolf And The Swallow")).toEqual(["The Wolf And The Swallow"]);
});

it("собирает музыку по эпизодам приключения из разных альбомов без дублей", async () => {
  const add = vi.spyOn(audioApi, "collection").mockResolvedValue({ added: 0, tracks: [] });
  render(<UploadTracks open onClose={vi.fn()} onUpload={vi.fn()} />);
  fireEvent.click(screen.getByText("Подборки"));
  fireEvent.click(screen.getByLabelText("Выбрать Steel For Humans"));
  select("Подборка YouTube", "D&D · Дворцовая интрига");
  expect(screen.getByLabelText("Выбрать Steel For Humans")).toBeChecked();
  fireEvent.click(screen.getByText("Выбрать все (6)"));
  select("Подборка YouTube", "D&D · Охота на чудовищ");
  expect(screen.getByLabelText("Выбрать Silver For Monsters")).not.toBeChecked();
  select("Подборка YouTube", "Ктулху · Тайна архива");
  expect(screen.getByLabelText("Выбрать Beyond Arkham")).not.toBeChecked();
  expect(screen.getByLabelText("Выбрать Tense Negotiations")).toBeChecked();
  fireEvent.change(screen.getByLabelText("Поиск по подборкам"), { target: { value: "Tense Negotiations" } });
  expect(screen.getAllByLabelText("Выбрать Tense Negotiations")).toHaveLength(1);
  fireEvent.click(screen.getByText("Добавить выбранные (6)"));
  await waitFor(() => expect(add).toHaveBeenCalledOnce());
  expect(add.mock.calls[0][0].sort()).toEqual(["ulplqXTp4R0", "RPkHu8M_U4c", "EApZmmYg_oQ", "9Zwn8BiDGbA", "mBDoI1Oci20", "ofRMvTxQCHI"].sort());
});

it("позволяет выбрать целую подборку и уточнить выбор перед добавлением", async () => {
  const add = vi.spyOn(audioApi, "collection").mockResolvedValue({ added: 0, tracks: [] });
  render(<UploadTracks open onClose={vi.fn()} onUpload={vi.fn()} />);
  fireEvent.click(screen.getByText("Подборки"));
  select("Подборка YouTube", "Skyrim");
  expect(screen.getByRole("link", { name: "Саундтрек Skyrim" })).toHaveAttribute("href", "https://www.youtube.com/playlist?list=PL8CB7943AB56938F8");
  fireEvent.click(screen.getByText("Выбрать все (9)"));
  fireEvent.click(screen.getByLabelText("Выбрать Secunda"));
  fireEvent.click(screen.getByText("Добавить выбранные (8)"));
  await waitFor(() => expect(add).toHaveBeenCalledOnce());
  expect(add.mock.calls[0][0]).toHaveLength(8);
  expect(add.mock.calls[0][0]).not.toContain("VPgZFgOvJDE");
});

it("добавляет ссылки построчно, сообщает о повторе и ручном названии, запрещает смену вида", async () => {
  const song = video(4);
  const add = vi.spyOn(audioApi, "youtube").mockResolvedValueOnce({ track: song, created: true, needsTitle: true })
    .mockResolvedValue({ track: song, created: false });
  render(<MusicPage />);
  await screen.findByText("Трек 1");
  fireEvent.click(screen.getByText("Добавить"));
  fireEvent.click(screen.getByText("YouTube"));
  fireEvent.change(screen.getByLabelText(/Ссылки на видео/), { target: { value: " https://youtu.be/abcdefghijk\n\nhttps://youtu.be/abcdefghijk?t=42 " } });
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Добавить"));
  expect(await screen.findByText(/Уже в фонотеке — 1.*Изменить/)).toBeInTheDocument();
  expect(add.mock.calls.flat()).toEqual(["https://youtu.be/abcdefghijk", "https://youtu.be/abcdefghijk?t=42"]);
  fireEvent.click(screen.getByText("Готово"));
  trackAction("Трек 4", "Изменить");
  await screen.findByText("Где звучит");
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

function playerTools() {
  const button = screen.getByRole("button", { name: "Управление музыкой" });
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
  const more = screen.getByRole("button", { name: "Настройки плеера" });
  if (more.getAttribute("aria-expanded") !== "true") fireEvent.click(more);
  return within(screen.getByRole("dialog", { name: "Управление музыкой" }));
}

const press = (label: string) => fireEvent.click(screen.getByLabelText(label));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("оставляет встроенный плеер YouTube видимым при показе игрокам, скрывает название в панели", async () => {
  const players = stubPlayer();
  const { rerender, container } = await game([video(1)]);
  press("Воспроизвести");
  await tick(0);
  const { events } = players[0].options;
  act(() => { events.onReady(); events.onStateChange({ data: 1 }); });
  const frame = container.querySelector("iframe");
  rerender(<AudioPlayer campaignId="c" sessionId="s" playerView />);
  expect(frame).toBeVisible();
  expect(players[0].destroy).not.toHaveBeenCalled();
  expect(container.innerHTML).not.toContain("Трек 1");
});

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
  expect(playerTools().getByLabelText("Перемотка")).toHaveValue("10");
  fireEvent.change(screen.getByLabelText("Перемотка"), { target: { value: "20" } });
  expect(yt.seekTo).toHaveBeenCalledWith(20, true);
  fireEvent.change(playerTools().getByLabelText("Громкость"), { target: { value: "0.68" } });
  expect(yt.setVolume).toHaveBeenLastCalledWith(68);
  press("Пауза");
  expect(yt.pauseVideo).toHaveBeenCalledOnce();
  press("Воспроизвести");
  fireEvent.click(playerTools().getByLabelText("Повторять трек"));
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
  fireEvent.click(playerTools().getByLabelText("Повторять трек"));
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
  trackAction("Трек 1", "Изменить");
  await screen.findByText("Где звучит");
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
  fireEvent.click(playerTools().getByLabelText("Выбрать трек"));
  expect(screen.queryByText("Трек 3")).toBeNull();
  expect(screen.queryByText("Трек 4")).toBeNull();
  fireEvent.click(screen.getByText("Трек 1"));
  fireEvent.click(playerTools().getByText("Все звуки"));
  fireEvent.click(screen.getByText("Трек 3"));
  fireEvent.change(screen.getByLabelText("Громкость звуков"), { target: { value: "0.24" } });
  fireEvent.keyDown(window, { key: "Escape" });
  press("Следующий трек");
  rerender(<AudioPlayer campaignId="c" sessionId="s" documents={[]} />);
  await tick(3000);
  const ambient = [...playing].find((item) => item.loop)!;
  expect(ambient.volume).toBe(0.24);
  expect(localStorage.getItem("master-ai.sounds.volume")).toBe("0.24");
  expect(playerTools().getByRole("button", { name: "Трек 3" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByText("Выключить все звуки"));
  await tick(1000);
  expect(ambient.paused).toBe(true);
  fireEvent.click(screen.getByText("Трек 3"));
  expect(playing.size).toBe(2);
  unmount();
  expect(playing.size).toBe(0);
});

const scene = (name: AudioScene, documents: string[] = []) => act(() => {
  musicScene.send(LiveSceneSchema.parse({ scene: name, documents }), name === "combat" ? "combat_start" : "scene_change");
});

it.each([true, false])("пауза YouTube защищена от анализа и запоздалой ошибки, до готовности = %s", async (early) => {
  const players = stubPlayer();
  const { play } = await game([video(1), track(2)]);
  scene("tavern");
  await tick(0);
  const yt = players[0];
  const events = yt.options.events;
  if (early) {
    press("Пауза");
    act(() => events.onReady());
    expect(yt.playVideo).not.toHaveBeenCalled();
  } else {
    act(() => { events.onReady(); events.onStateChange({ data: 1 }); events.onStateChange({ data: 2 }); });
  }
  expect(screen.getByLabelText("Воспроизвести")).toBeEnabled();
  scene("combat");
  act(() => events.onError({ data: 101 }));
  await tick(4000);
  expect(play).not.toHaveBeenCalled();
  expect(screen.getByText("Трек 1")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("встраивание");
});

it("позволяет подбирать только локальные записи и вручную выбирать YouTube", async () => {
  const players = stubPlayer();
  const linked = video(2);
  const local = track(3);
  vi.mocked(audioApi.links).mockResolvedValue([{ id: "p", trackId: linked.id, campaignId: "c", documentId: "d", relation: "pinned" }]);
  const { playing } = await game([linked, local]);
  const setting = playerTools().getByRole("switch", { name: "Автоподбор без YouTube" });
  fireEvent.click(setting);
  expect(setting).toBeChecked();
  scene("combat", ["d"]);
  await tick(500);
  expect(document.querySelector(".audio-name")).toHaveTextContent(local.title);
  fireEvent.ended([...playing][0]);
  await tick(3000);
  expect(players).toHaveLength(0);
  press("Следующий трек");
  await tick(3000);
  expect(players).toHaveLength(1);
});

it("не пытается снова запустить заблокированное видео после окончания локальной замены", async () => {
  const players = stubPlayer();
  const { playing } = await game([video(2), track(3)]);
  press("Воспроизвести");
  await tick(0);
  act(() => players[0].options.events.onError({ data: 150 }));
  await tick(500);
  for (let n = 0; n < 2; n++) {
    fireEvent.ended([...playing][0]);
    await tick(3000);
    expect(players).toHaveLength(1);
    expect(screen.getByText("Трек 3")).toBeInTheDocument();
  }
  press("Следующий трек");
  await tick(3000);
  expect(players).toHaveLength(2);
});

it("при недоступности темы из нескольких сцен сохраняет текущую сцену и даёт прямую ссылку", async () => {
  const players = stubPlayer();
  const linked = { ...video(1), title: "Приём", tags: AudioTagsSchema.parse({ scenes: ["city", "dialogue"] }) };
  const city = { ...track(2), tags: AudioTagsSchema.parse({ scenes: ["city"] }) };
  const conversation = { ...track(3), tags: AudioTagsSchema.parse({ scenes: ["dialogue"] }) };
  vi.mocked(audioApi.links).mockResolvedValue([{ id: "p", trackId: linked.id, campaignId: "c", documentId: "d", relation: "pinned" }]);
  const { rerender } = await game([linked, city, conversation]);
  const panel = document.createElement("div");
  rerender(<AudioPlayer campaignId="c" sessionId="s" panel={panel} />);
  scene("dialogue", ["d"]);
  await tick(500);
  act(() => players[0].options.events.onError({ data: 150 }));
  await tick(500);
  expect(panel).toHaveTextContent("Трек 3");
  expect(document.querySelector(".audio-name")).toHaveTextContent("Трек 3");
  expect(within(panel).getByRole("link", { name: "Открыть «Приём» на YouTube" }))
    .toHaveAttribute("href", "https://www.youtube.com/watch?v=abcdefghij1");
  press("Следующий трек");
  expect(within(panel).queryByRole("link")).toBeNull();
});

it("показывает в чате локальную замену, причину и возврат к музыке до ошибки", async () => {
  const players = stubPlayer();
  const linked = video(2);
  vi.mocked(audioApi.links).mockResolvedValue([{ id: "p", trackId: linked.id, campaignId: "c", documentId: "d", relation: "pinned" }]);
  const { rerender } = await game([track(1), linked, track(3)]);
  const panel = document.createElement("div");
  rerender(<AudioPlayer campaignId="c" sessionId="s" panel={panel} />);
  scene("tavern");
  scene("combat", ["d"]);
  await tick(3100);
  act(() => players[0].options.events.onError({ data: 150 }));
  await tick(500);
  expect(panel).toHaveTextContent("Музыка сменилась · Трек 3");
  expect(panel).toHaveTextContent("встраивание");
  fireEvent.click(within(panel).getByRole("button", { name: /Вернуть «Трек 1»/ }));
  expect(document.querySelector(".audio-name")).toHaveTextContent("Трек 1");
});

it("после сбоя YouTube выбирает подходящий локальный файл раньше следующего сетевого ролика", async () => {
  const players = stubPlayer();
  const local = { ...track(4), tags: AudioTagsSchema.parse({ scenes: ["tavern"], energy: 1 }) };
  const tags = AudioTagsSchema.parse({ scenes: ["tavern"], moods: ["joyful"], energy: 4 });
  const { play } = await game([{ ...video(1), tags }, { ...video(3), tags }, local]);
  press("Воспроизвести");
  await tick(0);
  act(() => players[0].options.events.onError({ data: 150 }));
  await tick(450);
  expect(players).toHaveLength(1);
  expect(play).toHaveBeenCalledOnce();
  expect(screen.getByText(local.title)).toBeInTheDocument();
});

it("при автопродолжении боя не ставит таверну, при ошибке единственного боевого трека останавливается", async () => {
  const { play, playing } = await game([track(1), track(2)]);
  scene("tavern");
  press("Пауза");
  const file = [...document.querySelectorAll("audio")].find((a) => a.src)!;
  fireEvent.error(file);
  expect(play).toHaveBeenCalledOnce();
  press("Воспроизвести");
  scene("combat");
  await tick(3000);
  expect(screen.getByText("Трек 2")).toBeInTheDocument();
  fireEvent.ended([...playing][0]);
  await tick(3000);
  expect(screen.getByText("Трек 2")).toBeInTheDocument();
  fireEvent.error([...playing][0]);
  expect(playing.size).toBe(0);
  expect(screen.getByLabelText("Воспроизвести")).toBeEnabled();
});

it("не включает недавно сыгранную тему после конца трека или ошибки", async () => {
  const one = track(1), two = track(2), three = track(3);
  vi.mocked(audioApi.links).mockResolvedValue([{ id: "p", trackId: one.id, campaignId: "c", documentId: "d", relation: "pinned" }]);
  const { playing } = await game([one, two, three]);
  scene("tavern", ["d"]);
  const file = [...playing][0];
  fireEvent.ended(file);
  await tick(3000);
  expect(screen.getByText("Трек 2")).toBeInTheDocument();
  fireEvent.error([...playing][0]);
  await tick(3000);
  expect(screen.getByText("Трек 3")).toBeInTheDocument();
  fireEvent.error([...playing][0]);
  expect(playing.size).toBe(0);
});

it("приглушает оба слоя, ждёт тишины, учитывает паузу, громкость и ручную кнопку", async () => {
  const { playing } = await game([track(1), { ...track(3), kind: "ambient" }]);
  press("Воспроизвести");
  fireEvent.click(playerTools().getByText("Все звуки"));
  fireEvent.click(screen.getByText("Трек 3"));
  fireEvent.keyDown(window, { key: "Escape" });
  await tick(1000);
  const [file, rain] = [...playing];
  act(() => musicScene.speech(true));
  await tick(300);
  expect(file.volume).toBe(0.5);
  fireEvent.click(playerTools().getByLabelText("Тише, когда говорят"));
  await tick(150);
  expect(rain.volume).toBeCloseTo(0.3125);
  await tick(150);
  expect([file.volume, rain.volume]).toEqual([0.125, 0.125]);
  expect(screen.getByRole("status")).toHaveTextContent("из-за речи");
  fireEvent.change(playerTools().getByLabelText("Громкость"), { target: { value: "0.8" } });
  expect(file.volume).toBeCloseTo(0.2);
  act(() => musicScene.speech(false));
  await tick(1900);
  act(() => musicScene.speech(true));
  await tick(2000);
  expect(file.volume).toBeCloseTo(0.2);
  fireEvent.keyDown(screen.getByLabelText("Громкость"), { altKey: true, code: "KeyM" });
  expect(screen.getByText("Тише")).toHaveAttribute("aria-pressed", "false");
  fireEvent.keyDown(window, { altKey: true, code: "KeyM" });
  act(() => musicScene.speech(false));
  await tick(3500);
  expect(screen.getByRole("status")).toHaveTextContent("вручную");
  expect(file.volume).toBeCloseTo(0.2);
  fireEvent.click(screen.getByText("Тише"));
  await tick(1500);
  expect([file.volume, rain.volume]).toEqual([0.8, 0.5]);
  press("Пауза");
  act(() => musicScene.speech(true));
  await tick(300);
  act(() => musicScene.speech(false));
  await tick(2000);
  expect(rain.volume).toBeCloseTo(0.125);
  await tick(750);
  expect(rain.volume).toBeCloseTo(0.3125);
  await tick(750);
  expect([file.paused, rain.volume]).toEqual([true, 0.5]);
  expect(localStorage.getItem("master-ai.music.quietOnSpeech")).toBe("true");
});

it("сохраняет приглушение при переходе на YouTube и обратно", async () => {
  const players = stubPlayer();
  localStorage.setItem("master-ai.music.quietOnSpeech", "true");
  const { playing } = await game([track(1), video(2)]);
  press("Воспроизвести");
  fireEvent.click(playerTools().getByLabelText("Повторять трек"));
  act(() => musicScene.speech(true));
  await tick(300);
  press("Следующий трек");
  await tick(1500);
  expect([...playing][0].volume).toBeCloseTo(0.0625);
  await tick(1500);
  const yt = players[0];
  act(() => yt.options.events.onReady());
  expect(yt.setVolume).toHaveBeenLastCalledWith(13);
  fireEvent.change(playerTools().getByLabelText("Громкость"), { target: { value: "0.8" } });
  expect(yt.setVolume).toHaveBeenLastCalledWith(20);
  press("Следующий трек");
  await tick(3000);
  expect([...playing][0].volume).toBeCloseTo(0.2);
  expect(playerTools().getByLabelText("Повторять трек")).toBeChecked();
});

it("ищет темы по карточке и скрывает пояснения, связи и имена в показе игрокам", async () => {
  const song = track(1);
  vi.mocked(audioApi.links).mockResolvedValue([{ id: "p", trackId: song.id, campaignId: "c", documentId: "d", relation: "pinned" }]);
  vi.spyOn(audioApi, "suggest").mockResolvedValue({
    scene: { scene: "city", reason: "Секрет сцены", energy: 3, moods: [] },
    tracks: [{ track: song, score: 12, reason: "Секрет трека" }],
  });
  const { rerender, play, container } = await game([song, track(2)]);
  const props = { campaignId: "c", sessionId: "s", documents: [{ id: "d", title: "Барон" }] };
  rerender(<AudioPlayer {...props} />);
  scene("tavern", ["d"]);
  expect(container.querySelector(".audio-name")).toHaveAttribute("title", expect.stringContaining("Барон"));
  expect(screen.getByText("Тема «Барон»")).toBeVisible();
  rerender(<AudioPlayer {...props} playerView />);
  expect(screen.queryByTitle(/Барон/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Управление музыкой" })).toBeNull();
  expect(container.textContent).not.toMatch(/Секрет|Барон|Связи/);
  expect(screen.queryByText("Темы")).toBeNull();
  rerender(<AudioPlayer {...props} />);
  fireEvent.click(playerTools().getByText("Подобрать под сцену"));
  await tick(0);
  expect(screen.getByText("Энергия 3/5 · Секрет сцены")).toBeVisible();
  expect(screen.getByText("Тема · Барон · Секрет трека")).toBeVisible();
  fireEvent.click(screen.getByText("Выбрать вручную"));
  fireEvent.click(screen.getByText("Темы"));
  fireEvent.change(screen.getByLabelText("Поиск по карточке"), { target: { value: "бар" } });
  expect(screen.queryByText("Трек 2")).toBeNull();
  fireEvent.click(screen.getByText(/Тема · Барон/));
  expect(play).toHaveBeenCalledTimes(2);
});

it("показывает в подготовке темы из плана, закрепляет и снимает звук только у текущей сессии", async () => {
  const song = list[0];
  const pin = { trackId: song.id, campaignId: "c", relation: "pinned" as const };
  const existing = [{ ...pin, id: "p", documentId: "d" }, { ...pin, id: "x", documentId: "other" }];
  vi.mocked(audioApi.links).mockResolvedValue(existing);
  const link = vi.spyOn(audioApi, "link").mockResolvedValue({ ...pin, id: "new", documentId: "s" });
  const unlink = vi.spyOn(audioApi, "unlink").mockResolvedValue({ deleted: true });
  const content = { content: [{ type: "paragraph", content: [{ type: "text", text: "Приходит барон" }] }] };
  render(<SessionSounds session={{ id: "s", campaignId: "c" }} content={content}
    documents={[{ id: "d", title: "Барон", type: "npc" }]} />);
  await waitFor(() => expect(screen.getByText("Выбрать звуки")).toBeEnabled());
  fireEvent.click(screen.getByText("Выбрать звуки"));
  expect(await screen.findByText(/Тема из плана «Барон»/)).toBeVisible();
  const box = screen.getByRole("button", { name: "Выбрать Трек 1", pressed: false });
  expect(box.closest('[role="listitem"]')).toHaveTextContent("Тема из плана «Барон»");
  fireEvent.click(box);
  await waitFor(() => expect(box).toHaveAttribute("aria-pressed", "true"));
  expect(link).toHaveBeenCalledWith("c", song.id, "pinned", "s");
  fireEvent.click(box);
  await waitFor(() => expect(box).toHaveAttribute("aria-pressed", "false"));
  expect(unlink).toHaveBeenCalledWith("c", "new");
});

it("кнопки встречи запускают музыку, фон и эффект без ИИ, не показывают чужие и скрытые треки", async () => {
  const items = [track(1), { ...track(2), kind: "ambient" as const }, { ...track(3), kind: "effect" as const }, track(4), track(5)];
  const suggest = vi.spyOn(audioApi, "suggest");
  vi.mocked(audioApi.links).mockResolvedValue([
    ...items.map((t, i) => ({ id: t.id, documentId: i === 3 ? "other" : "s", campaignId: "c", trackId: t.id, relation: "pinned" as const })),
    { id: "x", documentId: null, campaignId: "c", trackId: items[4].id, relation: "excluded" },
    { id: "hidden", documentId: "s", campaignId: "c", trackId: "missing", relation: "pinned" },
  ]);
  const { play, playing, rerender } = await game(items);
  expect(play).not.toHaveBeenCalled();
  const buttons = within(playerTools().getByRole("group", { name: "Звук встречи" })).getAllByRole("button");
  expect(buttons).toHaveLength(3);
  for (const button of buttons) fireEvent.click(button);
  await tick(1000);
  expect(playing.size).toBe(3);
  expect(buttons[1]).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(buttons[1]);
  await tick(1000);
  expect(playing.size).toBe(2);
  expect(suggest).not.toHaveBeenCalled();
  rerender(<AudioPlayer campaignId="c" sessionId="other" />);
  const other = within(playerTools().getByRole("group", { name: "Звук встречи" }));
  expect(other.getAllByRole("button")).toHaveLength(1);
  expect(other.getByText(/Трек 4/)).toBeInTheDocument();
});

it("переходит в бой сразу после ручного выбора и не повторяет недавно сыгранную тему", async () => {
  const song = track(2);
  vi.mocked(audioApi.links).mockResolvedValue([{ id: "p", trackId: song.id, campaignId: "c", documentId: "d", relation: "pinned" }]);
  const { playing } = await game([track(1), song, track(3)]);
  press("Воспроизвести");
  fireEvent.click(playerTools().getByLabelText("Повторять трек"));
  fireEvent.keyDown(window, { key: "Escape" });
  scene("combat", ["d"]);
  await tick(3000);
  expect(screen.getByText("Трек 2")).toBeInTheDocument();
  expect([...playing][0].loop).toBe(false);
  fireEvent.ended([...playing][0]);
  await tick(3000);
  expect(screen.getByText("Трек 3")).toBeInTheDocument();
  const file = [...playing][0];
  file.currentTime = 10;
  fireEvent.ended(file);
  expect(file.currentTime).toBe(0);
  expect(playerTools().getByLabelText("Повторять трек")).toBeChecked();
});

it("открывает связи поверх выбора трека и возвращает фокус по одному уровню за Esc", async () => {
  const { rerender } = await game(list);
  rerender(<AudioPlayer campaignId="c" sessionId="s" documents={[{ id: "d", title: "Барон" }]} />);
  fireEvent.click(playerTools().getByLabelText("Выбрать трек"));
  expect(screen.queryByRole("dialog", { name: "Управление музыкой" })).toBeNull();
  const picker = screen.getByRole("dialog", { name: "Выбрать трек" });
  const links = within(picker).getByLabelText("Связи · Трек 1");
  fireEvent.click(links);
  const card = screen.getByLabelText("Закрепить за карточкой");
  fireEvent.click(card);
  expect(screen.getByRole("option", { name: "Барон" })).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(card).toHaveFocus();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(links).toHaveFocus();
  expect(picker).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Управление музыкой")).toHaveFocus();
});

it("при обновлении времени не читает список фонотеки повторно", async () => {
  const items = Array.from({ length: 500 }, (_, i) => track(i + 1));
  const title = vi.fn(() => "Первая запись");
  Object.defineProperty(items[0], "title", { get: title });
  const { playing } = await game(items);
  press("Воспроизвести");
  title.mockClear();
  fireEvent.click(playerTools().getByLabelText("Выбрать трек"));
  expect(title).toHaveBeenCalled();
  title.mockClear();
  const file = [...playing][0];
  file.currentTime = 4;
  fireEvent.timeUpdate(file);
  expect(title).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(playerTools().getByText("0:04")).toBeVisible();
  title.mockClear();
  file.currentTime = 5;
  fireEvent.timeUpdate(file);
  expect(screen.getByText("0:05")).toBeVisible();
  expect(title).not.toHaveBeenCalled();
});

it("пропуск не подтверждает метки, при ошибке остаётся тот же трек и исправление можно повторить", async () => {
  const patch = vi.spyOn(audioApi, "patch").mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ ...list[1], tagsConfirmed: true });
  render(<MusicPage />);
  fireEvent.click(await screen.findByText("Проверить метки · 2"));
  expect(screen.getByLabelText("Прослушивание")).toHaveAttribute("src", audioApi.file(list[0].id));
  fireEvent.click(screen.getByText("Пропустить"));
  expect(patch).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Прослушивание")).toHaveAttribute("src", audioApi.file(list[1].id));
  fireEvent.click(screen.getByText("Подтвердить и дальше"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Проверьте сервер");
  expect(screen.getByText("Проверить метки · 1")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Музыка · Бой/ }));
  const modal = within(screen.getByRole("dialog"));
  fireEvent.click(modal.getByText("Таверна"));
  fireEvent.click(modal.getByRole("button", { name: "4" }));
  fireEvent.click(modal.getByText("Сохранить"));
  expect(await screen.findByText("Пропущено треков · 1")).toBeVisible();
  expect(patch).toHaveBeenLastCalledWith(list[1].id, expect.objectContaining({
    tags: expect.objectContaining({ scenes: ["combat", "tavern"], energy: 4 }), tagsConfirmed: true,
  }));
  expect(screen.queryByLabelText("Прослушивание")).toBeNull();
  fireEvent.click(screen.getByText("К трекам"));
  fireEvent.click(screen.getByText("Проверить метки · 1"));
  expect(screen.getByLabelText("Прослушивание")).toHaveAttribute("src", audioApi.file(list[0].id));
});

it("применяет фильтры только после подтверждения, снимает чип и перематывает прослушивание", async () => {
  render(<MusicPage />);
  fireEvent.click(await screen.findByLabelText("Слушать Трек 1"));
  const file = screen.getByLabelText("Прослушивание") as HTMLAudioElement;
  Object.defineProperty(file, "duration", { value: 10 });
  fireEvent.loadedMetadata(file);
  fireEvent.change(screen.getByLabelText("Перемотка"), { target: { value: "7" } });
  expect(file.currentTime).toBe(7);
  fireEvent.click(screen.getByLabelText("Слушать Трек 2"));
  expect(screen.getByLabelText("Перемотка")).toBeDisabled();
  expect(screen.getByLabelText("Перемотка")).toHaveValue("0");
  fireEvent.error(screen.getByLabelText("Прослушивание"));
  expect(screen.getByText(/Не удалось воспроизвести трек/)).toBeVisible();
  fireEvent.click(screen.getByLabelText("Закрыть ошибку прослушивания"));
  expect(screen.queryByText(/Не удалось воспроизвести трек/)).toBeNull();
  expect(screen.getByLabelText("Слушать Трек 1")).toBeEnabled();
  expect(screen.getByLabelText("Слушать Трек 2")).toBeEnabled();
  fireEvent.click(screen.getByText("Фильтры"));
  select("Сцена", "Бой");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  fireEvent.click(screen.getByText("Фильтры"));
  select("Сцена", "Бой");
  fireEvent.click(screen.getByText("Показать треки"));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("Убрать фильтр · Бой"));
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

it("сокращает название фона до скобки и сохраняет полное название на кнопке", async () => {
  const title = "Гул таверны (разговоры и звон посуды)";
  await game([track(1), { ...track(3), kind: "ambient", title }, { ...track(4), kind: "ambient", title: "(Ветер)" }]);
  const tools = playerTools();
  const sound = tools.getByRole("button", { name: title });
  expect(sound).toHaveAttribute("title", title);
  expect(sound.textContent).toBe("Гул таверны");
  expect(tools.getByText("(Ветер)")).toBeVisible();
  fireEvent.click(sound);
  fireEvent.click(tools.getByText("Все звуки"));
  expect(tools.getByRole("button", { name: title })).toHaveAttribute("aria-pressed", "true");
  expect(tools.getByTitle(title).textContent).toBe("Гул таверны");
  expect(tools.getAllByRole("listitem")).toHaveLength(2);
  expect(tools.getByLabelText("Остановить " + title)).toBeEnabled();
});
