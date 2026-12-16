import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Analysis } from "./analysis.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("ждёт паузу обоих микрофонов и интервал, сохраняет речь во время запроса", async () => {
  let finish!: () => void;
  const analyze = vi.fn().mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ status: "done" });
  })).mockResolvedValue({ status: "done" });
  const loop = new Analysis(20, analyze, vi.fn(), vi.fn());
  loop.speech("table", true);
  loop.received();
  loop.speech("gm", false);
  await vi.advanceTimersByTimeAsync(30000);
  expect(analyze).not.toHaveBeenCalled();
  loop.speech("table", false);
  await vi.advanceTimersByTimeAsync(1);
  loop.received();
  await loop.run(true);
  finish();
  await vi.advanceTimersByTimeAsync(19990);
  expect(analyze).toHaveBeenCalledOnce();
  loop.speech("gm", true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(analyze).toHaveBeenCalledOnce();
  loop.speech("gm", false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(analyze).toHaveBeenCalledTimes(2);
});

it("force обходит интервал, после ошибки продолжает анализ и отменяет таймер на выходе", async () => {
  const analyze = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({ status: "done" });
  const done = vi.fn();
  const loop = new Analysis(20, analyze, done, vi.fn());
  await loop.run(true);
  expect(analyze).toHaveBeenCalledWith(true, expect.any(AbortSignal));
  loop.received();
  await vi.advanceTimersByTimeAsync(20000);
  expect(done).toHaveBeenCalledOnce();
  await loop.run(true);
  expect(done).toHaveBeenCalledTimes(2);
  loop.received();
  loop.stop();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledTimes(3);
});

it("после остановки игнорирует ответ, пришедший вслед за отменой", async () => {
  const analyze = vi.fn().mockResolvedValue({ status: "done" });
  const apply = vi.fn();
  const loop = new Analysis(20, analyze, apply, vi.fn());
  const pending = loop.run(true);
  loop.stop();
  await pending;
  expect(analyze.mock.calls[0][1].aborted).toBe(true);
  expect(apply).not.toHaveBeenCalled();
});
