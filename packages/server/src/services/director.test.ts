import { describe, expect, it } from "vitest";
import type { LiveSettings, SuggestionData, TableAction } from "@master-ai/shared";
import { createDb } from "../db/client.js";
import { CampaignService } from "./campaigns.js";
import { ConversationService } from "./conversations.js";
import { Director, sameName } from "./director.js";
import { DocumentService } from "./documents.js";
import { LiveService } from "./live.js";
import { textToDoc } from "./proposals.js";

const minute = 60_000;
const start = Date.parse("2026-12-16T18:00:00.000Z");
const iso = (time: number) => new Date(time).toISOString();

function setup(settings: Partial<LiveSettings> = {}) {
  const { db } = createDb(":memory:");
  const campaignsSvc = new CampaignService(db);
  const documentsSvc = new DocumentService(db);
  const liveSvc = new LiveService(db);
  const campaign = campaignsSvc.create({ name: "Лёд" });
  const session = documentsSvc.create({ campaignId: campaign.id, type: "session", title: "Берег" });
  liveSvc.saveSettings(session.id, { ...liveSvc.settings(session.id), ...settings });
  const director = new Director(db, { documentsSvc, liveSvc, campaignsSvc, systemsSvc: campaignsSvc.systems });
  const card = (title: string, type = "npc", text = "") =>
    documentsSvc.create({ campaignId: campaign.id, type, title, contentJson: textToDoc(text) });
  const offer = (data: SuggestionData | SuggestionData[], { after = 0, direct = false, source = "speech" as "speech" | "chat" | "journal" } = {}) =>
    director.admit(documentsSvc.get(session.id)!, [data].flat().map((item) => ({ data: item })), { source, direct, now: start + after });
  const say = (text: string, after: number, source: "gm" | "table" = "gm") => {
    const saved = liveSvc.saveSpeech({ sessionId: session.id, source, text, startedAt: iso(start + after), endedAt: iso(start + after + 3000) }, 0, String(after));
    const line = saved.utterance!;
    return director.heard(session, { id: line.id, text, at: line.startedAt, source: "speech", own: source === "table", line }, saved, start + after);
  };
  const kinds = () => director.list(session.id).map((s) => s.data.kind);
  return { db, campaign, session, documentsSvc, liveSvc, director, card, offer, say, kinds };
}
const npc = (title: string, text = "Стоит у проруби"): SuggestionData => ({ kind: "entity", type: "npc", title, text, detail: "" });
const idea = (title: string): SuggestionData => ({ kind: "idea", title, options: ["Лёд трещит"] });
const image = (text: string): SuggestionData => ({ kind: "image", text });
const check = (title: string): SuggestionData => ({ kind: "check", hint: {
  id: title, moment: "check", title, check: "Ловкость", outcomes: [], rule: null, createdAt: iso(start) } });

it.each([
  ["Еремей", "Еремей Хромой", true], ["Старый Еремей", "Еремея", true], ["Лада", "Лана", false],
  ["Кривой якорь", "Кривой мост", false], ["№ 7", "№ 8", false],
])("сличает имена %s и %s", (left, right, same) => expect(sameName(left, right)).toBe(same));

