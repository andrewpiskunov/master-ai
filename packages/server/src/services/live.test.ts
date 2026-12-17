import { describe, expect, it } from "vitest";
import { createDb } from "../db/client.js";
import { CampaignService } from "./campaigns.js";
import { DocumentService } from "./documents.js";
import { LiveService } from "./live.js";

function setup() {
  const { db, sqlite } = createDb(":memory:");
  const campaign = new CampaignService(db).create({ name: "Проба" });
  const documents = new DocumentService(db);
  const session = documents.create({ campaignId: campaign.id, type: "session", title: "Сессия" });
  const live = new LiveService(db);
  live.saveSettings(session.id, { ...live.settings(session.id), journal: true });
  return { live, documents, session, sqlite };
}
const phrase = (sessionId: string, second: number, text: string) => ({
  sessionId, source: "gm" as const, text,
  startedAt: `2026-12-16T18:00:0${second}.000Z`, endedAt: `2026-12-16T18:00:0${second + 1}.000Z`,
});

describe("LiveService", () => {
  it("использует один контекст для голоса, прогноза, журнала и чата без лишних музыкальных переходов", () => {
    const { live, documents, session } = setup();
    const { id, campaignId } = session;
    const palace = documents.create({ type: "location", campaignId, title: "Янтарный дворец" });
    const court = documents.create({ type: "npc", campaignId, title: "Орвиль" });
    const say = (time: number, text: string) => live.saveSpeech(phrase(id, time, text), 0, String(time));
    const enter = say(0, "Мы входим в Янтарный дворец.");
    expect(enter).toMatchObject({ signal: "palace", documents: [palace.id], details: { place: palace.title } });
    const message = { id: "c1", createdAt: phrase(id, 2, "").startedAt };
    const text = "Орвиль обвиняет вас в измене.";
    expect(live.previewMusic(id, text)).toMatchObject({ signal: "accusation" });
    expect(live.scene(id).lastSignal?.key).toBe("palace");
    const accuse = live.observeMessage(session, message, text);
    expect(accuse).toMatchObject({ signal: "accusation", details: { place: palace.title, danger: 2 } });
    expect(accuse.documents).toEqual(expect.arrayContaining([court.id, palace.id]));
    const rain = say(3, "По стеклу стучат капли дождя.");
    expect(rain.signal).toBeUndefined();
    expect(rain.event).toBeUndefined();
    expect(rain.details).toMatchObject({ weather: "rain", activity: "accusation", place: palace.title });
    expect(live.fragmentResult(id, 0, "3")?.details).toEqual(rain.details);
    expect(live.state(id).scene.lastSignal?.key).toBe("accusation");
    expect(live.state(id).scene.details).toEqual(rain.details);
    expect(say(1, "Вдруг разразилась буря.").details).toBeUndefined();
    expect(say(5, "Стража берёт нас в кольцо.")).toMatchObject({ signal: "surround" });
    expect(say(7, "Вы пришли в библиотеку.")).toMatchObject({ signal: "library", documents: [] });
    expect(live.scene(id).details?.place).toBe("Библиотека");
    live.clearTranscript(id);
    expect(live.scene(id).details).toBeUndefined();
  });

  it("сохраняет уточнение боя, не дублирует начало и не стирает детали при повторе запроса", () => {
    const { live, session: { id } } = setup();
    const fight = live.saveSpeech(phrase(id, 0, "Дракон атакует героев."), 0, "first");
    expect(fight).toMatchObject({ signal: "boss", event: { important: true } });
    expect(live.fragmentResult(id, 0, "first")?.details).toEqual(fight.details);
    const roll = live.saveSpeech(phrase(id, 4, "Критическое попадание."), 0, "hit");
    expect(roll).toMatchObject({ details: { focus: "critical", activity: "boss" } });
    expect(roll.signal).toBeUndefined();
    expect(live.state(id).events).toEqual([fight.event]);
    expect(live.scene(id).lastSignal?.key).toBe("boss");
    expect(live.fragmentResult(id, 0, "first")?.details).toBeUndefined();
  });

  it("определяет место по нескольким деталям из описания текущей кампании и учитывает смену места", () => {
    const { live, session, documents } = setup();
    const create = (title: string, text: string, campaignId = session.campaignId) =>
      documents.create({ type: "location", campaignId, title, contentJson: {
        type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      } });
    const clues = "Лиловая вывеска, медный флюгер, хозяин Базиль";
    create("Другой дом", "Подземелье. " + clues, "foreign");
    create("Кузня", "Кузница, медный флюгер");
    const home = create("Гнездо", "Трактир. " + clues);
    expect(live.saveSpeech(phrase(session.id, 0, "Мы зашли туда, где медный флюгер"), 0, "1").signal).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 3, "Мы вошли под лиловую вывеску, видим флюгер и Базиля"), 0, "2"))
      .toMatchObject({ signal: "tavern", documents: [home.id] });
    create("Зимовье", "Подземелье. " + clues);
    expect(live.saveSpeech(phrase(session.id, 7, "Вошли под лиловую вывеску, видим флюгер и Базиля"), 0, "3").signal).toBeUndefined();
  });
  it("находит место по названию в кампании и берёт обстановку из карточки без совпадения с фразой", () => {
    const { live, session, documents } = setup();
    const place = documents.create({ type: "location", campaignId: session.campaignId, title: "Кривой Якорь",
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Шумный трактир на краю города" }] }] } });
    expect(live.saveSpeech(phrase(session.id, 0, "Что ты знаешь про Кривой Якорь?"), 0, "ask").signal).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 4, "Мы добрались до Кривого Якоря"), 0, "arrive").signal).toBe("tavern");
    expect(live.scene(session.id).documents).toContain(place.id);
    const goal = documents.create({ type: "location", campaignId: session.campaignId, title: "Белый предел" });
    expect(live.saveSpeech(phrase(session.id, 6, "Вышли из Кривого Якоря."), 0, "leave").signal).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 8, "Из Кривого Якоря мы дошли до Белого предела."), 0, "go"))
      .toMatchObject({ signal: "arrival", documents: [goal.id] });
  });

  it("узнаёт переход в авторскую локацию без типовых меток и различает две локации одной обстановки", () => {
    const { live, session, documents } = setup();
    const create = (title: string) => documents.create({ type: "location", campaignId: session.campaignId, title });
    const one = create("Опаловый круг");
    const other = create("Белый предел");
    const say = (n: number, text: string) => live.saveSpeech(phrase(session.id, n, text), 0, String(n));
    expect(say(0, "Расскажите про Опаловый круг.").signal).toBeUndefined();
    expect(say(2, "Мы вышли из Опалового круга.").signal).toBeUndefined();
    expect(say(4, "Герои вошли в Опаловый круг.")).toMatchObject({
      signal: "arrival", documents: [one.id], event: { title: expect.stringContaining(one.title) },
    });
    expect(say(6, "Дошли до Белого предела.")).toMatchObject({
      signal: "arrival", documents: [other.id], event: { title: expect.stringContaining(other.title) },
    });
    expect(say(8, "Мы прибыли в Белый предел.").event).toBeUndefined();
    expect(live.events(session.id)).toHaveLength(2);
  });

  it.each([
    ["На следующий день здесь начнётся бой", "arrival"],
    ["Здесь герои могут начать ритуал", "arrival"],
    ["Старинный лес у границы", "travel"],
  ])("узнаёт место и отделяет описание от возможных событий в карточке — %s", (text, key) => {
    const { live, session, documents } = setup();
    const place = documents.create({ type: "location", campaignId: session.campaignId, title: "Тихий край",
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } });
    expect(live.saveSpeech(phrase(session.id, 0, "Мы прибыли в Тихий край."), 0, "arrived"))
      .toMatchObject({ signal: key, documents: [place.id] });
  });

  it("узнаёт сторону последнего бойца по трекеру вместо угадывания по слову пал", () => {
    const { live, session, documents } = setup();
    documents.update(session.id, { fields: { combat: { combatants: [
      { name: "Эйра", side: "Герои", hp: 7 }, { name: "Барт", side: "Противники", hp: 0 }, { name: "Локар", side: "Противники", hp: 1 },
    ] } } });
    expect(live.saveSpeech(phrase(session.id, 1, "Локар пал"), 0, "finish").signal).toBe("victory");
  });
  it.each([
    ["Локар еле держится.", "Он пал.", "victory"],
    ["Эйра качнулась.", "Она падает замертво.", "loss"],
    ["Локар и Эйра спорят.", "Он пал.", undefined],
    ["Локар открыл окно.", "Кто-то пал.", undefined],
    ["Локар рядом?", "Он пал.", undefined],
    ["Локар еле держится.", "Эйра погибла.", "loss"],
    ["Локар и Эйра спорят.", "Эйра отошла в сторону. Локар пал.", "victory"],
  ])("уточняет исход по именам и недавнему предмету разговора — %s %s", (topic, utterance, key) => {
    const { live, session, documents } = setup();
    documents.update(session.id, { fields: { combat: { combatants: [
      { name: "Эйра", side: "Герои", hp: 7 }, { name: "Локар", side: "Противники", hp: 1 },
    ] } } });
    live.saveSpeech(phrase(session.id, 1, topic), 0, "topic");
    expect(live.saveSpeech(phrase(session.id, 4, utterance), 0, "end").signal).toBe(key);
  });
  it("не объявляет исход для неизвестной стороны и для одного из нескольких оставшихся противников", () => {
    const { live, session, documents } = setup();
    documents.create({ type: "npc", campaignId: session.campaignId, title: "Гоблин" });
    expect(live.saveSpeech(phrase(session.id, 0, "Все гоблины погибли."), 0, "unknown").signal).toBeUndefined();
    documents.update(session.id, { fields: { combat: { combatants: [
      { name: "Барт", side: "Противники", hp: 8 }, { name: "Локар", side: "Противники", hp: 1 },
    ] } } });
    live.saveSpeech(phrase(session.id, 3, "Локар шатается."), 0, "topic");
    expect(live.saveSpeech(phrase(session.id, 6, "Он пал."), 0, "end").signal).toBeUndefined();
  });
  it("сопоставляет короткие имена и группы однотипных NPC со сторонами боя", () => {
    const { live, session, documents } = setup();
    documents.update(session.id, { fields: { combat: { combatants: [
      { name: "Кай", side: "Герои", hp: 7 }, { name: "Гоблин 1", side: "Противники", hp: 7 },
      { name: "Гоблин 2", side: "Противники", hp: 6 },
    ] } } });
    expect(live.saveSpeech(phrase(session.id, 0, "Один гоблин пал"), 0, "one").signal).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 3, "Все гоблины погибли"), 0, "all").signal).toBe("victory");
    expect(live.saveSpeech(phrase(session.id, 7, "Кай погиб"), 0, "last").signal).toBe("loss");
  });
  it.each([
    ["Противники", 2, undefined],
    ["Противники", 0, "victory"],
    ["Герои", 7, undefined],
    ["Герои", 0, "loss"],
  ] as const)("учитывает оставшихся участников стороны — %s, хиты другого участника %i", (side, hp, expected) => {
    const { live, session, documents } = setup();
    const line = "Среди разбойников никто не выжил.";
    expect(live.saveSpeech(phrase(session.id, 0, line), 0, "unknown").signal).toBeUndefined();
    documents.update(session.id, { fields: { combat: { combatants: [
      { name: "Разбойник 1", side, hp: 4 }, { name: "Разбойник 2", side, hp: 6 },
      { name: "Локар", side, hp },
    ] } } });
    expect(live.saveSpeech(phrase(session.id, 4, line), 0, "known").signal).toBe(expected);
    if (!expected) {
      expect(live.events(session.id)).toHaveLength(0);
      expect(live.saveSpeech(phrase(session.id, 7, "Все разбойники погибли"), 0, "group").signal).toBeUndefined();
    }
  });
  it("не объявляет победу по местоимению, если речь шла только об одной группе в трекере", () => {
    const { live, session, documents } = setup();
    documents.update(session.id, { fields: { combat: { combatants: [
      { name: "Гоблин 1", side: "Противники", hp: 4 }, { name: "Гоблин 2", side: "Противники", hp: 7 },
      { name: "Локар", side: "Противники", hp: 8 },
    ] } } });
    live.saveSpeech(phrase(session.id, 0, "Гоблины зажаты в углу."), 0, "topic");
    expect(live.saveSpeech(phrase(session.id, 3, "Все они мертвы."), 0, "group").signal).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 7, "Погибли все противники."), 0, "all").signal).toBe("victory");
  });
  it("учитывает обнаруженную в кампании карточку участника при смене ситуации", () => {
    const { live, session, documents } = setup();
    const card = documents.create({ type: "npc", campaignId: session.campaignId, title: "Тальвик" });
    expect(live.saveSpeech(phrase(session.id, 0, "Тальвик пришёл"), 0, "1").signal).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 3, "Тальвик атакует"), 0, "2")).toMatchObject({
      signal: "combat", documents: [card.id],
    });
  });
  it("отличает упоминание NPC от присутствия в комнате", () => {
    const { live, session, documents } = setup();
    const monk = documents.create({ type: "npc", campaignId: session.campaignId, title: "Багровый монах" });
    const name = "Багровый монах";
    expect(live.saveSpeech(phrase(session.id, 0, "Будет ли в комнате " + name + "?"), 0, "1").documents).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 2, name + " в комнату не заходит"), 0, "2").documents).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 4, name + " был здесь вчера."), 0, "3").documents).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 5, name + " нужен нам для обряда."), 0, "mention").documents).toBeUndefined();
    expect(live.saveSpeech(phrase(session.id, 6, "Перед вами стоит " + name), 0, "4").documents).toEqual([monk.id]);
  });
  it("сразу сохраняет событие и сцену между фрагментами, даже если модель молчит", () => {
    const { live, session: { id } } = setup();
    live.saveSpeech(phrase(id, 1, "Вы все"), 0, "part1");
    const result = live.saveSpeech(phrase(id, 2, "умерли"), 0, "part2");
    expect(result).toMatchObject({ signal: "loss", event: { title: "Все погибли", important: true } });
    expect(live.state(id)).toMatchObject({ scene: { scene: "finale", moods: ["sad"] }, events: [result.event] });
    expect(live.fragmentResult(id, 0, "part2")).toMatchObject({ event: result.event });
    live.saveSpeech(phrase(id, 3, "все умерли"), 0, "repeat");
    expect(live.events(id)).toHaveLength(1);
    expect(live.pendingCount(id)).toBe(3);
  });

  it("собирает короткие фрагменты одного высказывания, включая отрицания и имена карточек", () => {
    const { live, session, documents } = setup();
    const { id } = session;
    const place = documents.create({ type: "location", campaignId: session.campaignId, title: "Кривой Якорь",
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Шумный трактир" }] }] } });
    const say = (n: number, text: string) => live.saveSpeech(phrase(id, n, text), 0, String(n));
    say(0, "Если");
    say(1, "все");
    expect(say(2, "умерли?").event).toBeUndefined();
    say(3, "Мы вошли");
    say(4, "в Кривой");
    expect(say(5, "Якорь.")).toMatchObject({ signal: "tavern", documents: [place.id] });
    say(6, "Никто из нас");
    say(7, "не");
    expect(say(8, "выжил").signal).toBe("loss");
  });

  it("использует сторону из предыдущего предложения и отделяет слова, помеченные как посторонние", () => {
    const { live, session: { id } } = setup();
    const say = (n: number, text: string) => live.saveSpeech(phrase(id, n, text), 0, String(n));
    say(0, "Наши противники ослабли.");
    say(1, "Последний");
    say(2, "из");
    say(3, "них");
    expect(say(4, "пал.").signal).toBe("victory");
    const outside = say(5, "Вы все").utterance!;
    live.patchUtterance(id, outside.id, { relevant: false });
    expect(say(6, "умерли").signal).toBeUndefined();
  });

  it("не склеивает микрофоны и не возвращается к старому бою из-за запоздалой реплики", () => {
    const { live, session: { id } } = setup();
    live.saveSpeech(phrase(id, 1, "все"), 0, "1");
    live.saveSpeech({ ...phrase(id, 2, "умерли"), source: "table" }, 0, "2");
    expect(live.events(id)).toHaveLength(0);
    live.saveSettings(id, { ...live.settings(id), journal: false });
    expect(live.saveSpeech(phrase(id, 7, "все погибли"), 0, "3")).toMatchObject({ signal: "loss" });
    expect(live.saveSpeech(phrase(id, 4, "начался бой"), 0, "4").signal).toBeUndefined();
    expect(live.scene(id).scene).toEqual("finale");
    expect(live.events(id)).toHaveLength(0);
  });

  it("новая сессия получает настройки и сцену по умолчанию", () => {
    const { live, documents, session: { campaignId } } = setup();
    const session = documents.create({ campaignId, type: "session", title: "Новая" });
    expect(live.state(session.id)).toEqual({
      settings: { hints: true, journal: false, music: true, intervalSec: 20 },
      scene: { summary: "", scene: null, moods: [], energy: null, documents: [] }, utterances: [], events: [], epoch: 0,
    });
  });

  it("настройки и сцена сохраняются независимо", () => {
    const { live, session } = setup();
    live.saveSettings(session.id, { hints: false, journal: true, music: true, intervalSec: 30 });
    live.saveScene(session.id, { summary: "Бой у ворот", scene: "combat", moods: ["tense"], energy: 5, documents: [] });
    expect(live.settings(session.id)).toMatchObject({ hints: false, intervalSec: 30 });
    expect(live.scene(session.id).summary).toBe("Бой у ворот");
  });

  it("отдаёт последние реплики по порядку, даже если распознались вразнобой", () => {
    const { live, session } = setup();
    for (const [second, text] of [[3, "три"], [1, "один"], [2, "два"]] as const) live.addUtterance(phrase(session.id, second, text));
    expect(live.utterances(session.id).map((u) => u.text)).toEqual(["один", "два", "три"]);
    expect(live.utterances(session.id, 2).map((u) => u.text)).toEqual(["два", "три"]);
    const [first] = live.utterances(session.id);
    expect(live.patchUtterance(session.id, first.id, { relevant: false, speaker: "Ильва" })).toMatchObject({ relevant: false, speaker: "Ильва" });
    expect(live.patchUtterance("другая", first.id, { relevant: true })).toBeUndefined();
  });

  it("очистка расшифровки меняет её поколение и сохраняет настройки", () => {
    const { live, session } = setup();
    live.addUtterance(phrase(session.id, 1, "текст"));
    live.clearTranscript(session.id);
    expect(live.state(session.id)).toMatchObject({ utterances: [], epoch: 1, settings: { intervalSec: 20 } });
    live.saveSettings(session.id, { hints: false, journal: true, music: true, intervalSec: 30 });
    live.clearTranscript(session.id);
    expect(live.state(session.id)).toMatchObject({ epoch: 2, settings: { intervalSec: 30 } });
  });

  it("удаление сессии удаляет расшифровку и события", () => {
    const { live, documents, session, sqlite } = setup();
    live.addUtterance(phrase(session.id, 1, "текст"));
    live.addEvent({ sessionId: session.id, at: "2026-12-16T18:00:00.000Z", title: "Находка", important: true });
    live.saveScene(session.id, { summary: "x", scene: null, moods: [], energy: null, documents: [] });
    documents.delete(session.id);
    for (const table of ["utterances", "live_events", "live_scenes"]) {
      expect(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });
});
