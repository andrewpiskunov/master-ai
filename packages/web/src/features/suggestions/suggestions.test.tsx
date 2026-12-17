import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveSettingsSchema, combatChanges, parseCombat, type CombatState, type Document, type Suggestion, type TableAction } from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { musicScene } from "../audio/music-scene.js";
import type { Voice } from "../live/useVoice.js";
import type { Table } from "./SuggestionCard.js";
import type { Helper } from "./SuggestionTray.js";
import { useSuggestionFeed } from "./suggestion-feed.js";
import { useAutoImages } from "./useAutoImages.js";
import { useSuggestions } from "./useSuggestions.js";
import { fakeSuggestions } from "./suggestions.test-utils.js";

vi.mock("../../api/live.js");
const at = new Date().toISOString();
const card = (id: string, type: string, title: string): Document => ({ id, type, title, campaignId: "c", status: null, createdAt: at, updatedAt: at, contentJson: null, fields: {} });
const fisher = { kind: "entity", type: "npc", title: "Еремей", text: "Хромой рыбак у проруби", detail: "Знает короткий путь" } as const;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(button(name)); }); };
const changed = vi.fn();
let offers: ReturnType<typeof fakeSuggestions>;

beforeEach(() => {
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  offers = fakeSuggestions();
});
afterEach(() => { vi.useRealTimers(); });

function Page({ table, helper, claimed = [] }: { table?: Partial<Table>; helper?: Helper; claimed?: string[] }) {
  const suggestions = useSuggestions("s", changed);
  const { feed, tray } = useSuggestionFeed(suggestions, { documents: [], ...table }, helper, claimed);
  return <><main>{feed.map((item) => item.node)}</main>{tray}<button type="button" onClick={() => void suggestions.refresh()}>Обновить</button></>;
}
async function open(props: Parameters<typeof Page>[0] = {}) {
  const view = render(<Page {...props} />);
  await act(async () => {});
  return view;
}
const helper = (extra: Partial<Helper> = {}): Helper => ({ settings: LiveSettingsSchema.parse({}), saving: false, save: vi.fn(),
  busy: false, error: "", ask: vi.fn(), nothing: false, ...extra });

it("нового персонажа создаёт по кнопке с правкой мастера, портрет рисует вместе с карточкой и показывает готовым", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const item = offers.add(fisher, { reason: "Меня зовут Еремей" });
  const openCard = vi.fn();
  await open({ table: { openCard, documents: [card("made", "npc", "Еремей Хромой")] } });
  const offer = within(screen.getByRole("region", { name: "Новый персонаж · Еремей" }));
  expect(offer.getByText("«Меня зовут Еремей»")).toBeVisible();
  expect(offer.getByText("Идея для карточки — Знает короткий путь")).toBeVisible();
  await click("Изменить перед созданием");
  const title = screen.getByLabelText("Название карточки");
  fireEvent.change(title, { target: { value: " " } });
  expect(button("Создать")).toBeDisabled();
  fireEvent.change(title, { target: { value: "Еремей Хромой" } });
  await click("Создать с портретом");
  expect(liveApi.accept).toHaveBeenCalledWith("s", item.id, { title: "Еремей Хромой", text: fisher.text, portrait: true });
  expect(screen.getByText("Рисую изображение карточки…")).toBeVisible();
  offers.set(item.id, { result: { documentId: "made", image: { state: "done", image: { id: "i", name: "Еремей", mimeType: "image/png" } } } });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole("img", { name: "Еремей" })).toBeVisible();
  await click("Открыть");
  expect(openCard).toHaveBeenCalledWith("made");
  expect(changed.mock.calls.map(([next]) => [next.status, next.result.image.state])).toEqual([["accepted", "running"], ["accepted", "done"]]);
  const requests = vi.mocked(liveApi.suggestions).mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(liveApi.suggestions).toHaveBeenCalledTimes(requests);
});

