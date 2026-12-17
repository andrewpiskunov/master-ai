import { createRef, useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  GameSystemSchema, LiveAnalysisSchema, LiveStateSchema, parseCombat, tableCue, tableSignal, type Document, type Utterance,
} from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { speechApi } from "../../api/speech.js";
import { systemsApi } from "../../api/systems.js";
import { LiveMode, type LiveControl } from "../live/LiveMode.js";
import { useSuggestions } from "../suggestions/useSuggestions.js";
import { useSuggestionFeed } from "../suggestions/suggestion-feed.js";
import { suggestion } from "../suggestions/suggestions.test-utils.js";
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
  vi.mocked(liveApi.suggestions).mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); resetAudio(); });

function Session({ playerView = false, twins = true }) {
  const [state, setState] = useState(combat);
  const documents = twins ? cards : cards.slice(1);
  const suggestions = useSuggestions("s", () => {});
  const { feed } = useSuggestionFeed(suggestions, { documents, system, combat: state }, null, []);
  return <>
    <LiveMode sessionId="s" system={system} documents={documents} playerView={playerView} combat={state} onCombat={setState} suggestions={suggestions} />
    {!playerView && feed.map((item) => item.node)}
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

it("по результату поиска сразу предлагает встречу с NPC из двух слов без пересказа вопросов", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const monk = { ...cards[0], title: "Багровый монах" };
  const goblin = { ...cards[1], title: "Гоблин" };
  render(<LiveMode sessionId="s" system={dnd} documents={[monk, goblin, cards[2]]} playerView={false}
    combat={parseCombat(null, dnd)} onCombat={vi.fn()} />);
  vi.mocked(liveApi.analyze).mockImplementation(() => new Promise(() => {}));
  vi.mocked(liveApi.recognize)
    .mockResolvedValueOnce({ utterance: { ...line, id: "a", text: "А если в комнате три гоблина?" }, skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: { ...line, id: "b", text: "Перед вами стоит Багровый монах." },
      documents: [monk.id], skipped: null, replacedIds: [] });
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => audio.talk());
  expect(screen.queryByText("Подготовить бой")).toBeNull();
  await act(async () => audio.talk(0, 80));
  fireEvent.click(button("Подготовить бой"));
  expect(screen.getByLabelText("Инициатива · Багровый монах")).toBeVisible();
  expect(screen.queryByLabelText("Инициатива · Гоблин")).toBeNull();
});

it("в текущем бою повторная просьба бросить инициативу не открывает форму поверх чата", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const combat = parseCombat({ combatants: [{ documentId: "2", name: "Лада", init: 18 }] }, dnd);
  const text = "Кидайте инициативу";
  render(<LiveMode sessionId="s" system={dnd} documents={cards} playerView={false} combat={combat} onCombat={vi.fn()}
    action={{ id: "a", text, at, cue: tableSignal(text) }} />);
  await screen.findByRole("button", { name: /К бою|Проверить участников/ });
  expect(screen.queryByText("У кого какая инициатива?")).toBeNull();
});

it("после вытеснения первой реплики из окна расшифровки продолжает предлагать встречи", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const docs = [cards[2], { ...cards[0], title: "Багровый монах" }];
  render(<LiveMode sessionId="s" system={dnd} documents={docs} playerView={false} combat={parseCombat(null, dnd)} onCombat={vi.fn()} />);
  vi.mocked(liveApi.analyze).mockImplementation(() => new Promise(() => {}));
  let n = 0;
  vi.mocked(liveApi.recognize).mockImplementation(async (_, source, start, end) => {
    const last = ++n === 201;
    return { utterance: { ...line, id: String(n), source, startedAt: new Date(start).toISOString(),
      endedAt: new Date(end).toISOString(), text: last ? "Напротив вас Багровый монах." : "Осматриваюсь." },
      documents: last ? ["0"] : [], skipped: null, replacedIds: [] };
  });
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => { for (let i = 0; i <= 200; i++) audio.talk(0, 80 * i); });
  expect(n).toBe(201);
  expect(button("Подготовить бой")).toBeVisible();
});

