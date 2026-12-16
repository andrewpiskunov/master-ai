import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  GameSystemSchema, LiveAnalysisSchema, LiveStateSchema, parseCombat, type Document, type Utterance,
} from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { systemsApi } from "../../api/systems.js";
import { LiveMode } from "../live/LiveMode.js";
import { fakeAudio, fakeStream, resetAudio, savedSpeech } from "../live/capture/media.test-utils.js";
import { relevantRules, speechCue } from "./speech-cue.js";
import { SceneCombat } from "./SceneCombat.js";
import { LocalHint } from "./LocalHint.js";
import { CombatTracker } from "./CombatTracker.js";

vi.mock("../../api/live.js");
vi.mock("../../api/speech.js");
vi.mock("../../api/systems.js");
const at = new Date().toISOString();
const system = { id: "s", definition: GameSystemSchema.parse({
  meta: { name: "Игра" }, core: "", turnOrder: { kind: "initiative" },
  lexicon: [{ term: "Захват / Схваченный", words: ["хватаю", "держу врага"] }, { term: "Богатство", words: ["купить"] }],
  tracks: [{ id: "hp", kind: "number", name: "Хиты", max: 10, direction: "down" }],
}) };
const cards: Document[] = ["Стражник", "Стражник", "Лада", "Свидетель"].map((title, i) => ({
  type: i === 2 ? "pc" : "npc", title, id: String(i), campaignId: "c", status: null, createdAt: at, updatedAt: at,
  contentJson: null, fields: { sheet: { s: { hp: i + 5 } } },
}));
const line: Utterance = { id: "u", sessionId: "s", source: "table", speaker: null, text: "Хватаю стражника",
  relevant: null, startedAt: at, endedAt: at };
const combat = parseCombat({ round: 3, turnId: "p", combatants: [{ id: "p", documentId: "2", name: "Лада", hp: 0 }] }, system);
const result = LiveAnalysisSchema.parse({ status: "done", scene: { documents: cards.map((d) => d.id) }, moment: "combat_start",
  utterances: [{ ...line, relevant: true }] });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
let audio: ReturnType<typeof fakeAudio>;
let mic: ReturnType<typeof fakeStream>;
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  mic = fakeStream();
  audio = fakeAudio();
  audio.getUserMedia.mockResolvedValue(mic.stream);
  vi.mocked(liveApi.state).mockResolvedValue(LiveStateSchema.parse({ settings: {}, scene: {}, events: [], utterances: [] }));
  vi.mocked(speechApi.get).mockResolvedValue(savedSpeech);
  vi.mocked(systemsApi.search).mockResolvedValue([{ id: "r", path: ["Бой", "Захват"], page: 94, bookTitle: "Книга",
    systemId: "s", bookId: "b", snippet: "Бросьте d20" }]);
  vi.mocked(liveApi.analyze).mockResolvedValue(result);
});
afterEach(() => { vi.useRealTimers(); resetAudio(); });

function Session({ playerView = false, twins = true }) {
  const [state, setState] = useState(combat);
  const documents = twins ? cards : cards.slice(1);
  return <>
    <LiveMode sessionId="s" system={system} documents={documents} playerView={playerView} combat={state} onCombat={setState} />
    {!playerView && <CombatTracker combat={state} system={system} candidates={documents} onChange={(next) => setState(next ?? parseCombat(null, system))} />}
  </>;
}

async function start(twins = true) {
  const view = render(<Session twins={twins} />);
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  return view;
}

it("молчит на болтовню, распознаёт вопросы и целые выражения словарика", () => {
  for (const text of ["Кто хочет купить пиццу?", "Спасибо, до завтра", "Не хватает времени", "Проверка связи"]) {
    expect(speechCue(text, system.definition)).toBeUndefined();
  }
  for (const text of ["Какая нужна проверка?", "Бросок!", "Какое правило?", "Инициатива", "Спасбросок", "Держу врага"]) {
    expect(speechCue(text, system.definition)?.urgent).toBe(true);
  }
  const shop = { ...system.definition, lexicon: [{ term: "Торговля", words: ["купить", "деньги"] }] };
  expect(speechCue("Кто хочет купить билеты?", shop)).toMatchObject({ query: "", urgent: false });
});

it("не показывает раздел, где совпала лишь малая часть названия", () => {
  const hit = (title: string) => ({ id: title, path: ["Глава", title], page: 1, bookTitle: "", systemId: "s", bookId: "b", snippet: "" });
  const cue = { query: "Харизма Убеждение Обман какая нужна проверка", terms: ["Обман"], urgent: true };
  expect(relevantRules([hit("Проверки харизмы"), hit("Заклинания домена обмана"), hit("Домен обмана"), hit("Обман")], cue).map((r) => r.id))
    .toEqual(["Проверки харизмы", "Обман"]);
});

it("предлагает в бой героев кампании, даже если модель никого не отметила, но не выбывших", () => {
  const add = vi.fn();
  const documents: Document[] = [...cards, { ...cards[2], id: "dead", title: "Павший", status: "deceased" }];
  render(<SceneCombat ids={[]} documents={documents} combat={parseCombat(null, system)} system={system} add={add} cancel={vi.fn()} />);
  expect(screen.getAllByRole("switch")).toHaveLength(1);
  fireEvent.click(button("Добавить выбранных"));
  expect(add.mock.calls[0][0].combatants).toMatchObject([{ name: "Лада", documentId: "2", side: "Герои" }]);
});