it("связывает существующую карточку, предлагая героев и NPC вместе, и не даёт перерисовать её портрет", async () => {
  const item = offers.add(fisher);
  await open({ table: { openCard: vi.fn(), documents: [card("old", "npc", "Старик"), card("pc", "pc", "Лада"), card("place", "location", "Прорубь")] } });
  await click("Уже есть");
  fireEvent.click(screen.getByLabelText("Выберите карточку"));
  expect(screen.getAllByRole("option").map((node) => node.textContent)).toEqual(["Старик", "Лада"]);
  await act(async () => { fireEvent.click(screen.getByRole("option", { name: "Старик" })); });
  expect(liveApi.accept).toHaveBeenCalledWith("s", item.id, { documentId: "old" });
  expect(screen.getByText("Связано с карточкой · Старик")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Нарисовать" })).toBeNull();
});

it("сбой показывает на той же карточке и даёт повторить", async () => {
  offers.add(fisher);
  vi.mocked(liveApi.accept).mockRejectedValueOnce(new ApiError(409, "Встреча уже завершена."));
  await open();
  await click("Создать");
  expect(within(screen.getByRole("region", { name: /Еремей/ })).getByRole("alert")).toHaveTextContent("Встреча уже завершена.");
  await click("Создать");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Карточка создана · Еремей")).toBeVisible();
});

it("ответ, запрошенный до решения мастера, не возвращает карточку", async () => {
  const item = offers.add(fisher);
  await open();
  let answer!: (items: Suggestion[]) => void, save!: () => void;
  vi.mocked(liveApi.suggestions).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  vi.mocked(liveApi.decide).mockReturnValueOnce(new Promise((resolve) => { save = () => resolve(offers.set(item.id, { status: "dismissed" })); }));
  await click("Обновить");
  await click("Не нужно");
  expect(button("Создать")).toBeDisabled();
  await act(async () => answer([item]));
  await act(async () => save());
  expect(screen.getByText(/Не нужно · Новый персонаж · Еремей/)).toBeVisible();
  // Пропущенный список перечитан после решения.
  expect(liveApi.suggestions).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("button", { name: "Создать" })).toBeNull();
});

it("отклонённое даёт вернуть до перезагрузки, отложенное ждёт в ленте и в панели", async () => {
  offers.add(fisher);
  offers.add({ kind: "idea", title: "Уйти по льду", options: ["Лёд трещит"] });
  const view = await open();
  expect(screen.getByText("Ждут решения · 2")).toBeVisible();
  await act(async () => { fireEvent.click(within(screen.getByRole("region", { name: /Еремей/ })).getByRole("button", { name: "Не нужно" })); });
  await click("Вернуть");
  expect(screen.getByRole("region", { name: /Еремей/ })).toBeVisible();
  await act(async () => { fireEvent.click(within(screen.getByRole("region", { name: /Еремей/ })).getByRole("button", { name: "Не нужно" })); });
  await act(async () => { fireEvent.click(within(screen.getByRole("region", { name: /льду/ })).getByRole("button", { name: "Позже" })); });
  expect(screen.queryByText(/Ждут решения/)).toBeNull();
  view.unmount();
  await open();
  expect(screen.queryByText(/Еремей/)).toBeNull();
  expect(screen.getByText(/Отложено · Ход игры · Уйти по льду/)).toBeVisible();
  fireEvent.click(button("Отложено · 1"));
  fireEvent.click(screen.getByTitle("Ход игры · Уйти по льду"));
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  await click("Вернуться");
  expect(screen.getByText("Ждут решения · 1")).toBeVisible();
});

