import { expect, it } from "vitest";
import { LiveSettingsSchema } from "../schemas/live.js";
import { SuggestionSchema } from "../schemas/suggestions.js";
import { readTableActions } from "../schemas/table-actions.js";
import { activeMode, suggestionMode, suggestionStats, withSuggestionMode } from "./suggestion-modes.js";

const defaults = LiveSettingsSchema.parse({});

it("без спроса по умолчанию меняет только музыку", () => {
  expect((["combat", "check", "card", "idea", "music", "image", "note"] as const).map((g) => suggestionMode(defaults, g)))
    .toEqual(["ask", "ask", "ask", "ask", "auto", "ask", "ask"]);
});

it("переключает вид предложений, не затрагивая остальные", () => {
  const off = withSuggestionMode(defaults, "music", "off");
  expect(off).toMatchObject({ music: false, mute: ["music"], journal: false });
  expect(suggestionMode(off, "music")).toBe("off");
  const auto = withSuggestionMode(withSuggestionMode(off, "idea", "off"), "music", "auto");
  expect(auto).toMatchObject({ music: true, mute: ["idea"] });
  expect(suggestionMode(withSuggestionMode(auto, "idea", "ask"), "idea")).toBe("ask");
  // Общий выключатель подсказок не трогает то, что делается без вопроса.
  const quiet = { ...auto, hints: false };
  expect([activeMode(quiet, "music"), activeMode(quiet, "note"), activeMode(auto, "note")]).toEqual(["auto", "off", "ask"]);
  // Бой всегда подтверждает мастер, даже если в данных окажется что-то иное.
  expect(suggestionMode(withSuggestionMode(defaults, "combat", "auto"), "combat")).toBe("ask");
});

it("считает решения мастера отдельно от выполненного без вопроса и устаревшего", () => {
  const row = (status: string, kind: object, result = {}) => SuggestionSchema.parse({
    id: "1", sessionId: "s", at: "2026-12-16T12:00:00.000Z", status, source: "speech", data: kind, result });
  const pin = { kind: "pin", documentId: "d", title: "Лада" };
  const music = { kind: "music", scene: "combat" };
  const stats = suggestionStats([row("accepted", pin), row("dismissed", pin), row("later", pin), row("new", music),
    row("expired", music), row("accepted", music, { auto: true })]);
  expect([...stats]).toEqual([["card", { accepted: 1, dismissed: 1, waiting: 1 }], ["music", { accepted: 0, dismissed: 0, waiting: 1 }]]);
});

it("принимает от модели новую карточку, дополнение и варианты, подрезая лишнее", () => {
  const actions = readTableActions([
    { kind: "create", type: "npc", title: " Еремей ", text: "Хромой рыбак. ".repeat(200), detail: "", note: "лишнее поле" },
    { kind: "create", type: "pc", title: "Чужой герой", text: "нельзя" },
    { kind: "update", title: "Страж ворот", text: "Пропустил героев за взятку" },
    { kind: "idea", title: "Уйти по льду", options: ["Лёд трещит", "Навстречу идёт обоз", "Видны следы", "Лишний"] },
    { kind: "idea", title: "Пусто", options: [] },
  ]);
  expect(actions.map((a) => a.kind)).toEqual(["create", "update", "idea"]);
  expect(actions[0]).toMatchObject({ title: "Еремей" });
  expect(actions[0]).not.toHaveProperty("note");
  expect((actions[0] as { text: string }).text).toHaveLength(1000);
  expect((actions[2] as { options: string[] }).options).toHaveLength(3);
});