it("D&D спрашивает инициативу до ответа ИИ, переносит голос игрока и бросок группы NPC после проверки", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const goblin = { ...cards[0], title: "Гоблин", fields: { sheet: { dnd5e: { dex: 16, hp: 7 } } } };
  const docs = [cards[2], goblin, cards[3]];
  const add = vi.fn();
  render(<LiveMode sessionId="s" system={dnd} documents={docs} playerView={false} combat={parseCombat(null, dnd)} onCombat={add} />);
  const seen = { ...line, id: "a", source: "gm" as const, text: "В комнате два гоблина" };
  const start = { ...seen, id: "b", text: "Бандиты бросаются в атаку" };
  const answer = { ...line, id: "c", characterId: "2", text: "У меня семнадцать" };
  vi.mocked(liveApi.analyze).mockImplementation(() => new Promise(() => {}));
  vi.mocked(liveApi.recognize)
    .mockResolvedValueOnce({ utterance: seen, documents: ["0"], skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: start, signal: "combat", skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: answer, skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: { ...start, id: "d", text: "Кидайте инициативу" }, signal: "combat", skipped: null, replacedIds: [] });
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => audio.talk());
  expect(button("Подготовить бой")).toBeVisible();
  expect(screen.getByText(/Гоблин × 2/)).toBeVisible();
  expect(screen.queryByText("У кого какая инициатива?")).toBeNull();
  await act(async () => audio.talk(0, 80));
  expect(screen.getByText("У кого какая инициатива?")).toBeVisible();
  expect(screen.getByLabelText("Количество · Гоблин")).toHaveValue(2);
  expect(screen.queryByLabelText("Свидетель")).toBeNull();
  await act(async () => audio.talk(0, 160));
  expect(screen.getByLabelText("Инициатива · Лада")).toHaveValue(17);
  await act(async () => audio.talk(0, 240));
  expect(screen.getByLabelText("Инициатива · Лада")).toHaveValue(17);
  const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
  try { fireEvent.click(button("Бросить инициативу NPC")); } finally { random.mockRestore(); }
  expect(screen.getByLabelText("Инициатива · Гоблин")).toHaveValue(14);
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(button("Добавить выбранных"));
  expect(add.mock.calls[0][0].combatants).toMatchObject([
    { name: "Лада", documentId: "2", init: 17 },
    { name: "Гоблин 1", init: 14, tracks: { hp: { value: 7 } } },
    { name: "Гоблин 2", init: 14, tracks: { hp: { value: 7 } } },
  ]);
});

it("уточняет пропущенное имя и объединяет названные итоги нескольких участников для проверки", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const tracker = parseCombat({ combatants: [
    { name: "Лада", hp: 8, maxHp: 10 }, { name: "Кай", hp: 6, maxHp: 10 },
  ] }, dnd);
  const change = vi.fn().mockResolvedValue(true);
  const next = (id: string, text: string) => <LiveMode sessionId="s" version={at} system={dnd} documents={cards}
    playerView={false} combat={tracker} onCombat={vi.fn()} change={change} action={{ id, at, text }} />;
  const view = render(next("1", "Лада, осталось пять хитов"));
  await screen.findByText("Лада · Хиты 8 → 5");
  view.rerender(next("2", "У ка сейчас четыре хита"));
  expect(screen.queryByText("Кай · Хиты 6 → 4")).toBeNull();
  expect(screen.getByText("Хиты · 4. У кого?")).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(button("Кай"));
  expect(screen.getByText("Кай · Хиты 6 → 4")).toBeVisible();
  expect(screen.getByText("Лада · Хиты 8 → 5")).toBeVisible();
  view.rerender(next("3", "У Лады теперь 3 хита"));
  expect(screen.queryByText("Лада · Хиты 8 → 5")).toBeNull();
  expect(screen.getByText("Лада · Хиты 8 → 3")).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(button("Применить изменения")); });
  expect(change).toHaveBeenCalledOnce();
  expect(change.mock.calls[0][1].combatants.map((c: { tracks: { hp: { value: number } } }) => c.tracks.hp.value)).toEqual([3, 4]);
});

it("уточняет инициативу с общего входа, оставляет ручную правку и не повторяет вопрос после ответа", () => {
  const dnd = { ...system, id: "dnd5e" };
  const docs = [cards[2], { ...cards[2], id: "4", title: "Мира" }];
  const base = { documents: docs, ids: [], combat: parseCombat(null, dnd), system: dnd, cancel: vi.fn(), add: vi.fn() };
  const spoken = { ...line, text: "У меня семнадцать" };
  const view = render(<SceneCombat {...base} replies={[spoken]} />);
  const first = screen.getByLabelText("Инициатива · Лада");
  const second = screen.getByLabelText("Инициатива · Мира");
  expect(first).toHaveValue(null);
  expect(second).toHaveValue(null);
  expect(screen.getByText("Чья инициатива · 17?")).toBeVisible();
  fireEvent.click(button("Мира"));
  expect(screen.queryByText("Чья инициатива · 17?")).toBeNull();
  expect(second).toHaveValue(17);
  fireEvent.change(second, { target: { value: "16" } });
  view.rerender(<SceneCombat {...base} replies={[spoken, { ...line, text: "Лада." }, { ...line, text: "12." }]} />);
  expect(first).toHaveValue(12);
  expect(second).toHaveValue(16);
  expect(screen.queryByText(/Чья инициатива/)).toBeNull();
  expect(base.add).not.toHaveBeenCalled();
});