it("изменение боя применяет, пока трекер прежний, после чужой правки предупреждает, выполненное убирает", async () => {
  const tracker = parseCombat({ combatants: [{ id: "m", name: "Мира", hp: 12, maxHp: 14 }] });
  const actions: TableAction[] = [{ kind: "track", target: "Мира", track: "hp", value: 7 }];
  const { changes } = combatChanges(tracker, actions);
  offers.add({ kind: "combat", actions, changes });
  const change = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const page = (combat: CombatState, claimed?: string[]) => <Page table={{ combat, change }} claimed={claimed} />;
  const view = render(page(tracker));
  await screen.findByRole("region", { name: /Изменения боя/ });
  await click("Применить изменения");
  expect(screen.getByRole("alert")).toHaveTextContent("Изменения не сохранены");
  expect(liveApi.accept).not.toHaveBeenCalled();
  const other = combatChanges(tracker, [{ ...actions[0], value: 10 } as TableAction]).after;
  view.rerender(page(other));
  expect(screen.getByText(/Трекер уже изменился/)).toBeVisible();
  expect(screen.queryByText(/Ждут решения/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Применить изменения" })).toBeNull();
  // Правка другой карточки сессии бой не меняет, и предложение снова годится.
  view.rerender(page(structuredClone(tracker)));
  view.rerender(page(tracker, [JSON.stringify(actions[0])]));
  expect(screen.queryByRole("region", { name: /Изменения боя/ })).toBeNull();
  view.rerender(page(tracker));
  await click("Применить изменения");
  expect(change).toHaveBeenLastCalledWith(tracker, combatChanges(tracker, actions).after);
  view.rerender(page(combatChanges(tracker, actions).after));
  expect(screen.getByText("Бой обновлён")).toBeVisible();
  await click("Закрыть");
  expect(screen.getByText(/Бой обновлён · Мира/)).toBeVisible();
});

it("правит дополнение карточки, записывает только отмеченные факты, вариант хода передаёт в поле сообщения", async () => {
  const edit = offers.add({ kind: "card", documentId: "d", title: "Паром", text: "Верёвка перетёрта" });
  const note = offers.add({ kind: "note", items: [{ id: "a", title: "Паром ушёл", at, important: false }, { id: "b", title: "Стража спит", at, important: false }] });
  const idea = offers.add({ kind: "idea", title: "Тишина у костра", options: ["Из леса выходит волк", "Гаснет огонь"] });
  const develop = vi.fn();
  await open({ table: { develop } });
  await click("Изменить текст");
  fireEvent.change(screen.getByLabelText("Дополнение к карточке Паром"), { target: { value: "Верёвка перерезана" } });
  await click("Дополнить карточку");
  expect(liveApi.accept).toHaveBeenCalledWith("s", edit.id, { text: "Верёвка перерезана" });
  fireEvent.click(screen.getByLabelText("Стража спит"));
  await click("Записать в журнал · 1");
  expect(liveApi.accept).toHaveBeenCalledWith("s", note.id, { ids: ["a"] });
  // Записанное видно в самом журнале, второй раз его повторять незачем.
  expect(screen.queryByText("Паром ушёл")).toBeNull();
  await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Развить" })[1]); });
  expect(develop).toHaveBeenCalledWith("Развей этот ход: Гаснет огонь");
  expect(liveApi.accept).toHaveBeenCalledWith("s", idea.id, undefined);
  expect(screen.getByText("Ход принят · Тишина у костра")).toBeVisible();
});

it("состав передаёт в сбор участников, музыку — плееру", async () => {
  const meeting = offers.add({ kind: "encounter", names: ["Волк", "Лада"] });
  const music = offers.add({ kind: "music", scene: "travel", moods: ["calm"] });
  const prepare = vi.fn(), send = vi.spyOn(musicScene, "send");
  const view = await open({ table: {} });
  expect(screen.getByText("Сбор участников уже открыт.")).toBeVisible();
  view.rerender(<Page table={{ prepare }} />);
  await click("Подготовить бой");
  expect(prepare).toHaveBeenCalledWith(["Волк", "Лада"]);
  await click("Включить музыку");
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ scene: "travel", moods: ["calm"] }), "scene_change", "manual");
  expect(vi.mocked(liveApi.accept).mock.calls.map((call) => call[1])).toEqual([meeting.id, music.id]);
});

