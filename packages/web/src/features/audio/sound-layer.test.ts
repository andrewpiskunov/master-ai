import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AudioTrack } from "@master-ai/shared";
import { SoundLayer } from "./sound-layer.js";

function track(id: string, kind = "ambient", size = 11 * 1024 * 1024) {
  return { id, title: id, kind, size, source: "bundle", durationMs: 2000, loudness: -24 } as AudioTrack;
}

const changed = vi.fn();
const error = vi.fn();
let layer: SoundLayer;
let media: HTMLAudioElement[];

beforeEach(() => {
  vi.useFakeTimers();
  layer = new SoundLayer(0.6, changed, error);
  media = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLAudioElement) {
    media.push(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  layer.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("ограничивает фон тремя треками, запускает эффект один раз, регулирует громкость и плавно выключает", async () => {
  for (const id of ["1", "2", "3", "4"]) layer.toggle(track(id));
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("трёх"));
  expect(media.map((item) => item.loop)).toEqual([true, true, true]);
  layer.toggle(track("5", "effect"));
  layer.toggle(track("6", "music"));
  expect(media).toHaveLength(4);
  expect(media[3].loop).toBe(false);
  await vi.advanceTimersByTimeAsync(500);
  expect(media[0].volume).toBe(0.3);
  layer.setVolume(0.4);
  expect(media[0].volume).toBe(0.2);
  expect(media[3].volume).toBe(0.4);
  media[3].dispatchEvent(new Event("ended"));
  expect(changed).toHaveBeenLastCalledWith(["1", "2", "3"]);
  await vi.advanceTimersByTimeAsync(500);
  layer.toggle(track("2"));
  expect(changed).toHaveBeenLastCalledWith(["1", "3"]);
  await vi.advanceTimersByTimeAsync(500);
  expect(media[1].volume).toBeCloseTo(0.2);
  expect(media[0].volume).toBe(0.4);
  layer.toggle(track("4"));
  expect(changed).toHaveBeenLastCalledWith(["1", "3", "4"]);
  layer.stopAll();
  await vi.advanceTimersByTimeAsync(1000);
  expect(changed).toHaveBeenLastCalledWith([]);
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(5);
  expect(vi.getTimerCount()).toBe(0);
});

function bufferContext() {
  const source = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), loop: false };
  const gain = { gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() };
  const decode = vi.fn(async () => ({}));
  const close = vi.fn();
  vi.stubGlobal("AudioContext", class {
    createBufferSource = () => source;
    createGain = () => gain;
    resume = vi.fn();
    close = close;
    decodeAudioData = decode;
  });
  const fetch = vi.fn(async () => new Response(new Uint8Array(8)));
  vi.stubGlobal("fetch", fetch);
  return { source, gain, close, decode, fetch };
}

it("зацикливает буфер до 10 МБ включительно, при выходе останавливает без задержки", async () => {
  const { source, gain, close, fetch } = bufferContext();
  layer.toggle(track("rain", "ambient", 10 * 1024 * 1024));
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledWith("/api/audio/tracks/rain/file", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(source.loop).toBe(true);
  expect(source.start).toHaveBeenCalledOnce();
  expect(gain.gain.value).toBe(0.6);
  layer.destroy();
  expect(source.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(media).toHaveLength(0);
});

it("игнорирует отменённое декодирование и освобождает место после ошибки", async () => {
  const { source, decode } = bufferContext();
  let resolve!: (buffer: object) => void;
  decode.mockImplementationOnce(() => new Promise((ok) => { resolve = ok; })).mockRejectedValueOnce(Error());
  const rain = track("rain", "ambient", 500);
  layer.toggle(rain);
  await vi.advanceTimersByTimeAsync(0);
  layer.toggle(rain);
  resolve({});
  await vi.advanceTimersByTimeAsync(0);
  expect(source.start).not.toHaveBeenCalled();
  layer.toggle(rain);
  await vi.advanceTimersByTimeAsync(0);
  expect(changed).toHaveBeenLastCalledWith([]);
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("Проверьте файл"));
});
