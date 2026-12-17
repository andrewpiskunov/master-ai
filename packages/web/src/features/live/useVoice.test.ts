import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveAnalysisSchema, LiveStateSchema } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { fakeAudio, fakeStream, resetAudio, savedSpeech } from "./capture/media.test-utils.js";
import { useVoice, type Voice } from "./useVoice.js";
import { musicScene } from "../audio/music-scene.js";

vi.mock("../../api/live.js");
vi.mock("../../api/speech.js");

const at = new Date(0).toISOString();
const utterance = { id: "1", sessionId: "s", source: "gm" as const, speaker: null, startedAt: at, endedAt: at, text: "Финал", relevant: null };
const recognized = { utterance, skipped: null, replacedIds: [] };
const done = LiveAnalysisSchema.parse({ status: "done", scene: {}, utterances: [{ ...utterance, relevant: true }] });
const recognize = vi.mocked(liveApi.recognize);
const analyze = vi.mocked(liveApi.analyze);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.resetAllMocks();
  vi.mocked(speechApi.get).mockResolvedValue(savedSpeech);
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [] }));
  recognize.mockResolvedValue(recognized);
  analyze.mockResolvedValue(done);
});

afterEach(() => {
  vi.useRealTimers();
  resetAudio();
});

async function play(players = false) {
  const audio = fakeAudio(), gm = fakeStream(), first = fakeStream("b", "usb"), second = fakeStream("c", "usb");
  audio.getUserMedia.mockResolvedValueOnce(gm.stream).mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
  const { result, unmount } = renderHook(() => useVoice("s"));
  await act(async () => {});
  await act(async () => result.current.start(players ? {
    gm: "a", player1: "b", player2: "c", characters: { player1: "Ли", player2: "Мира" },
  } : { gm: "default" }));
  const skip = new AbortController();
  const report = vi.fn();
  const finish = async () => {
    let promise!: ReturnType<Voice["finish"]>;
    await act(async () => { promise = result.current.finish(report, skip.signal); });
    return { promise };
  };
  return { audio, gm, first, second, result, unmount, report, finish, skip };
}

async function early() {
  vi.mocked(speechApi.get).mockResolvedValue({ ...savedSpeech, active: "gigaam-v4" });
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: { music: true }, scene: {}, events: [], utterances: [] }));
  vi.mocked(liveApi.preview).mockResolvedValue({ signal: "combat" });
  const undo = vi.fn();
  const swap = vi.spyOn(musicScene, "preview").mockReturnValue(undo);
  const { audio, result } = await play();
  let at = 0;
  const feed = (until: number, speaking = true) => act(async () => {
    for (; at < until; at++) audio.block(0, at, at >= 20 && speaking);
  });
  return { feed, result, swap, undo };
}

it.each(["combat", "corrected", "noise", "pause"])("реагирует на три совпавших разбора до конца фразы · %s", async (mode) => {
  const { feed, result, swap, undo } = await early();
  try {
    await feed(55);
    await feed(74);
    expect(swap).not.toHaveBeenCalled();
    await feed(93);
    expect(swap).toHaveBeenCalledWith(expect.objectContaining({ scene: "combat" }), "combat_start");
    expect(recognize).not.toHaveBeenCalled();
    expect(result.current.lines).toEqual([]);
    expect(result.current.combatStart).toBeUndefined();
    expect(analyze).not.toHaveBeenCalled();
    if (mode === "pause") act(() => result.current.stop("paused"));
    else {
      if (mode === "combat") recognize.mockResolvedValue({ ...recognized, signal: "combat" });
      if (mode === "noise") recognize.mockResolvedValue({ ...recognized, utterance: null, skipped: "noise" });
      await feed(120, false);
      expect(recognize).toHaveBeenCalledOnce();
    }
    if (mode === "combat") {
      expect(undo).not.toHaveBeenCalled();
      expect(result.current.combatStart).toEqual([]);
    } else expect(undo).toHaveBeenCalledOnce();
  } finally { swap.mockRestore(); }
});

