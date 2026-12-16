import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Crossfade } from "./crossfade.js";

function deck() {
  return {
    src: "", paused: true, volume: 1, currentTime: 0,
    async play() { this.paused = false; },
    pause() { this.paused = true; },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("сводит треки срочного перехода за 400 мс", async () => {
  const a = deck(), b = deck();
  const player = new Crossfade(a, b, 0.8);
  await player.play("1");
  await player.play("2", 1, 400);
  vi.advanceTimersByTime(200);
  expect([a.volume, b.volume]).toEqual([0.4, 0.4]);
  vi.advanceTimersByTime(200);
  expect([a.volume, b.paused]).toEqual([0.8, true]);
});

it("смешивает два трека 3 секунды с учётом изменений общей громкости", async () => {
  const a = deck(), b = deck();
  const player = new Crossfade(a, b, 0.8);
  await player.play("1");
  expect(b.volume).toBe(0.8);
  await player.play("2");
  expect(a.volume).toBe(0);
  vi.advanceTimersByTime(1500);
  expect([a.volume, b.volume]).toEqual([0.4, 0.4]);
  player.setVolume(0.2);
  expect([a.volume, b.volume]).toEqual([0.1, 0.1]);
  vi.advanceTimersByTime(1500);
  expect(b.paused).toBe(true);
  expect(a.volume).toBe(0.2);
  expect(vi.getTimerCount()).toBe(0);
});

it("применяет поправку громкости к каждому треку отдельно и не превышает предел", async () => {
  const a = deck(), b = deck();
  const player = new Crossfade(a, b, 0.5);
  await player.play("тихий", 4);
  expect(b.volume).toBe(1);
  await player.play("громкий", 0.4);
  vi.advanceTimersByTime(1500);
  expect([a.volume, b.volume]).toEqual([0.1, 0.5]);
  vi.advanceTimersByTime(1500);
  player.setVolume(1);
  expect([a.volume, b.volume]).toEqual([0.4, 0]);
});

it("при быстрых переходах, паузе и возврате звучит только выбранный трек", async () => {
  const a = deck(), b = deck();
  const player = new Crossfade(a, b, 0.7);
  for (const src of ["1", "2", "3", "4"]) {
    await player.play(src);
    vi.advanceTimersByTime(400);
  }
  vi.advanceTimersByTime(3000);
  expect([a, b].filter((d) => !d.paused).map((d) => d.src)).toEqual(["4"]);
  await player.play("5");
  vi.advanceTimersByTime(1900);
  player.pause();
  expect(a.paused && b.paused).toBe(true);
  await player.play();
  vi.advanceTimersByTime(5000);
  expect(player.current).toMatchObject({ src: "5", volume: 0.7, paused: false });
  expect(vi.getTimerCount()).toBe(0);
});

it("игнорирует поздний отказ play и останавливает оба элемента при ошибке активного", async () => {
  const a = deck(), b = deck();
  const player = new Crossfade(a, b, 0.6);
  await player.play("1");
  let reject!: () => void;
  vi.spyOn(a, "play").mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  const pending = player.play("2");
  await player.play("3");
  reject();
  await pending;
  expect(player.current.paused).toBe(false);
  vi.spyOn(a, "play").mockRejectedValueOnce(Error("codec"));
  await expect(player.play("4")).rejects.toThrow("codec");
  expect(a.paused && b.paused).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
