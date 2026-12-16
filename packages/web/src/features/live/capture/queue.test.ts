import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { wav } from "./wav.js";
import { SpeechQueue } from "./queue.js";

const packet = (end: number) => ({ source: "gm" as const, samples: new Float32Array(2), startedAt: end - 500, endedAt: end });
const noise = { utterance: null, skipped: "noise" as const, replacedIds: [] };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => vi.useRealTimers());

it("пишет RIFF PCM16 16 кГц моно с ограничением пиков", () => {
  const view = new DataView(wav(Float32Array.of(-2, 0, 1.1)));
  expect(view.getUint32(0)).toBe(0x52494646);
  expect(view.getUint16(22, true)).toBe(1);
  expect(view.getUint32(24, true)).toBe(16000);
  expect(view.getUint16(34, true)).toBe(16);
  expect(view.getUint32(40, true)).toBe(6);
  expect([44, 46, 48].map((i) => view.getInt16(i, true))).toEqual([-32768, 0, 32767]);
});

it("повторяет по порядку с исходным временем речи, пропуски не запускают анализ", async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(noise);
  const receive = vi.fn();
  const queue = new SpeechQueue(send, receive, vi.fn());
  queue.enqueue(packet(-1000));
  queue.enqueue(packet(0));
  expect(send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1000);
  expect(send.mock.calls.map(([p]) => p.startedAt)).toEqual([-1500, -1500, -500]);
  expect(receive).not.toHaveBeenCalled();
});

it("считает просроченные фрагменты и после сбоя отправляет только свежие", async () => {
  const send = vi.fn().mockRejectedValue(new Error());
  const notify = vi.fn();
  const queue = new SpeechQueue(send, vi.fn(), notify);
  queue.enqueue(packet(-1000));
  queue.enqueue(packet(0));
  await vi.advanceTimersByTimeAsync(58_000);
  queue.enqueue(packet(58_000));
  await vi.advanceTimersByTimeAsync(1900);
  send.mockResolvedValue(noise);
  await vi.advanceTimersByTimeAsync(300);
  expect(notify.mock.calls.reduce((sum, [, count]) => sum + count, 0)).toBe(2);
  expect(send.mock.calls.at(-1)?.[0].endedAt).toBe(58_000);
});

it("отменяет запрос, освобождает очередь и не принимает запоздалый ответ", async () => {
  const send = vi.fn().mockResolvedValue({ utterance: { text: "Поздно" }, skipped: null });
  const receive = vi.fn();
  const queue = new SpeechQueue(send, receive, vi.fn());
  queue.enqueue(packet(-1000));
  queue.enqueue(packet(0));
  queue.stop();
  expect(send.mock.calls[0][1].aborted).toBe(true);
  await vi.runAllTimersAsync();
  expect(receive).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
});