it.each(["другое место", "устойчивое место", "изменение в процессе"])("сверяет карточку места между прогнозами и окончательным текстом — %s", async (mode) => {
  const { feed, swap, undo } = await early();
  try {
    const first = { signal: "arrival", documents: ["opal"] };
    const other = { signal: "arrival", documents: ["quartz"] };
    vi.mocked(liveApi.preview).mockResolvedValue(first);
    if (mode === "изменение в процессе") vi.mocked(liveApi.preview).mockResolvedValueOnce(other);
    await feed(55);
    await feed(74);
    await feed(93);
    if (mode === "изменение в процессе") {
      expect(swap).not.toHaveBeenCalled();
      return;
    }
    expect(swap).toHaveBeenCalledOnce();
    recognize.mockResolvedValue({ ...recognized, ...(mode === "другое место" ? other : first) });
    await feed(120, false);
    expect(undo).toHaveBeenCalledTimes(mode === "другое место" ? 1 : 0);
  } finally { swap.mockRestore(); }
});

it("отбрасывает запоздалый разбор и не превращает переменчивые гипотезы в событие", async () => {
  const { feed, swap } = await early();
  try {
    vi.mocked(liveApi.preview).mockResolvedValueOnce({}).mockResolvedValueOnce({ signal: "city" });
    await feed(55);
    await feed(74);
    await feed(93);
    await feed(112);
    let done!: (value: { signal: string }) => void;
    vi.mocked(liveApi.preview).mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
    await feed(131);
    await feed(152, false);
    await act(async () => done({ signal: "combat" }));
    expect(recognize).toHaveBeenCalledOnce();
    expect(swap).not.toHaveBeenCalled();
  } finally { swap.mockRestore(); }
});

it("не отправляет черновой звук в облачный API и не пробует прогноз при выключенном подборе", async () => {
  const { audio, result } = await play();
  await act(async () => result.current.save({ ...result.current.settings!, music: true }));
  await act(async () => { for (let i = 0; i < 96; i++) audio.block(0, i, i >= 20); });
  expect(liveApi.preview).not.toHaveBeenCalled();
  act(() => result.current.stop());
  vi.mocked(speechApi.get).mockResolvedValue({ ...savedSpeech, active: "gigaam-v4" });
  const local = await play();
  await act(async () => local.result.current.save({ ...local.result.current.settings!, music: false }));
  await act(async () => { for (let i = 0; i < 96; i++) local.audio.block(0, i, i >= 20); });
  expect(liveApi.preview).not.toHaveBeenCalled();
});

it("пропускает бесполезные запросы перед отправкой, когда для трёх совпадений уже не хватает времени", async () => {
  const { feed, swap } = await early();
  try {
    vi.mocked(liveApi.preview).mockResolvedValue({});
    for (const until of [55, 74, 93, 112, 131]) await feed(until);
    expect(liveApi.preview).toHaveBeenCalledTimes(3);
    await feed(152, false);
    expect(recognize).toHaveBeenCalledOnce();
    expect(swap).not.toHaveBeenCalled();
  } finally { swap.mockRestore(); }
});

it("принимает одновременную речь мастера и двух игроков, обрыв USB не теряет фразу и другие входы", async () => {
  const { audio, gm, first, second, result } = await play(true);
  await act(async () => {
    for (const i of [0, 1, 2]) audio.talk(i, 0, 0, 45);
    first.track.onended?.();
    audio.talk(0, 0, 45);
    audio.talk(2, 0, 45);
  });
  const calls = recognize.mock.calls;
  expect(calls.map((args) => [args[1], args[6].characterId])).toEqual([["table", "Ли"], ["gm", undefined], ["table", "Мира"]]);
  expect(calls[0][6].level).toBeCloseTo(0.079, 2);
  expect(calls[2][6].level).toBe(calls[0][6].level);
  expect(result.current.inputs).toMatchObject({ player1: { state: "lost" }, player2: { state: "ready" }, gm: { state: "ready" } });
  expect(gm.track.stop).not.toHaveBeenCalled();
  expect(second.track.stop).not.toHaveBeenCalled();
  await act(async () => audio.talk(2, 80));
  expect(recognize).toHaveBeenCalledTimes(4);
});

