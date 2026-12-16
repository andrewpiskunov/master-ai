import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AudioTagsSchema, type AudioTrack } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { audioApi } from "../../api/audio.js";
import { AudioPlayer } from "./AudioPlayer.js";
import { MusicPage } from "./MusicPage.js";
import { UploadTracks } from "./UploadTracks.js";

function track(i: number): AudioTrack {
  return {
    id: crypto.randomUUID(), title: `Трек ${i}`, artist: null, album: null, kind: "music", source: "file",
    tags: AudioTagsSchema.parse({ scenes: i === 1 ? ["tavern"] : ["combat"] }),
    size: null, attribution: null, durationMs: 10000, mimeType: "audio/wav",
    tagsConfirmed: false, createdAt: "", updatedAt: "",
  };
}

const list = [track(1), track(2)];
beforeEach(() => {
  vi.spyOn(audioApi, "list").mockResolvedValue(list);
  vi.spyOn(audioApi, "links").mockResolvedValue([]);
  vi.spyOn(api, "listCampaigns").mockResolvedValue([]);
});
afterEach(() => {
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
  vi.spyOn(audioApi, "list").mockResolvedValue([list[1], list[0], combat]);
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