it("показывает названный итог хитов до разбора и сообщает ленте, что повторять его в предложении ИИ не нужно", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const tracker = parseCombat({ combatants: [{ documentId: "2", name: "Лада", hp: 8, maxHp: 10 }] }, dnd);
  const change = vi.fn().mockResolvedValue(true);
  const control = createRef<LiveControl>();
  const mode = (current = tracker) => <LiveMode sessionId="s" version={at} system={dnd} documents={cards} playerView={false}
    combat={current} onCombat={vi.fn()} change={change} controlRef={control} />;
  const view = render(mode());
  vi.mocked(liveApi.analyze).mockImplementation(() => new Promise(() => {}));
  vi.mocked(liveApi.recognize)
    .mockResolvedValueOnce({ utterance: { ...line, id: "first", text: "У Лады осталось четыре хита." }, skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: { ...line, id: "second", text: "Лада, теперь 3 хита." }, skipped: null, replacedIds: [] });
  fireEvent.click(button("Включить голос"));
  await screen.findByLabelText("Анализ сцены");
  fireEvent.click(screen.getByLabelText(/Все участники/));
  fireEvent.click(button("Начать слушать"));
  await screen.findByText("Слушаю");
  await act(async () => audio.talk());
  expect(screen.getByText("Лада · Хиты 8 → 4")).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(button("Пропустить"));
  expect(screen.queryByText("Лада · Хиты 8 → 4")).toBeNull();
  // Тот же итог от модели приходит позже. Мастер уже ответил на него.
  expect(control.current!.claimed).toEqual([JSON.stringify({ kind: "track", target: "Лада", track: "hp", value: 4 })]);
  await act(async () => audio.talk(0, 80));
  expect(screen.getByText("Лада · Хиты 8 → 3")).toBeVisible();
  await act(async () => { fireEvent.click(button("Применить изменения")); });
  expect(change).toHaveBeenCalledWith(tracker, expect.objectContaining({ combatants: [expect.objectContaining({
    tracks: { hp: { value: 3, max: 10 } },
  })] }));
  view.rerender(mode(change.mock.calls[0][1]));
  expect(screen.getByText("Бой обновлён")).toBeVisible();
});

it("дополняет состав после объявления боя и не путает инициативу с числом существ", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const docs = [cards[2], { ...cards[0], title: "Багровый монах" }, { ...cards[1], title: "Гоблин" }];
  const props = { sessionId: "s", system: dnd, documents: docs, playerView: false, combat: parseCombat(null, dnd), onCombat: vi.fn() };
  const next = (n: number, text: string) => <LiveMode {...props}
    action={{ id: String(n), text, at: new Date(Date.parse(at) + n * 1000).toISOString(), cue: tableSignal(text) }} />;
  const view = render(next(0, "Кидайте инициативу"));
  const lada = await screen.findByLabelText("Инициатива · Лада");
  fireEvent.change(lada, { target: { value: "16" } });
  view.rerender(next(1, "В комнату врываются два гоблина и Багровый монах"));
  expect(await screen.findByLabelText("Количество · Гоблин")).toHaveValue(2);
  expect(screen.getByLabelText("Инициатива · Багровый монах")).toBeVisible();
  view.rerender(next(2, "Если рядом три орка?"));
  expect(screen.queryByLabelText("Инициатива · Орк")).toBeNull();
  view.rerender(next(3, "Лада 18, гоблин 12"));
  expect(screen.getByLabelText("Количество · Гоблин")).toHaveValue(2);
  expect(screen.getByLabelText("Инициатива · Лада")).toHaveValue(16);
  expect(screen.getByLabelText("Инициатива · Гоблин")).toHaveValue(12);
});