it("дослушивает только начатые фразы, закрывает входы и ждёт фрагмент и последний анализ", async () => {
  const { audio, gm, first, second, finish, result, report, unmount } = await play(true);
  let deliver!: (value: typeof recognized) => void, answer!: (value: typeof done) => void;
  recognize.mockReturnValueOnce(new Promise((resolve) => { deliver = resolve; }));
  analyze.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  act(() => audio.talk(0, 0, 0, 40));
  const { promise } = await finish();
  expect(report).toHaveBeenLastCalledWith({ step: "phrase", remaining: 1 });
  expect(first.track.stop).toHaveBeenCalledOnce();
  expect(second.track.stop).toHaveBeenCalledOnce();
  expect(gm.track.stop).not.toHaveBeenCalled();
  await act(async () => { audio.talk(1); audio.talk(0, 0, 40); });
  expect(gm.track.stop).toHaveBeenCalledOnce();
  expect(report).toHaveBeenLastCalledWith({ step: "recognition", remaining: 1 });
  expect(recognize).toHaveBeenCalledOnce();
  expect(recognize.mock.calls[0][3]).toBe(900);
  expect(analyze).not.toHaveBeenCalled();
  await act(async () => deliver(recognized));
  expect(report).toHaveBeenLastCalledWith({ step: "analysis", remaining: 1 });
  expect(analyze).toHaveBeenCalledWith("s", true, expect.any(AbortSignal));
  await act(async () => answer(done));
  expect(await promise).toEqual({ processed: 1, skipped: 0, analyzed: 1, missed: 0, reason: "done" });
  expect(result.current.lines[0].relevant).toBe(true);
  expect(result.current.phase).toBe("off");
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("через пять секунд завершает незакрытую фразу, после обрыва повторяет с тем же номером", async () => {
  const { audio, gm, finish } = await play();
  recognize.mockRejectedValueOnce(new Error());
  act(() => audio.talk(0, 0, 0, 45));
  const { promise } = await finish();
  await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
  expect(gm.track.stop).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(gm.track.stop).toHaveBeenCalledOnce();
  expect(recognize).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(recognize.mock.calls[1][6].fragmentId).toBe(recognize.mock.calls[0][6].fragmentId);
  expect(await promise).toMatchObject({ processed: 1, skipped: 0, reason: "done" });
  expect(analyze).toHaveBeenCalledOnce();
});

it("общий предел 45 секунд включает ожидание паузы и обрыв связи", async () => {
  const { audio, finish, result } = await play();
  recognize.mockRejectedValue(new Error());
  act(() => audio.talk(0, 0, 0, 45));
  const { promise } = await finish();
  await act(async () => { await vi.advanceTimersByTimeAsync(44_999); });
  expect(result.current.retrying).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(await promise).toMatchObject({ reason: "timeout", processed: 0, skipped: 1 });
  expect(result.current.lost).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["phrase", "recognition", "analysis"])("«Не ждать» во время %s сразу освобождает входы и запросы", async (step) => {
  const { audio, gm, finish, skip, report } = await play();
  if (step === "recognition") recognize.mockReturnValue(new Promise(() => {}));
  analyze.mockReturnValue(new Promise(() => {}));
  act(() => audio.talk(0, 0, 0, step === "phrase" ? 45 : 80));
  const { promise } = await finish();
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ step }));
  await act(async () => skip.abort());
  expect(await promise).toMatchObject({ reason: "skip", skipped: step === "analysis" ? 0 : 1, missed: step === "analysis" ? 1 : 0 });
  expect(gm.track.stop).toHaveBeenCalledOnce();
  if (step === "analysis") expect(analyze.mock.calls[0][2].aborted).toBe(true);
  if (step === "recognition") expect(recognize.mock.calls[0][5].aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("при обычной паузе не дослушивает и не отправляет остаток фразы", async () => {
  const { audio, result } = await play();
  act(() => { audio.talk(0, 0, 0, 45); result.current.stop("paused"); });
  expect(result.current.phase).toBe("paused");
  expect(recognize).not.toHaveBeenCalled();
});

it("отличает сохранённую, но не разобранную реплику от потерянной при отправке", async () => {
  const { audio, finish } = await play();
  analyze.mockRejectedValue(new Error());
  act(() => audio.talk());
  const { promise } = await finish();
  expect(await promise).toEqual({ processed: 1, skipped: 0, analyzed: 0, missed: 1, reason: "failed" });
  expect(vi.getTimerCount()).toBe(0);
});