describe("кого и что предлагать", () => {
  it("о новом персонаже спрашивает один раз, дополняет открытую карточку и помнит отказ", () => {
    const f = setup();
    const [first] = f.offer(npc("Еремей")).fresh;
    expect(first).toMatchObject({ status: "new", source: "speech", data: { title: "Еремей" } });
    const more = f.offer(npc("Еремей Хромой", "Потерял сына подо льдом"), { after: minute });
    expect(more).toEqual({ fresh: [], changed: true });
    expect(f.director.get(f.session.id, first.id)!.data).toMatchObject({ title: "Еремей", text: "Стоит у проруби\nПотерял сына подо льдом" });
    f.director.decide(f.director.get(f.session.id, first.id)!, "dismissed");
    expect(f.offer(npc("Еремей"), { after: 60 * minute })).toEqual({ fresh: [], changed: false });
    // Мастер прямо попросил ИИ создать его — прежний отказ не мешает.
    expect(f.offer(npc("Еремей"), { after: 61 * minute, direct: true, source: "chat" }).fresh).toHaveLength(1);
  });

  it("не предлагает того, кто уже есть в кампании, но отличает место от тёзки", () => {
    const f = setup();
    f.card("Еремей Хромой");
    f.card("Лада", "pc");
    expect(f.offer([npc("Еремей"), npc("Лада")]).fresh).toEqual([]);
    expect(f.offer({ kind: "entity", type: "location", title: "Лада", text: "", detail: "" }).fresh).toHaveLength(1);
  });

  it("за один момент показывает не больше трёх, самое важное первым, проверки не считает", () => {
    const f = setup();
    const { fresh } = f.offer([idea("Уйти по льду"), image("Прорубь в тумане"), check("Лёд"), npc("Еремей"), npc("Марфа"),
      { kind: "encounter", names: ["Щука"] }]);
    expect(fresh.map((s) => s.data.kind)).toEqual(["encounter", "check", "entity", "entity"]);
  });

  it("после трёх отказов подряд делает паузу, ответ на прямую просьбу не задерживает", () => {
    const f = setup();
    for (const [n, title] of ["Первый ход", "Второй путь", "Третья дорога"].entries()) {
      const [item] = f.offer(idea(title), { after: n * 4 * minute }).fresh;
      f.director.save({ ...item, status: "dismissed", decidedAt: iso(start + n * 4 * minute) });
    }
    expect(f.offer(idea("Обоз на тракте"), { after: 12 * minute }).fresh).toEqual([]);
    expect(f.offer(idea("Обоз на тракте"), { after: 12 * minute, direct: true }).fresh).toHaveLength(1);
    expect(f.offer(idea("Волчий вой"), { after: 19 * minute }).fresh).toHaveLength(1);
  });

  it("картинки и варианты не идут подряд", () => {
    const f = setup();
    expect(f.offer([image("Прорубь в тумане"), idea("Уйти по льду")]).fresh).toHaveLength(2);
    expect(f.offer([image("Замок на скале"), idea("Встретить обоз")], { after: minute }).fresh).toEqual([]);
    expect(f.offer([image("Замок на скале"), idea("Встретить обоз")], { after: 4 * minute }).fresh).toHaveLength(2);
  });

  it("выключенный вид не предлагает даже по просьбе, без подсказок отвечает только на просьбы", () => {
    const f = setup({ mute: ["card"] });
    expect(f.offer(npc("Еремей"), { direct: true, source: "chat" }).fresh).toEqual([]);
    f.liveSvc.saveSettings(f.session.id, { ...f.liveSvc.settings(f.session.id), mute: [], hints: false });
    expect(f.offer(npc("Еремей")).fresh).toEqual([]);
    expect(f.offer(npc("Еремей"), { direct: true, source: "chat" }).fresh).toHaveLength(1);
  });

  it("после завершения встречи молчит", () => {
    const f = setup();
    f.documentsSvc.update(f.session.id, { status: "played" });
    expect(f.offer(npc("Еремей")).fresh).toEqual([]);
  });
});

describe("бой, карточки и музыка", () => {
  const combat = { combatants: [{ name: "Щука", hp: 20 }, { name: "Лада", hp: 9 }] };
  const hp = (target: string, value: number): TableAction => ({ kind: "track", target, track: "hp", value });

  it("новое изменение той же цели заменяет прежнее, остальные ждут", () => {
    const f = setup();
    const session = f.documentsSvc.update(f.session.id, { fields: { combat } })!;
    const propose = (...actions: TableAction[]) => f.director.admit(session,
      f.director.fromActions(session, actions, { asked: session }), { source: "speech", now: start }).fresh;
    const [first] = propose(hp("Щука", 12));
    const [other] = propose(hp("Лада", 4));
    expect(propose(hp("Щука", 12))).toEqual([]);
    const [second] = propose(hp("Щука", 8));
    expect(f.director.list(session.id).map((s) => [s.id, s.status])).toEqual([[first.id, "expired"], [other.id, "new"], [second.id, "new"]]);
  });

  it("расчёт от старого трекера не предлагает, новый персонаж остаётся", () => {
    const f = setup();
    const asked = f.documentsSvc.update(f.session.id, { fields: { combat } })!;
    const now = f.documentsSvc.update(f.session.id, { fields: { combat: { combatants: [{ name: "Щука", hp: 5 }] } } })!;
    const candidates = f.director.fromActions(now, [hp("Щука", 12), { kind: "create", type: "npc", title: "Еремей", text: "Рыбак" }], { asked });
    expect(candidates.map((c) => c.data.kind)).toEqual(["entity"]);
  });

  it("дополняет существующую карточку по похожему имени, закрепляет только по точному", () => {
    const f = setup();
    const doc = f.card("Еремей Хромой", "npc", "Чинит сети у проруби.");
    const propose = (...actions: TableAction[]) => f.director.admit(f.session, f.director.fromActions(f.session, actions, { asked: f.session }), { source: "speech", now: start }).fresh;
    expect(propose({ kind: "pin", title: "Еремей" })).toEqual([]);
    expect(propose({ kind: "update", title: "Еремей", text: "Чинит сети у проруби" })).toEqual([]);
    const [card] = propose({ kind: "update", title: "Еремей", text: "Ранен в плечо" });
    expect(card.data).toEqual({ kind: "card", documentId: doc.id, title: doc.title, text: "Ранен в плечо" });
    propose({ kind: "update", title: "Еремей Хромой", text: "Обещал героям лодку" });
    expect(f.director.get(f.session.id, card.id)!.data).toMatchObject({ text: "Ранен в плечо\nОбещал героям лодку" });
    f.card("Еремей Рыжий");
    expect(propose({ kind: "update", title: "Еремей", text: "Ушёл" })).toEqual([]);
  });

  it("предложенная музыка прошлой сцены снимается, та же сцена не предлагается дважды", () => {
    const f = setup({ music: false });
    const music = (scene: "combat" | "rest"): SuggestionData => ({ kind: "music", scene, moods: [] });
    const [fight] = f.offer(music("combat")).fresh;
    f.offer(music("rest"), { after: minute });
    expect(f.director.get(f.session.id, fight.id)!.status).toBe("expired");
    expect(f.offer(music("rest"), { after: 2 * minute }).fresh).toEqual([]);
    expect(f.offer(music("combat"), { after: 5 * minute }).fresh).toEqual([]);
    expect(f.offer(music("combat"), { after: 11 * minute }).fresh).toHaveLength(1);
  });
});

