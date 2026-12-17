import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AudioTagsSchema, AudioTrackSchema, type AudioTrack } from "@master-ai/shared";
import { TrackPicker } from "./TrackPicker.js";

function track(title: string, source: AudioTrack["source"], tags: Record<string, unknown> = {}): AudioTrack {
  return AudioTrackSchema.parse({
    id: title, source, kind: "music", externalId: null, sourceUrl: null, title, artist: null, album: null, mimeType: null,
    size: null, durationMs: 90_000, loudness: null, attribution: null, tags: AudioTagsSchema.parse(tags), tagsConfirmed: true,
    createdAt: "", updatedAt: "",
  });
}
const tracks = [
  track("Ярость", "bundle", { scenes: ["combat"], moods: ["epic"] }), track("Атака", "file", { scenes: ["combat", "chase"] }),
  track("Кружка", "bundle", { scenes: ["tavern"], moods: ["joyful"] }), track("Без меток", "file"),
];
const props = { tracks, links: [], documents: [], campaignId: "c", history: [], playerView: false };
const headings = () => [...document.querySelectorAll(".picker-group h2")].map((h) => h.textContent);
const titles = () => screen.getAllByRole("listitem").map((row) => row.querySelector("strong")!.textContent);

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("раскладывает треки по сценам и алфавиту, поднимает подходящие сейчас", () => {
  render(<TrackPicker {...props} now={{ scene: "tavern" }} onPlay={vi.fn()} onClose={vi.fn()} />);
  expect(headings()).toEqual(["Подходит сейчас · Таверна1", "Бой2", "Без сцены1"]);
  expect(titles()).toEqual(["Кружка", "Атака", "Ярость", "Без меток"]);
});

it("отделяет свои файлы от комплекта и отбирает по сцене", () => {
  render(<TrackPicker {...props} onPlay={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(screen.getByText("Мои · 2"));
  expect(titles()).toEqual(["Атака", "Без меток"]);
  fireEvent.click(within(screen.getByRole("group", { name: "Сцена" })).getByText("Погоня"));
  expect(titles()).toEqual(["Атака"]);
  fireEvent.click(screen.getByText("YouTube · 0"));
  expect(screen.getByText(/Нет подходящих треков/)).toBeVisible();
});

it("прослушивание не включает трек за столом и приостанавливает игру, кнопка «Включить» включает", () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const onPlay = vi.fn();
  const onListen = vi.fn();
  render(<TrackPicker {...props} onPlay={onPlay} onListen={onListen} onClose={vi.fn()} />);
  fireEvent.click(screen.getByLabelText("Слушать Кружка"));
  expect(onPlay).not.toHaveBeenCalled();
  expect(onListen).toHaveBeenLastCalledWith(true);
  expect(screen.getByLabelText("Прослушивание")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Закрыть прослушивание"));
  expect(onListen).toHaveBeenLastCalledWith(false);
  const row = screen.getByText("Кружка").closest<HTMLElement>("[role=listitem]")!;
  fireEvent.click(within(row).getByText("Включить"));
  expect(onPlay).toHaveBeenCalledWith(tracks[2]);
});
