import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeAudio, fakeCall, fakeStream, resetAudio } from "./media.test-utils.js";
import { Microphones } from "./microphones.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
  resetAudio();
});

it.each([
  ["a", "b", "b", true],
  ["default", "b", "b", false],
  ["a", "default", "default", false],
  ["a", "b", "a", false],
] as const)("входы пульта %s и %s (фактический %s), независимы — %s", async (a, b, actual, separate) => {
  const audio = fakeAudio();
  const first = fakeStream(a, "пульт"), second = fakeStream(actual, "пульт");
  audio.getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  const status = vi.fn();
  const mic = new Microphones({ player1: a, player2: b }, vi.fn(), vi.fn(), status);
  await mic.start(vi.fn());
  expect(audio.ports).toHaveLength(separate ? 2 : 1);
  expect(second.track.stop).toHaveBeenCalledTimes(separate ? 0 : 1);
  expect(status).toHaveBeenCalledWith("player2", expect.objectContaining({ state: separate ? "ready" : "lost" }));
  expect(first.track.stop).not.toHaveBeenCalled();
  mic.stop();
});

it("ждёт нажатия, не захватывает рабочий стол, при отсутствии звука объясняет выбор и освобождает видео", async () => {
  const audio = fakeAudio();
  const silent = fakeCall({ silent: true }), desktop = fakeCall({ surface: "monitor" });
  const getDisplayMedia = vi.fn().mockResolvedValueOnce(silent.stream).mockResolvedValueOnce(desktop.stream);
  Object.assign(audio.media, { getDisplayMedia, getSupportedConstraints: () => ({ restrictOwnAudio: true }) });
  const status = vi.fn();
  const mic = new Microphones({ call: "call" }, vi.fn(), vi.fn(), status);
  await mic.start(vi.fn());
  audio.media.dispatchEvent(new Event("devicechange"));
  expect(getDisplayMedia).not.toHaveBeenCalled();
  const opening = mic.reconnect("call");
  expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
    monitorTypeSurfaces: "exclude", systemAudio: "exclude", windowAudio: "window", audio: { restrictOwnAudio: true },
  }));
  await opening;
  expect(status).toHaveBeenLastCalledWith("call", { state: "lost", message: expect.stringContaining("Передавать звук вкладки") });
  expect(silent.video.stop).toHaveBeenCalledOnce();
  await mic.reconnect("call");
  expect(desktop.video.stop).toHaveBeenCalledOnce();
  expect(desktop.audio.stop).toHaveBeenCalledOnce();
  expect(audio.ports).toHaveLength(0);
  mic.stop();
});

it("если остановка видео гасит звук, повторный выбор сохраняет минимальный кадр до паузы", async () => {
  const audio = fakeAudio();
  const first = fakeCall({ coupled: true }), second = fakeCall({ coupled: true });
  const getDisplayMedia = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  Object.assign(audio.media, { getDisplayMedia });
  const status = vi.fn(), emit = vi.fn();
  const mic = new Microphones({ call: "call" }, vi.fn(), vi.fn(), status);
  await mic.start(emit);
  await mic.reconnect("call");
  expect(getDisplayMedia).toHaveBeenCalledOnce();
  expect(status).toHaveBeenLastCalledWith("call", { state: "lost", message: expect.stringContaining("минимальный кадр") });
  await mic.reconnect("call");
  expect(second.video.stop).not.toHaveBeenCalled();
  expect(second.video.applyConstraints).toHaveBeenCalledWith(expect.objectContaining({ width: { ideal: 1 }, height: { ideal: 1 } }));
  audio.talk();
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ source: "call" }));
  mic.stop();
  expect(second.audio.readyState).toBe("ended");
  expect(second.video.stop).toHaveBeenCalledOnce();
});

it("при прекращении показа отдаёт хвост звонка и продолжает слушать мастера без повторного запроса", async () => {
  const audio = fakeAudio(), gm = fakeStream(), call = fakeCall();
  audio.getUserMedia.mockResolvedValue(gm.stream);
  const getDisplayMedia = vi.fn().mockResolvedValue(call.stream);
  Object.assign(audio.media, { getDisplayMedia });
  const status = vi.fn(), emit = vi.fn();
  const mic = new Microphones({ gm: "default", call: "call" }, vi.fn(), vi.fn(), status);
  await mic.start(emit);
  await mic.reconnect("call");
  expect(call.video.stop).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(900);
  audio.talk(1, 0, 0, 45);
  call.audio.onended?.();
  audio.media.dispatchEvent(new Event("devicechange"));
  audio.talk(0);
  expect(status).toHaveBeenLastCalledWith("call", { state: "lost", message: expect.stringContaining("Показ прекращён") });
  expect(emit.mock.calls.map(([p]) => p.source)).toEqual(["call", "gm"]);
  expect(gm.track.stop).not.toHaveBeenCalled();
  expect(getDisplayMedia).toHaveBeenCalledOnce();
  mic.stop();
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