describe("сразу после фразы", () => {
  it("предлагает нового персонажа, место и запись о смене сцены, не трогая героя игрока", () => {
    const f = setup();
    const { fresh } = f.say("Мы зашли в таверну «Кривой якорь», у стойки рыбак по имени Еремей.", 0);
    expect(fresh.map((s) => s.data)).toMatchObject([
      { kind: "entity", type: "npc", title: "Еремей" }, { kind: "entity", type: "location", title: "Кривой якорь" }, { kind: "note" }]);
    expect(fresh[0].reason).toBe("");
    expect(f.say("Меня зовут Ильва, я следопыт.", 5000, "table").fresh).toEqual([]);
  });

  it("автоматическую музыку не повторяет предложением, в ручном режиме спрашивает", () => {
    expect(setup().say("Начался бой!", 0).fresh.map((s) => s.data.kind)).toEqual(["note"]);
    const { fresh } = setup({ music: false }).say("Начался бой!", 0);
    expect(fresh.map((s) => s.data.kind)).toEqual(["music", "note"]);
    expect(fresh[0]).toMatchObject({ reason: "Начался бой!", data: { scene: "combat" } });
  });

  it("собирает длинное описание в одну картинку, после отказа к ней не возвращается", () => {
    const f = setup();
    f.say("Перед вами открывается вид на древний замок среди скал.", 0);
    const picture = f.director.list(f.session.id).find((s) => s.data.kind === "image")!;
    expect(picture.data).toMatchObject({ text: expect.stringContaining("древний замок") });
    const next = f.say("Над ним кружат чёрные птицы и горит одно окно.", 3400);
    expect(next).toEqual({ fresh: [], changed: true });
    expect(f.director.get(f.session.id, picture.id)!.data).toMatchObject({ text: expect.stringMatching(/замок.*чёрные птицы/) });
    f.director.decide(f.director.get(f.session.id, picture.id)!, "dismissed");
    expect(f.say("Ворота медленно открываются перед вами со скрипом.", 6800).changed).toBe(false);
    // Пауза обрывает описание: дальше речь о другом.
    expect(f.say("Вы подходите ближе и слышите песню из окна.", 20_000).fresh.filter((s) => s.data.kind === "image")).toEqual([]);
  });

  it("копит записи в одной карточке, не повторяет известные факты и не отдаёт их автоматической записи", () => {
    const f = setup();
    const conversations = new ConversationService(f.db);
    const { id } = conversations.getOrCreateForDocument(f.campaign.id, f.session.id);
    conversations.addMessage(id, "assistant", "Ответ", { log: { title: "Рыбак отдал ключ", important: false } });
    const note = (title: string, n: number): SuggestionData => ({ kind: "note", items: [{ id: "f" + n, title, at: iso(start), important: false }] });
    const [card] = f.offer(note("Лодка ушла под лёд", 1)).fresh;
    expect(f.offer(note("Рыбак отдал ключ", 2)).changed).toBe(false);
    expect(f.offer(note("Мира нашла следы", 3)).changed).toBe(true);
    expect(f.director.pendingFacts(f.session.id)).toEqual(["Лодка ушла под лёд", "Мира нашла следы"]);
    f.liveSvc.saveSettings(f.session.id, { ...f.liveSvc.settings(f.session.id), journal: true });
    const { fresh } = f.offer(note("На тракте показался обоз", 4));
    expect(fresh.map((s) => s.data)).toMatchObject([{ items: [{ id: "f4" }] }]);
    expect(f.director.get(f.session.id, card.id)!.data).toMatchObject({ items: [{ id: "f1" }, { id: "f3" }] });
  });

  it("вместе с расшифровкой убирает цитаты, решённое остаётся без них, чат не трогает", () => {
    const f = setup();
    const [kept, lost] = f.offer([npc("Еремей", "Дословная фраза"), npc("Марфа", "Другая фраза")]).fresh;
    const [chat] = f.offer(npc("Гордей"), { source: "chat", direct: true }).fresh;
    f.director.decide({ ...kept, reason: "Дословная фраза" }, "accepted", { documentId: "d" });
    f.director.forgetSpeech(f.session.id);
    expect(f.director.get(f.session.id, lost.id)).toBeUndefined();
    expect(f.director.get(f.session.id, kept.id)).toMatchObject({ reason: "", result: { documentId: "d" }, data: { title: "Еремей", text: "" } });
    expect(f.director.get(f.session.id, chat.id)).toBeDefined();
  });
});
