import { createRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GameSystemSchema, LiveAnalysisSchema, LiveStateSchema, parseCombat, tableCue, type Document, type LiveSettings } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { LiveMode, type LiveControl } from "./LiveMode.js";
import { fakeAudio, fakeStream, resetAudio, savedSpeech } from "./capture/media.test-utils.js";

vi.mock("../../api/live.js");
vi.mock("../../api/speech.js");
vi.mock("../../api/systems.js");

const start = Date.now();
const time = (seconds: number) => new Date(start + seconds * 1000).toISOString();
const dnd = { id: "dnd5e", definition: GameSystemSchema.parse({ meta: { name: "D&D" }, core: "", turnOrder: { kind: "initiative" },
  tracks: [{ id: "hp", kind: "number", name: "Хиты", max: 10, direction: "down" }] }) };
const wolf: Document = { id: "w", type: "npc", title: "Волк", campaignId: "c", status: null, createdAt: time(0), updatedAt: time(0), contentJson: null, fields: {} };
const props = { sessionId: "s", documents: [wolf], playerView: false, system: dnd, combat: parseCombat(null, dnd), onCombat: vi.fn() };
const answer = LiveAnalysisSchema.parse({ status: "done", scene: {} });
const details = (focus: string) => ({ focus, activity: focus, danger: 3, important: false });
function state(settings: Partial<LiveSettings> = {}, extra = {}) {
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings, scene: {}, events: [], utterances: [], ...extra }));
}
let audio: ReturnType<typeof fakeAudio>;
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  audio = fakeAudio();
  audio.getUserMedia.mockResolvedValue(fakeStream().stream);
  state();
  vi.mocked(speechApi.get).mockResolvedValue(savedSpeech);
  vi.mocked(liveApi.analyze).mockResolvedValue(answer);
});
afterEach(() => { vi.useRealTimers(); resetAudio(); });

it("запись в журнал разбирает без микрофона, обычную реплику чата — нет, при выключенных подсказках молчит", async () => {
  const view = render(<LiveMode {...props} action={{ id: "chat", text: "Что дальше?", at: time(0) }} />);
  await act(async () => {});
  expect(liveApi.analyze).not.toHaveBeenCalled();
  view.rerender(<LiveMode {...props} action={{ id: "note", text: "Паром ушёл", at: time(1), note: true }} />);
  await waitFor(() => expect(liveApi.analyze).toHaveBeenCalledOnce());
  view.unmount();
  state({ hints: false });
  const quiet = render(<LiveMode {...props} />);
  await act(async () => {});
  quiet.rerender(<LiveMode {...props} action={{ id: "later", text: "Паром вернулся", at: time(2), note: true }} />);
  await act(async () => {});
  expect(liveApi.analyze).toHaveBeenCalledOnce();
});

it("просьба «Подсказать» работает без микрофона и сообщает о пустом ответе", async () => {
  const control = createRef<LiveControl>();
  const refresh = vi.fn();
  render(<LiveMode {...props} controlRef={control} suggestions={{ refresh, items: [], loaded: true, setWaiting: vi.fn() } as never} />);
  await waitFor(() => expect(control.current).not.toBeNull());
  expect(control.current!.helper).toMatchObject({ nothing: false, error: "", busy: false });
  await act(async () => control.current!.helper.ask());
  expect(liveApi.analyze).toHaveBeenCalledWith("s", true, expect.any(AbortSignal));
  expect(control.current!.helper.nothing).toBe(true);
  expect(refresh).toHaveBeenCalled();
  vi.mocked(liveApi.analyze).mockResolvedValueOnce({ ...answer, suggested: 2 });
  await act(async () => control.current!.helper.ask());
  expect(control.current!.helper.nothing).toBe(false);
  vi.mocked(liveApi.analyze).mockRejectedValueOnce(new Error());
  await act(async () => control.current!.helper.ask());
  expect(control.current!.helper.error).not.toBe("");
});

it("совет о ситуации и вопрос о встрече переживают следующие фразы, новая сцена их снимает", async () => {
  const at = (id: string, text: string, n: number, key?: string, documents?: string[]) => <LiveMode {...props} action={{ id, text, at: time(n), documents,
    ...(key && { cue: tableCue(key), details: details(key) }) }} />;
  const view = render(at("1", "Вас окружают волки", 1, "surround", ["w"]));
  const advice = await screen.findByRole("region", { name: "Ситуация за столом" });
  const meeting = screen.getByRole("region", { name: "Встреча" });
  expect(meeting).toHaveTextContent("Волк");
  for (const [n, text] of ["Кто-нибудь будет чай?", "А сколько у меня стрел?"].entries()) view.rerender(at("talk" + n, text, 2 + n));
  expect(advice).toBeInTheDocument();
  expect(meeting).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Пропустить" }));
  expect(screen.queryByRole("region", { name: "Встреча" })).toBeNull();
  // Мастер уже ответил, что эти волки не в счёт.
  view.rerender(at("again", "Волки воют за деревьями", 5, undefined, ["w"]));
  expect(screen.queryByRole("region", { name: "Встреча" })).toBeNull();
  view.rerender(at("road", "Вы отправляетесь в путь", 6, "travel"));
  expect(screen.queryByRole("region", { name: "Ситуация за столом" })?.textContent ?? "").not.toBe(advice.textContent);
});

it("после перезагрузки страницы возвращает совет недавней сцены, а вчерашней — нет", async () => {
  const scene = (minutes: number) => ({ scene: { documents: ["w"], details: details("surround"),
    lastSignal: { key: "surround", id: "x", at: new Date(Date.now() - minutes * 60_000).toISOString() } } });
  state({}, scene(5));
  const view = render(<LiveMode {...props} />);
  expect(await screen.findByRole("region", { name: "Ситуация за столом" })).toBeVisible();
  view.unmount();
  state({}, scene(60 * 20));
  render(<LiveMode {...props} />);
  await act(async () => {});
  expect(screen.queryByRole("region", { name: "Ситуация за столом" })).toBeNull();
});

it.each([
  ["после двух с половиной минут тишины просит ход", {}, 1],
  ["не вмешивается, если варианты выключены", { mute: ["idea"] }, 0],
])("%s", async (_, settings, calls) => {
  state(settings as Partial<LiveSettings>);
  const said = { id: "u", sessionId: "s", source: "gm" as const, speaker: null, text: "Что вы делаете?", relevant: true, startedAt: "", endedAt: "" };
  vi.mocked(liveApi.recognize).mockImplementation(async () => {
    const now = new Date().toISOString();
    return { utterance: { ...said, startedAt: now, endedAt: now }, skipped: null, replacedIds: [] };
  });
  render(<LiveMode {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Включить голос" }));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Начать слушать" })); });
  await act(async () => audio.talk());
  await act(async () => { await vi.advanceTimersByTimeAsync(140_000); });
  const lulls = () => vi.mocked(liveApi.analyze).mock.calls.filter((call) => call[3]).length;
  expect(lulls()).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(lulls()).toBe(calls);
  // Дальше тишина означает перерыв, и второй раз об одном и том же помощник не спрашивает.
  await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60_000); });
  expect(lulls()).toBe(calls);
});