it("Alt+H ждёт распознанную фразу и отправляет её ровно раз, правило и лист видны до ответа при закрытой панели", async () => {
  let recognize!: () => void, answer!: () => void;
  vi.mocked(liveApi.recognize).mockReturnValue(new Promise((resolve) => {
    recognize = () => resolve({ utterance: line, skipped: null, replacedIds: [] });
  }));
  vi.mocked(liveApi.analyze).mockReturnValue(new Promise((resolve) => {
    answer = () => resolve({ ...result, hints: [{ id: "h", createdAt: at, title: "Задержать дозор", check: "Сила",
      rule: null, moment: "check", outcomes: [] }] });
  }));
  const view = await start(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => audio.talk(0, 0, 0, 45));
  for (let i = 0; i < 2; i++) fireEvent.keyDown(window, { code: "KeyH", altKey: true });
  expect(button("Жду конец фразы")).toBeDisabled();
  expect(button("По предыдущей")).toBeEnabled();
  await act(async () => audio.talk(0, 0, 45));
  expect(liveApi.analyze).not.toHaveBeenCalled();
  await act(async () => recognize());
  await screen.findByText("Возможно подходит");
  expect(button(/Книга · Захват · с. 94/)).toBeVisible();
  expect(systemsApi.search).toHaveBeenCalledWith("s", expect.stringContaining("Захват"));
  expect(button(/Лист · Стражник · Хиты 6\/10/)).toBeVisible();
  await waitFor(() => expect(liveApi.analyze).toHaveBeenCalledWith("s", true, expect.any(AbortSignal)));
  await act(async () => answer());
  expect(screen.queryByText("Возможно подходит")).toBeNull();
  expect(screen.getByText("Задержать дозор").closest("article")).toHaveTextContent("Сила");
  expect(liveApi.analyze).toHaveBeenCalledOnce();
  view.rerender(<Session playerView twins={false} />);
  expect(screen.queryByText(/Задержать дозор|Возможно подходит|К бою|Подсказать сейчас/)).toBeNull();
  expect(button("Пауза")).toBeVisible();
});

it("одноимённые карточки занимают обе позиции, нулевые хиты в бою важнее листа, через минуту строка исчезает", async () => {
  vi.useFakeTimers();
  const cue = speechCue(line.text, system.definition)!;
  const state = parseCombat({ combatants: [{ name: "Стражник", documentId: "1", hp: 0 }] }, system);
  await act(async () => { render(<LocalHint line={line} documents={cards} combat={state} system={system} cue={cue} expires={Date.now() + 60_000} />); });
  expect(button(/Лист · Стражник · NPC · №1 · Хиты 5\/10/)).toBeVisible();
  expect(button(/Бой · Стражник · NPC · №2 · Хиты 0\/10/)).toBeVisible();
  act(() => vi.advanceTimersByTime(60_000));
  expect(screen.queryByText("Возможно подходит")).toBeNull();
});

it("старая выдача правил не попадает к следующей фразе, болтовня не вызывает поиска", async () => {
  let release!: () => void;
  vi.mocked(systemsApi.search).mockReturnValueOnce(new Promise((resolve) => {
    release = () => resolve([{ id: "r", path: ["Захват"], page: 1, bookTitle: "Книга",
      systemId: "s", bookId: "b", snippet: "Бросьте d20" }]);
  }));
  vi.mocked(liveApi.analyze).mockReturnValue(new Promise(() => {}));
  vi.mocked(liveApi.recognize).mockResolvedValueOnce({ utterance: line, skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: { ...line, id: "2", text: "Кто хочет купить пиццу?" }, skipped: null, replacedIds: [] });
  await start(false);
  await act(async () => audio.talk());
  expect(screen.getByText("Возможно подходит")).toBeVisible();
  await act(async () => audio.talk(0, 80));
  await act(async () => release());
  expect(systemsApi.search).toHaveBeenCalledOnce();
  expect(screen.queryByText("Возможно подходит")).toBeNull();
});

it("два начала боя без подсказок не дублируют одноимённых NPC и сохраняют ход, шкалы, сторону и микрофон", async () => {
  await start();
  fireEvent.click(button("Слушаю")); fireEvent.click(button("Подсказать сейчас"));
  fireEvent.click(await screen.findByRole("button", { name: "К бою" }));
  expect(screen.getByLabelText("Лада")).toBeDisabled();
  fireEvent.click(button("Лада"));
  expect(screen.getAllByLabelText(/Инициатива ·/)).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("Свидетель"));
  fireEvent.change(screen.getByLabelText("Сторона · Стражник · NPC · №2"), { target: { value: "Союзники" } });
  fireEvent.click(button("Добавить выбранных"));
  expect(screen.getByText("Раунд 3")).toBeVisible();
  expect(button("Лада").closest(".combat-row")).toHaveAttribute("aria-current", "step");
  for (const name of document.querySelectorAll(".combat-name[aria-expanded=false]")) fireEvent.click(name);
  expect(screen.getAllByRole("spinbutton", { name: "Хиты" }).map((node) => (node as HTMLInputElement).value)).toEqual(["0", "5", "6"]);
  fireEvent.click(button("Слушаю"));
  await act(async () => { fireEvent.click(button("Подсказать сейчас")); });
  fireEvent.click(button("К бою"));
  expect(screen.getByLabelText("Сторона · Стражник · NPC · №2")).toHaveValue("Союзники");
  expect(screen.getByLabelText("Стражник · NPC · №1")).toBeDisabled();
  fireEvent.click(button("Добавить выбранных"));
  fireEvent.click(button("Свидетель"));
  expect(screen.getAllByLabelText(/Инициатива ·/)).toHaveLength(4);
  expect(screen.queryByRole("button", { name: "К бою" })).toBeNull();
  expect(mic.track.stop).not.toHaveBeenCalled();
});