it("правку описания не теряет при продолжении речи, после сбоя предлагает повторить, генерацию останавливает", async () => {
  const item = offers.add({ kind: "image", text: "Огромный зал" });
  await open();
  const field = screen.getByLabelText("Описание иллюстрации");
  offers.set(item.id, { data: { kind: "image", text: "Огромный зал. В центре статуя" } });
  await click("Обновить");
  expect(field).toHaveValue("Огромный зал. В центре статуя");
  fireEvent.change(field, { target: { value: "Пустой зал" } });
  offers.set(item.id, { data: { kind: "image", text: "Огромный зал. В центре статуя бога" }, result: { image: { state: "failed", error: "Нет связи с генератором" } } });
  await click("Обновить");
  expect(field).toHaveValue("Пустой зал");
  expect(screen.getByRole("alert")).toHaveTextContent("Нет связи с генератором");
  await click("Повторить");
  expect(liveApi.accept).toHaveBeenCalledWith("s", item.id, { text: "Пустой зал" });
  await click("Остановить генерацию");
  expect(liveApi.stopImage).toHaveBeenCalledWith("s", item.id);
  expect(button("Создать иллюстрацию")).toBeEnabled();
});

it("панель напоминает о проверке пять минут, в ленте она остаётся", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  offers.add({ kind: "check", hint: { id: "h", createdAt: at, moment: "check", title: "Перепрыгнуть ручей", check: "Сила (Атлетика)", rule: null, outcomes: [] } });
  await open();
  expect(screen.getByText("Ждут решения · 1")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000 + 30_000); });
  expect(screen.queryByText(/Ждут решения/)).toBeNull();
  expect(screen.getByRole("article", { name: "Проверка · Перепрыгнуть ручей" })).toBeVisible();
});

it("по просьбе подсказывает, пустой ответ и сбой называет, режимы и пользу показывает в настройках", async () => {
  offers.add(fisher, { status: "accepted" });
  offers.add({ ...fisher, title: "Марфа" }, { status: "dismissed" });
  offers.add({ ...fisher, title: "Гость" });
  const save = vi.fn(), ask = vi.fn();
  const view = await open({ helper: helper({ ask, save }) });
  await click("Подсказать");
  expect(ask).toHaveBeenCalledOnce();
  view.rerender(<Page helper={helper({ busy: true })} />);
  expect(button("Думаю…")).toBeDisabled();
  view.rerender(<Page helper={helper({ nothing: true })} />);
  expect(screen.getByRole("status")).toHaveTextContent("Пока добавить нечего");
  view.rerender(<Page helper={helper({ error: "Нет связи" })} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Нет связи");
  view.rerender(<Page helper={helper({ save })} />);
  await click("Настройки помощника");
  const mode = (group: string) => within(screen.getByRole("group", { name: group }));
  expect(mode("Музыка").getByRole("button", { name: "Сразу" })).toHaveAttribute("aria-pressed", "true");
  expect(mode("Иллюстрации").getByRole("button", { name: "Предлагать" })).toHaveAttribute("aria-pressed", "true");
  expect(mode("Бой").queryByRole("button", { name: "Сразу" })).toBeNull();
  fireEvent.click(mode("Иллюстрации").getByRole("button", { name: "Сразу" }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ autoImages: true }));
  expect(screen.getByText("В этой сессии пригодилось 1 из 2.")).toBeVisible();
});

it("без нажатия рисует только кадры, появившиеся при открытой странице", async () => {
  vi.useFakeTimers();
  offers.add({ kind: "image", text: "Старый кадр" });
  const voice = { settings: LiveSettingsSchema.parse({ autoImages: true }), speaking: false, sending: false } as Voice;
  const { result } = renderHook(() => {
    const suggestions = useSuggestions("s", changed);
    useAutoImages(suggestions, voice, false);
    return suggestions;
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(liveApi.accept).not.toHaveBeenCalled();
  const fresh = offers.add({ kind: "image", text: "Новый кадр" });
  await act(async () => { await result.current.refresh(); });
  expect(result.current.waiting).toBe(fresh.id);
  await act(async () => { await vi.advanceTimersByTimeAsync(850); });
  expect(liveApi.accept).toHaveBeenCalledOnce();
  expect(liveApi.accept).toHaveBeenCalledWith("s", fresh.id, { automatic: true });
});
