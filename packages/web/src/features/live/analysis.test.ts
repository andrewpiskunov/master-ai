import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Analysis } from "./analysis.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("срочный вопрос ждёт паузы, ограничен 8 секундами и сдвигает очередной анализ", async () => {
  const analyze = vi.fn().mockResolvedValue({ status: "done", pending: 0 });
  const loop = new Analysis(20, analyze, vi.fn(), vi.fn());
  loop.received();
  await vi.advanceTimersByTimeAsync(1000);
  loop.speech("gm", true);
  loop.received(Date.now(), true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(analyze).toHaveBeenCalledOnce();
  loop.speech("gm", false);
  await vi.advanceTimersByTimeAsync(0);
  expect(analyze).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
  loop.received(Date.now(), true);
  loop.received(Date.now(), true);
  await vi.advanceTimersByTimeAsync(7999);
  expect(analyze).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(analyze).toHaveBeenCalledTimes(3);
  loop.received();
  await vi.advanceTimersByTimeAsync(19999);
  expect(analyze).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(analyze.mock.calls.map(([force]) => force)).toEqual([false, true, true, false]);
});

it("срочный вопрос повторяется после занятости и не обходит паузу после сбоя", async () => {
  const analyze = vi.fn().mockResolvedValueOnce({ status: "busy", pending: 1, retryAfterMs: 1200 })
    .mockResolvedValueOnce({ status: "failed", pending: 1, message: "Сбой" })
    .mockResolvedValue({ status: "done", pending: 0 });
  const loop = new Analysis(300, analyze, vi.fn(), vi.fn());
  loop.received(Date.now(), true);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(8000);
  expect(analyze.mock.calls.map(([force]) => force)).toEqual([true, true]);
  loop.received(Date.now(), true);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(analyze).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(analyze).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
});

it("по предыдущей отменяет ожидание, завершение снимает и ручной, и срочный запрос", async () => {
  const analyze = vi.fn().mockResolvedValue({ status: "done", pending: 0 });
  const waiting = vi.fn();
  const loop = new Analysis(20, analyze, vi.fn(), vi.fn(), waiting);
  loop.speech("gm", true);
  loop.ask();
  await loop.ask(true);
  expect(waiting.mock.calls).toEqual([[true], [false]]);
  loop.speech("gm", false);
  loop.received();
  await vi.advanceTimersByTimeAsync(1000);
  expect(analyze).toHaveBeenCalledOnce();
  loop.speech("gm", true);
  loop.ask();
  loop.hold();
  loop.speech("gm", false);
  loop.received(Date.now(), true);
  loop.ask();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledOnce();
});

it("перед завершением дожидается начатого анализа и разбирает хвост по частям без обычного интервала", async () => {
  let release!: () => void;
  const analyze = vi.fn().mockReturnValueOnce(new Promise((resolve) => {
    release = () => resolve({ status: "done", pending: 2 });
  })).mockResolvedValueOnce({ status: "busy", pending: 2 })
    .mockResolvedValueOnce({ status: "done", pending: 1, retryAfterMs: 300_000 })
    .mockResolvedValueOnce({ status: "done", pending: 0 });
  const loop = new Analysis(300, analyze, vi.fn(), vi.fn());
  loop.received();
  await vi.advanceTimersByTimeAsync(0);
  loop.hold();
  loop.received();
  const wait = loop.finish();
  expect(analyze).toHaveBeenCalledOnce();
  release();
  await vi.advanceTimersByTimeAsync(1001);
  expect(await wait).toBe(true);
  expect(analyze.mock.calls.map(([force]) => force)).toEqual([false, true, true, true]);
  expect(vi.getTimerCount()).toBe(0);
});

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

it("учитывает остаток интервала при входе и очередь после анализа даже в тишине", async () => {
  const analyze = vi.fn().mockResolvedValueOnce({ status: "idle", pending: 2, retryAfterMs: 7300 })
    .mockResolvedValueOnce({ status: "busy", pending: 2, retryAfterMs: 1200 })
    .mockResolvedValueOnce({ status: "done", pending: 1, retryAfterMs: 23_000 })
    .mockResolvedValue({ status: "done", pending: 0 });
  const result = vi.fn();
  const loop = new Analysis(20, analyze, result, vi.fn());
  loop.received();
  await vi.advanceTimersByTimeAsync(7299);
  expect(analyze).toHaveBeenCalledOnce();
  expect(result).toHaveBeenCalledWith(expect.objectContaining({ status: "idle" }));
  await vi.advanceTimersByTimeAsync(1200);
  expect(analyze).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(23_000);
  expect(analyze).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(100_000);
  expect(analyze).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});

it("при сбое модели ждёт 30, 60 и 120 секунд, прекращает повторы устаревшей речи", async () => {
  const analyze = vi.fn().mockResolvedValue({ status: "failed", pending: 1, message: "Сбой" });
  const loop = new Analysis(20, analyze, vi.fn(), vi.fn());
  loop.received();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(analyze).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(analyze).toHaveBeenCalledTimes(2);
  loop.received();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(analyze).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(analyze).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});

it("освобождает зависший запрос через 65 секунд даже если провайдер игнорирует отмену", async () => {
  let complete!: () => void;
  const analyze = vi.fn().mockImplementationOnce(() => new Promise((resolve) => {
    complete = () => resolve({ status: "done" });
  })).mockResolvedValue({ status: "done" });
  const result = vi.fn(), status = vi.fn();
  const loop = new Analysis(20, analyze, result, status);
  loop.received();
  await vi.advanceTimersByTimeAsync(64_999);
  expect(analyze.mock.calls[0][1].aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(analyze.mock.calls[0][1].aborted).toBe(true);
  expect(status).toHaveBeenLastCalledWith(false, expect.stringContaining("Нет ответа"));
  await vi.advanceTimersByTimeAsync(30_000);
  complete();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledTimes(2);
  expect(result).toHaveBeenCalledOnce();
});
