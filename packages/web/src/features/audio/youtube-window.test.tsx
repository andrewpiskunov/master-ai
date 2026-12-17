import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AudioTrackSchema, type AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { AudioPlayer } from "./AudioPlayer.js";
import { MusicWindow } from "./MusicWindow.js";
import { youtubeWindow } from "./youtube-window.js";

// Каналы одного имени видят сообщения друг друга, но не свои.
class Channel {
  static all = new Set<Channel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) { Channel.all.add(this); }
  postMessage(data: unknown) {
    for (const other of [...Channel.all]) if (other !== this && other.name === this.name) other.onmessage?.({ data });
  }
  close() { Channel.all.delete(this); }
}

type Options = { videoId: string; playerVars: { start: number };
  events: { onReady(): void; onStateChange(e: { data: number }): void; onError(e: { data: number }): void; onAutoplayBlocked(): void } };
const players: Player[] = [];
let time = 0;
class Player {
  playVideo = vi.fn();
  pauseVideo = vi.fn();
  setVolume = vi.fn();
  seekTo = vi.fn();
  loadVideoById = vi.fn();
  cueVideoById = vi.fn();
  getCurrentTime = () => time;
  getDuration = () => 200;
  destroy = vi.fn();
  constructor(target: HTMLElement, readonly options: Options) {
    target.replaceWith(document.createElement("iframe"));
    players.push(this);
  }
}

const video = (i: number): AudioTrack => AudioTrackSchema.parse({
  id: String(i), source: "youtube", kind: "music", externalId: "abcdefghij" + i, sourceUrl: null, title: "Видео " + i,
  artist: null, album: null, mimeType: null, size: null, durationMs: null, loudness: null, attribution: null,
  tags: {}, tagsConfirmed: true, createdAt: "", updatedAt: "",
});
const popup = { closed: false, focus: vi.fn(), close: vi.fn() };

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("YT", { Player });
  vi.spyOn(audioApi, "list").mockResolvedValue([video(1), video(2)]);
  vi.spyOn(audioApi, "links").mockResolvedValue([]);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  popup.closed = false;
  players.length = 0;
  time = 0;
});
afterEach(() => {
  cleanup();
  act(() => youtubeWindow.close());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function start() {
  const game = render(<AudioPlayer campaignId="c" sessionId="s" />);
  await waitFor(() => expect(screen.getByLabelText("Воспроизвести")).toBeEnabled());
  vi.useFakeTimers();
  fireEvent.click(screen.getByLabelText("Воспроизвести"));
  await tick(0);
  ready(players[0]);
  return game;
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
function ready(player: Player) {
  act(() => { player.options.events.onReady(); player.options.events.onStateChange({ data: 1 }); });
}
function openWindow() {
  const address = String(vi.mocked(window.open).mock.calls.at(-1)![0]);
  const page = document.createElement("div");
  document.body.append(page);
  return render(<MemoryRouter initialEntries={[address]}><Routes>
    <Route path="/music-window/:windowId" element={<MusicWindow />} /></Routes></MemoryRouter>, { container: page });
}

it("переносит видео в отдельное окно с того же места, меняет в нём треки и громкость, после закрытия ставит паузу", async () => {
  const game = await start();
  time = 42;
  await tick(500);
  fireEvent.click(within(game.container).getByText("В отдельное окно"));
  expect(window.open).toHaveBeenCalledWith(expect.stringMatching(/^\/music-window\//), expect.any(String), expect.stringContaining("popup"));
  expect(players).toHaveLength(1);
  const page = openWindow();
  await tick(0);
  // В углу плеера больше нет, в окне он открыт на 42-й секунде.
  expect(players[0].destroy).toHaveBeenCalledOnce();
  expect(game.container.querySelector("iframe")).toBeNull();
  expect(players[1].options).toMatchObject({ videoId: "abcdefghij1", playerVars: { start: 42 } });
  ready(players[1]);
  expect(page.container.querySelector("iframe")).not.toBeNull();

  fireEvent.click(within(game.container).getByLabelText("Следующий трек"));
  await tick(3100);
  // Тот же плеер: новому снова понадобилось бы разрешение на звук.
  expect(players).toHaveLength(2);
  expect(players[1].loadVideoById).toHaveBeenCalledWith({ videoId: "abcdefghij2", startSeconds: 0 });
  expect(players[1].setVolume).toHaveBeenLastCalledWith(players[0].setVolume.mock.calls.at(-1)![0]);
  act(() => players[1].options.events.onStateChange({ data: 1 }));
  fireEvent.click(within(game.container).getByLabelText("Пауза"));
  expect(players[1].pauseVideo).toHaveBeenCalled();
  fireEvent.click(within(game.container).getByLabelText("Воспроизвести"));
  act(() => players[1].options.events.onStateChange({ data: 1 }));
  expect(within(game.container).getByLabelText("Пауза")).toBeInTheDocument();

  act(() => { window.dispatchEvent(new Event("pagehide")); });
  await tick(0);
  expect(within(game.container).getByLabelText("Воспроизвести")).toBeInTheDocument();
  expect(players[2].options.videoId).toBe("abcdefghij2");
  act(() => players[2].options.events.onReady());
  expect(players[2].playVideo).not.toHaveBeenCalled();
});

it("замечает закрытие окна без сообщения и объясняет заблокированный звук", async () => {
  const game = await start();
  fireEvent.click(within(game.container).getByText("В отдельное окно"));
  openWindow();
  await tick(0);
  act(() => players[1].options.events.onAutoplayBlocked());
  expect(within(game.container).getByText("Нажмите «Включить звук» в окне YouTube")).toBeInTheDocument();
  act(() => players[1].options.events.onReady());
  fireEvent.click(screen.getByText("Включить звук"));
  expect(players[1].playVideo).toHaveBeenCalled();
  popup.closed = true;
  await tick(1000);
  expect(youtubeWindow.isOpen).toBe(false);
  expect(within(game.container).getByLabelText("Воспроизвести")).toBeInTheDocument();
});

it("сообщает о заблокированном окне и оставляет видео в углу", async () => {
  vi.mocked(window.open).mockReturnValue(null);
  const game = await start();
  fireEvent.click(within(game.container).getByText("В отдельное окно"));
  expect(screen.getByRole("alert")).toHaveTextContent("Разрешите всплывающие окна");
  expect(players[0].destroy).not.toHaveBeenCalled();
  expect(game.container.querySelector("iframe")).not.toBeNull();
});
