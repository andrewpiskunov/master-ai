import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeAudio, fakeStream, resetAudio } from "./media.test-utils.js";
import { Microphones } from "./microphones.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
  resetAudio();
});

it("после сна восстанавливает аудиочасы, не соединяет речь по разные стороны перерыва", async () => {
  const audio = fakeAudio();
  const stream = fakeStream();
  audio.getUserMedia.mockResolvedValue(stream.stream);
  const emit = vi.fn(), speaking = vi.fn();
  const mic = new Microphones({ gm: "default", table: "" }, vi.fn(), speaking, vi.fn());
  await mic.start(emit);
  audio.talk(0, 0, 0, 45);
  const context = audio.contexts[0];
  context.state = "suspended";
  context.onstatechange?.();
  expect(audio.resume).toHaveBeenCalledTimes(2);
  vi.setSystemTime(90_900);
  context.currentTime = 0.9;
  context.state = "running";
  context.onstatechange?.();
  audio.talk(0, 45);
  audio.talk(0, 125);
  expect(emit.mock.calls.map(([phrase]) => Math.round(phrase.endedAt))).toEqual([900, 91_800, 93_400]);
  expect(speaking.mock.calls.map(([, active]) => active)).toEqual([true, false, true, false, true, false]);
  mic.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("перезапускает зависший вход, отключает старый обработчик, не трогает второй поток", async () => {
  const audio = fakeAudio();
  const a = fakeStream(), b = fakeStream("b");
  audio.getUserMedia.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream).mockResolvedValueOnce(fakeStream().stream);
  const emit = vi.fn(), status = vi.fn();
  const mic = new Microphones({ gm: "a", table: "b" }, vi.fn(), vi.fn(), status);
  await mic.start(emit);
  const stale = audio.ports[0].onmessage;
  audio.talk(0, 0, 0, 45);
  for (let i = 1; i <= 4; i++) {
    await vi.advanceTimersByTimeAsync(2000);
    audio.contexts[1].currentTime = i * 2;
    audio.block(1, i * 100);
  }
  expect(emit).toHaveBeenCalledOnce();
  expect(audio.getUserMedia).toHaveBeenCalledTimes(3);
  expect(a.track.stop).toHaveBeenCalledOnce();
  expect(b.track.stop).not.toHaveBeenCalled();
  expect(audio.ports[0].onmessage).toBeNull();
  expect(status).toHaveBeenLastCalledWith("gm", expect.objectContaining({ state: "connecting" }));
  stale?.({ data: { frame: 0, samples: new Float32Array(320) } });
  audio.talk(2);
  expect(status).toHaveBeenLastCalledWith("gm", { state: "ready" });
  expect(emit).toHaveBeenCalledTimes(2);
  mic.stop();
  audio.media.dispatchEvent(new Event("devicechange"));
  expect(vi.getTimerCount()).toBe(0);
  expect(audio.contexts).toHaveLength(3);
});