it("из предложения готовит встречу с новым существом без создания карточек", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const add = vi.fn();
  const control = createRef<LiveControl>();
  render(<LiveMode sessionId="s" system={dnd} documents={[cards[2]]} playerView={false} combat={parseCombat(null, dnd)}
    controlRef={control} onCombat={add} />);
  await waitFor(() => expect(control.current?.prepare).toBeDefined());
  act(() => control.current!.prepare!(["Лада", "Соляная гарпия"]));
  // Пока состав собирают, второй сбор не открыть.
  expect(control.current!.prepare).toBeUndefined();
  expect(screen.getByLabelText("Количество · Соляная гарпия")).toHaveValue(1);
  expect(screen.getAllByLabelText("Инициатива · Лада")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Инициатива · Лада"), { target: { value: "16" } });
  fireEvent.change(screen.getByLabelText("Инициатива · Соляная гарпия"), { target: { value: "10" } });
  fireEvent.click(button("Добавить выбранных"));
  expect(add.mock.calls[0][0].combatants).toMatchObject([
    { name: "Лада", init: 16, documentId: "2" }, { name: "Соляная гарпия", init: 10 },
  ]);
  expect(add.mock.calls[0][0].combatants[1].documentId).toBeNull();
});

it("D&D сохраняет ручную поправку, распознаёт несколько имён и не присваивает бросок однофамильцам", () => {
  const dnd = { ...system, id: "dnd5e" };
  const docs = [...cards, { ...cards[2], title: "Эйра", id: "4" }];
  const renderRoster = (text: string) => <SceneCombat ids={["0", "1"]} documents={docs}
    system={dnd} combat={parseCombat(null, dnd)} add={vi.fn()} cancel={vi.fn()} replies={[{ ...line, text }]} />;
  const view = render(renderRoster("Лада 19, Эйра 11, Стражник 14"));
  const player = screen.getByLabelText("Инициатива · Лада");
  expect(player).toHaveValue(19);
  expect(screen.getByLabelText("Инициатива · Эйра")).toHaveValue(11);
  expect(screen.getAllByLabelText(/Инициатива · Стражник/)[0]).toHaveValue(null);
  fireEvent.change(player, { target: { value: "12" } });
  view.rerender(renderRoster("Лада 3, Эйра получает 4 урона"));
  expect(player).toHaveValue(12);
  expect(screen.getByLabelText("Инициатива · Эйра")).toHaveValue(null);
});

