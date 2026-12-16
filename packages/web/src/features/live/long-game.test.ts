import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveAnalysisSchema, LiveStateSchema, type Utterance } from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { fakeAudio, fakeStream, resetAudio, savedSpeech } from "./capture/media.test-utils.js";
import { useVoice } from "./useVoice.js";

vi.mock("../../api/live.js");
vi.mock("../../api/speech.js");

afterEach(() => {
  vi.useRealTimers();
  resetAudio();
});

it("четыре часа игры с двумя входами, сном, перезапуском сервера и ошибками модели", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const audio = fakeAudio();
  const a = fakeStream(), b = fakeStream("b");
  audio.getUserMedia.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream).mockResolvedValueOnce(fakeStream("b").stream);
  vi.mocked(speechApi.get).mockResolvedValue(savedSpeech);
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [] }));

  const pending: Utterance[] = [];
  const delivered = new Set<string>();
  const expected = new Set<string>();
  let offline = false, retries = 0, rejected = 0, maxBacklog = 0, maxTimers = 0;
  let duplicates = 0, failed = 0, analyzed = 0, lastStart = -Infinity, shortest = Infinity;
  const recognize = vi.mocked(liveApi.recognize).mockImplementation(async (sessionId, source, start, end, _body, _signal, ids) => {
    if (offline) { retries++; throw new ApiError(502, "Перезапуск"); }
    const key = source + ":" + end;
    if (delivered.has(key)) duplicates++;
    if (end === 14_300 && source === "table") {
      rejected++;
      throw new ApiError(422, "Слишком длинный ответ");
    }
    const utterance = {
      id: ids.fragmentId, sessionId, source, speaker: null, text: key, relevant: null,
      startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString(),
    };
    delivered.add(key);
    pending.push(utterance);
    return { utterance, skipped: null, replacedIds: [] };
  });
  const result = LiveAnalysisSchema.parse({ status: "done", scene: {} });
  vi.mocked(liveApi.analyze).mockImplementation(async () => {
    const now = Date.now();
    shortest = Math.min(shortest, now - lastStart);
    lastStart = now;
    if (offline || (now >= 900_000 && now < 990_000)) {
      failed++;
      return { ...result, status: "failed", pending: pending.length };
    }
    const utterances = pending.splice(0).map((u) => ({ ...u, relevant: true }));
    analyzed += utterances.length;
    return {
      ...result, utterances,
      hints: [{ id: String(now), createdAt: new Date(now).toISOString(), moment: "check", title: "Брод", check: "", rule: null, outcomes: [] }],
    };
  });

  const view = renderHook(() => useVoice("s"));
  await act(async () => {});
  await act(async () => { await view.result.current.start({ gm: "a", table: "b" }); });
  const baseline = vi.getTimerCount();
  let table = 1;
  // Один шаг — три секунды. В тишине достаточно одного кадра для сторожевого таймера.
  for (let i = 1; i <= 4400; i++) {
    await act(async () => {
      vi.advanceTimersByTime(3000);
      if (i === 2200) vi.setSystemTime(Date.now() + 1_200_000);
      offline = i >= 900 && i < 940;
      if (i === 1800) { b.track.onended?.(); table = -1; }
      if (i === 1820) { audio.media.dispatchEvent(new Event("devicechange")); table = 2; return; }
      const talk = i <= 4380 && Math.floor(i * 1000 / 4380) !== Math.floor((i - 1) * 1000 / 4380);
      for (const index of [0, table]) {
        if (index < 0) continue;
        const seconds = (index === 2 ? i - 1820 : i) * 3;
        audio.contexts[index].currentTime = seconds;
        if (!talk) { audio.block(index, seconds * 50 - 1); continue; }
        expected.add((index ? "table:" : "gm:") + (Date.now() - 700));
        audio.talk(index, seconds * 50 - 80);
      }
    });
    // Журнал вызовов заглушки не должен сам удерживать все WAV за четыре часа.
    recognize.mockClear();
    maxBacklog = Math.max(maxBacklog, expected.size - delivered.size - rejected);
    maxTimers = Math.max(maxTimers, vi.getTimerCount());
  }
  expect(Date.now()).toBe(4 * 3600_000);
  expect(expected.size).toBe(1995);
  expect(retries).toBeGreaterThan(0);
  expect(maxBacklog).toBeGreaterThan(10);
  expect(maxBacklog).toBeLessThan(25);
  expect(duplicates).toBe(0);
  expect(view.result.current.lost).toBe(rejected);
  expect(rejected).toBe(1);
  expected.delete("table:14300");
  expect(delivered).toEqual(expected);
  expect(failed).toBeGreaterThanOrEqual(2);
  expect(analyzed).toBe(delivered.size);
  expect(shortest).toBeGreaterThanOrEqual(20_000);
  expect(vi.mocked(liveApi.analyze).mock.calls.length).toBeLessThanOrEqual(720);
  expect(view.result.current.lines).toHaveLength(200);
  expect(view.result.current.hints).toHaveLength(30);
  expect(view.result.current.sending).toBe(false);
  expect(view.result.current.retrying).toBe(false);
  expect(audio.contexts).toHaveLength(3);
  expect(a.track.stop).not.toHaveBeenCalled();
  expect(maxTimers).toBeLessThanOrEqual(baseline + 3);
  expect(vi.getTimerCount()).toBe(baseline);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
}, 20_000);