it("Alt+H ждёт распознанную фразу и отправляет её ровно раз, правило и лист видны до ответа при закрытой панели", async () => {
  let recognize!: () => void, answer!: () => void;
  vi.mocked(liveApi.recognize).mockReturnValue(new Promise((resolve) => {
    recognize = () => resolve({ utterance: line, skipped: null, replacedIds: [] });
  }));
  vi.mocked(liveApi.analyze).mockReturnValue(new Promise((resolve) => {
    answer = () => {
      vi.mocked(liveApi.suggestions).mockResolvedValue([suggestion({ kind: "check", hint: { id: "h", createdAt: at,
        title: "Задержать дозор", check: "Сила", rule: null, moment: "check", outcomes: [] } })]);
      resolve({ ...result, suggested: 1 });
    };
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
  // Ответ модели не забирает правило и лист, к которым мастер мог уже потянуться.
  expect(screen.getByText("Возможно подходит")).toBeVisible();
  expect((await screen.findByText("Задержать дозор")).closest("article")).toHaveTextContent("Сила");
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

it("болтовня не убирает правило и не вызывает поиска, старая выдача не попадает к следующей фразе", async () => {
  let release!: () => void;
  vi.mocked(systemsApi.search).mockReturnValueOnce(new Promise((resolve) => {
    release = () => resolve([{ id: "r", path: ["Захват"], page: 1, bookTitle: "Книга",
      systemId: "s", bookId: "b", snippet: "Бросьте d20" }]);
  }));
  vi.mocked(liveApi.analyze).mockReturnValue(new Promise(() => {}));
  vi.mocked(liveApi.recognize).mockResolvedValueOnce({ utterance: line, skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: { ...line, id: "2", text: "Кто хочет купить пиццу?" }, skipped: null, replacedIds: [] })
    .mockResolvedValueOnce({ utterance: { ...line, id: "3", text: "Держу врага за руку" }, skipped: null, replacedIds: [] });
  await start(false);
  await act(async () => audio.talk());
  expect(screen.getByText("Возможно подходит")).toBeVisible();
  await act(async () => audio.talk(0, 80));
  expect(systemsApi.search).toHaveBeenCalledOnce();
  expect(screen.getByText("Возможно подходит").parentElement).toHaveTextContent("Хватаю стражника");
  vi.mocked(systemsApi.search).mockReturnValue(new Promise(() => {}));
  await act(async () => audio.talk(0, 160));
  await act(async () => release());
  expect(systemsApi.search).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Возможно подходит").parentElement).toHaveTextContent("Держу врага за руку");
  expect(screen.queryByRole("button", { name: /Захват · с\. 1/ })).toBeNull();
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
it("показывает место, опасность, карточки и возможную проверку только мастеру выбранной системы", async () => {
  const open = vi.fn();
  const action = { id: "c", at, text: "Свидетель обвиняет вас в измене", documents: ["3"], cue: tableCue("accusation"),
    details: { focus: "accusation", activity: "accusation", place: "Королевский дворец", weather: "rain",
      mood: "tense" as const, danger: 2, important: false } };
  const props = { sessionId: "s", playerView: false, documents: cards, openCard: open, action, system: { ...system, id: "dnd5e" } };
  const view = render(<LiveMode {...props} />);
  expect(await screen.findByText("Прозвучало обвинение")).toBeVisible();
  expect(screen.getByText(/Королевский дворец.*Дождь/)).toBeVisible();
  expect(screen.getByText(/опасность 2 из 5/i)).toBeVisible();
  expect(screen.getByText(/Мудрость \(Проницательность\)/)).toBeVisible();
  fireEvent.click(button("Свидетель"));
  expect(open).toHaveBeenCalledWith("3");
  view.rerender(<LiveMode {...props} playerView />);
  expect(screen.queryByText("Прозвучало обвинение")).toBeNull();
  view.rerender(<LiveMode {...props} system={system} />);
  expect(screen.queryByText(/Проницательность/)).toBeNull();
  fireEvent.click(button("Скрыть подсказку о ситуации"));
  expect(screen.queryByText("Прозвучало обвинение")).toBeNull();
});

it("даёт подготовить состав при угрозе без NPC в базе и запрашивает инициативу после атаки", async () => {
  const add = vi.fn();
  const dnd = { ...system, id: "dnd5e" };
  const action = { id: "alert", at, text: "Вас окружают", cue: tableCue("surround"),
    details: { focus: "surround", activity: "surround", danger: 4, important: false } };
  const props = { sessionId: "s", playerView: false, documents: [cards[2]], onCombat: add,
    combat: parseCombat({}, dnd), action, system: dnd };
  const view = render(<LiveMode {...props} />);
  expect(await screen.findByText("Подготовить бой")).toBeVisible();
  expect(screen.queryByText("У кого какая инициатива?")).toBeNull();
  view.rerender(<LiveMode {...props} action={{ id: "go", at, text: "Они атакуют!", cue: tableCue("combat") }} />);
  expect(await screen.findByText("У кого какая инициатива?")).toBeVisible();
  expect(add).not.toHaveBeenCalled();
});

it("отделяет участников схватки от придворных в сцене и сохраняет их карточки", async () => {
  const dnd = { ...system, id: "dnd5e" };
  const court = [cards[2], ...["Король", "Граф", "Стражник"].map((title, i) => ({ ...cards[0], title, id: "n" + i }))];
  const props = { sessionId: "s", playerView: false, documents: court, onCombat: vi.fn(),
    combat: parseCombat({}, dnd), system: dnd };
  function action(key: string, text: string, i: number) {
    return { id: key, text, at: new Date(Date.parse(at) + i * 1000).toISOString(),
      documents: court.map((doc) => doc.id), cue: tableCue(key),
      details: { focus: key, activity: key, site: "palace", place: "Дворец", danger: i, important: false } };
  }
  const view = render(<LiveMode {...props} action={action("audience", "Аудиенция у короля.", 1)} />);
  await screen.findByText("Аудиенция");
  view.rerender(<LiveMode {...props} action={action("accusation", "Граф обвиняет вас в измене.", 2)} />);
  view.rerender(<LiveMode {...props} action={action("surround", "Два стражника окружают вас.", 3)} />);
  const list = await screen.findByRole("region", { name: "Встреча" });
  expect(list).toHaveTextContent("Стражник × 2");
  expect(list).not.toHaveTextContent(/Король|Граф/);
  view.rerender(<LiveMode {...props} action={action("combat", "Король приказывает страже атаковать!", 4)} />);
  expect(await screen.findByText("У кого какая инициатива?")).toBeVisible();
  expect(screen.getByLabelText("Количество · Стражник")).toHaveValue(2);
  expect(screen.queryByLabelText("Инициатива · Король")).toBeNull();
  expect(screen.queryByLabelText("Инициатива · Граф")).toBeNull();
  expect(screen.getByLabelText("Инициатива · Лада")).toBeVisible();
});
