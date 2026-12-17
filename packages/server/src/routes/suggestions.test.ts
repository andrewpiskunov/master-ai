import { afterEach, describe, expect, it } from "vitest";
import { SuggestionSchema, type LiveSettings, type Suggestion, type SuggestionData } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import type { ImageGenerationInput } from "../llm/image-generation.js";
import { CampaignService } from "../services/campaigns.js";
import { ConversationService } from "../services/conversations.js";
import { Director } from "../services/director.js";
import { DocumentService } from "../services/documents.js";
import { LinkService } from "../services/links.js";
import { LiveService } from "../services/live.js";
import { proseMirrorToText } from "../services/prosemirror-text.js";
import { textToDoc } from "../services/proposals.js";

const png = { name: "кадр.png", dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9WQAAAAASUVORK5CYII=" };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

function setup({ settings = {}, answer = () => "{}" }: { settings?: Partial<LiveSettings>; answer?: () => string } = {}) {
  const { db, sqlite } = createDb(":memory:");
  const campaignsSvc = new CampaignService(db);
  const documents = new DocumentService(db);
  const live = new LiveService(db);
  const campaign = campaignsSvc.create({ name: "Лёд" });
  const session = documents.create({ campaignId: campaign.id, type: "session", title: "Берег", contentJson: textToDoc("Тайна: рыбак — оборотень") });
  live.saveSettings(session.id, { ...live.settings(session.id), ...settings });
  const drawn: ImageGenerationInput[] = [];
  const prompts: string[] = [];
  // Ответ художника управляется из теста: картинка, ошибка или ожидание.
  const artist = { reply: async (_signal?: AbortSignal) => png };
  const build = () => buildApp({ db, sqlite,
    imageGenerator: { async generate(input, options) { drawn.push(input); return artist.reply(options?.signal); } },
    llm: { async *complete(input) { prompts.push(input.system + "\n" + input.messages.map((m) => m.content).join("\n")); yield answer(); } } });
  const app = build();
  cleanup.push(async () => { await app.close(); sqlite.close(); });
  const director = new Director(db, { documentsSvc: documents, liveSvc: live, campaignsSvc, systemsSvc: campaignsSvc.systems });
  const url = "/api/documents/" + session.id;
  const offer = (data: SuggestionData) => {
    const at = new Date().toISOString();
    return director.admit(documents.get(session.id)!, [{ data }], { source: "chat", direct: true, at }).fresh[0];
  };
  const call = async (method: "PATCH" | "POST", path: string, payload: object = {}, target = app) => {
    const res = await target.inject({ method, url: url + "/live/suggestions/" + path, payload });
    return { code: res.statusCode, error: res.json().error as string, item: res.statusCode === 200 ? SuggestionSchema.parse(res.json()) : undefined };
  };
  const accept = (item: Suggestion, payload?: object) => call("POST", item.id + "/accept", payload);
  const list = async (target = app) => SuggestionSchema.array().parse((await target.inject(url + "/live/suggestions")).json());
  const one = async (id: string) => (await list()).find((s) => s.id === id)!;
  const settled = async (id: string) => {
    await expect.poll(async () => (await one(id)).result.image?.state).not.toBe("running");
    return one(id);
  };
  const text = (id: string) => proseMirrorToText(documents.get(id)!.contentJson);
  return { db, app, build, campaign, session, documents, live, director, drawn, prompts, artist, url, offer, call, accept, list, one, settled, text };
}
const fisher: SuggestionData = { kind: "entity", type: "npc", title: "Еремей", text: "Хромой рыбак у проруби", detail: "Знает короткий путь" };
const waitAbort = (signal?: AbortSignal) => new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(new Error("Остановлено")), { once: true }));

describe("новая карточка из предложения", () => {
  it("создаёт карточку со связью, отделяет сказанное за столом от догадки, второй раз не создаёт", async () => {
    const f = setup();
    const item = f.offer(fisher);
    const { item: saved } = await f.accept(item, { title: "Еремей Хромой" });
    expect(saved).toMatchObject({ status: "accepted", result: { documentId: expect.any(String) }, data: { title: "Еремей Хромой" } });
    const id = saved!.result.documentId!;
    expect(f.documents.get(id)).toMatchObject({ type: "npc", title: "Еремей Хромой", campaignId: f.campaign.id });
    expect(f.text(id)).toMatch(/Хромой рыбак у проруби[\s\S]*Идеи[\s\S]*Знает короткий путь/);
    expect(new LinkService(f.db).listForDocument(f.session.id).outgoing.map((l) => [l.document.id, l.kind])).toEqual([[id, "упоминает"]]);
    expect(await f.accept(item)).toMatchObject({ code: 409, error: expect.stringContaining("уже обработано") });
    expect(f.documents.listByCampaign(f.campaign.id).filter((d) => d.type === "npc")).toHaveLength(1);
    expect(f.drawn).toEqual([]);
  });

  it("рисует портрет без плана сессии, после сбоя повторяет его у той же карточки", async () => {
    const f = setup();
    f.artist.reply = async () => { throw new Error("Нет связи с генератором"); };
    const item = f.offer(fisher);
    expect((await f.accept(item, { portrait: true })).item).toMatchObject({ status: "accepted", result: { image: { state: "running" } } });
    const failed = await f.settled(item.id);
    expect(failed).toMatchObject({ status: "accepted", result: { image: { state: "failed", error: "Нет связи с генератором" } } });
    const id = failed.result.documentId!;
    expect(f.documents.get(id)!.avatar).toBeFalsy();
    f.artist.reply = async () => png;
    expect((await f.accept(item, { portrait: true })).code).toBe(200);
    expect((await f.settled(item.id)).result).toMatchObject({ documentId: id, image: { state: "done" } });
    expect(f.documents.get(id)!.avatar).toBeTruthy();
    expect(f.documents.listByCampaign(f.campaign.id).filter((d) => d.type === "npc")).toHaveLength(1);
    expect(f.drawn[0].prompt).toContain("Еремей");
    expect(JSON.stringify(f.drawn)).not.toContain("оборотень");
  });

  it("«Уже есть» связывает выбранную карточку, чужую кампанию не принимает", async () => {
    const f = setup();
    const own = f.documents.create({ campaignId: f.campaign.id, type: "npc", title: "Старик у проруби" });
    const other = new CampaignService(f.db).create({ name: "Другая" });
    const foreign = f.documents.create({ campaignId: other.id, type: "npc", title: "Чужой" });
    const item = f.offer(fisher);
    expect((await f.accept(item, { documentId: foreign.id })).code).toBe(404);
    const { item: saved } = await f.accept(item, { documentId: own.id, portrait: true });
    expect(saved!.result).toEqual({ documentId: own.id, existing: true });
    // Портрет карточки, которую мастер вёл сам, предложение не заменяет.
    expect((await f.accept(item, { portrait: true })).code).toBe(409);
    expect(f.documents.listByCampaign(f.campaign.id).filter((d) => d.type === "npc")).toHaveLength(1);
    expect(f.drawn).toEqual([]);
  });

  it("остановка портрета оставляет карточку, после перезапуска сервера незавершённую картинку можно повторить", async () => {
    const f = setup();
    f.artist.reply = waitAbort;
    const item = f.offer(fisher);
    await f.accept(item, { portrait: true });
    await expect.poll(() => f.drawn.length).toBe(1);
    const { item: stopped } = await f.call("POST", item.id + "/stop");
    expect(stopped).toMatchObject({ status: "accepted", result: { documentId: expect.any(String) } });
    expect(stopped!.result.image).toBeUndefined();
    await f.accept(item, { portrait: true });
    const restarted = f.build();
    cleanup.unshift(() => restarted.close());
    expect((await f.list(restarted))[0].result.image).toMatchObject({ state: "failed", error: expect.stringContaining("ещё раз") });
  });
});

describe("картинка, дополнение и журнал", () => {
  it("рисует сцену по правленому описанию, сбой возвращает предложение", async () => {
    const f = setup();
    const item = f.offer({ kind: "image", text: "Прорубь в тумане" });
    f.artist.reply = async () => { throw new Error("Лимит"); };
    await f.accept(item);
    expect(await f.settled(item.id)).toMatchObject({ status: "new", decidedAt: null, result: { image: { state: "failed", error: "Лимит" } } });
    f.artist.reply = async () => png;
    await f.accept(item, { text: "Прорубь на рассвете" });
    expect(await f.settled(item.id)).toMatchObject({ status: "accepted", data: { text: "Прорубь на рассвете" },
      result: { image: { state: "done", image: { name: expect.stringContaining(f.session.title) } } } });
    expect(f.drawn[1]).toMatchObject({ document: { text: "" }, prompt: expect.stringContaining("Прорубь на рассвете") });
  });

  it("без нажатия рисует только с разрешения и не чаще раза в пять минут, вручную — сразу", async () => {
    const f = setup();
    const first = f.offer({ kind: "image", text: "Прорубь в тумане" });
    expect((await f.accept(first, { automatic: true })).code).toBe(409);
    f.live.saveSettings(f.session.id, { ...f.live.settings(f.session.id), autoImages: true });
    expect((await f.accept(first, { automatic: true })).item).toMatchObject({ result: { auto: true } });
    await f.settled(first.id);
    const second = f.offer({ kind: "image", text: "Замок на скале" });
    expect((await f.accept(second, { automatic: true })).code).toBe(429);
    expect((await f.one(second.id)).status).toBe("new");
    expect((await f.accept(second)).code).toBe(200);
    await f.settled(second.id);
  });

  it("одновременно рисует один кадр, остановка возвращает предложение", async () => {
    const f = setup();
    f.artist.reply = waitAbort;
    const first = f.offer({ kind: "image", text: "Прорубь в тумане" });
    const second = f.offer({ kind: "image", text: "Замок на скале" });
    await f.accept(first);
    expect(await f.accept(second)).toMatchObject({ code: 409, error: expect.stringContaining("уже создаётся") });
    expect((await f.call("PATCH", first.id, { status: "dismissed" })).code).toBe(409);
    expect((await f.call("POST", first.id + "/stop")).item).toMatchObject({ status: "new", result: {} });
    f.artist.reply = async () => png;
    await expect.poll(async () => (await f.accept(second)).code).toBe(200);
    expect((await f.settled(second.id)).result.image?.state).toBe("done");
    expect((await f.one(first.id)).status).toBe("new");
  });

  it("дополняет карточку, не теряя прежний текст", async () => {
    const f = setup();
    const doc = f.documents.create({ campaignId: f.campaign.id, type: "npc", title: "Еремей", contentJson: textToDoc("Чинит сети.") });
    const item = f.offer({ kind: "card", documentId: doc.id, title: doc.title, text: "Ранен в плечо" });
    expect((await f.accept(item, { text: "Ранен в левое плечо" })).item).toMatchObject({ status: "accepted", result: { documentId: doc.id } });
    expect(f.text(doc.id)).toMatch(/Чинит сети\.[\s\S]*Ранен в левое плечо/);
    const gone = f.offer({ kind: "card", documentId: doc.id, title: doc.title, text: "Уплыл на лодке" });
    f.documents.delete(doc.id);
    expect((await f.accept(gone)).code).toBe(404);
    expect((await f.one(gone.id)).status).toBe("new");
  });

  it("пишет в журнал только выбранные факты", async () => {
    const f = setup();
    const at = new Date().toISOString();
    const item = f.offer({ kind: "note", items: [{ id: "a1", title: "Лодка ушла под лёд", at, important: true }, { id: "b2", title: "Рыбак сбежал", at, important: false }] });
    expect((await f.accept(item, { ids: [] })).code).toBe(400);
    expect((await f.accept(item, { ids: ["b2"] })).item).toMatchObject({ status: "accepted", data: { items: [{ id: "b2" }] } });
    expect(f.live.events(f.session.id)).toMatchObject([{ id: "b2", title: "Рыбак сбежал" }]);
  });
});

describe("решения мастера", () => {
  it("откладывает, отклоняет и возвращает, выполненное назад не берёт", async () => {
    const f = setup();
    const item = f.offer({ kind: "idea", title: "Уйти по льду", options: ["Лёд трещит"] });
    expect((await f.call("PATCH", item.id, { status: "later" })).item).toMatchObject({ status: "later", decidedAt: null });
    expect((await f.call("PATCH", item.id, { status: "dismissed" })).item).toMatchObject({ status: "dismissed", decidedAt: expect.any(String) });
    expect((await f.accept(item)).code).toBe(409);
    expect((await f.call("PATCH", item.id, { status: "new" })).item).toMatchObject({ status: "new", decidedAt: null });
    expect((await f.accept(item)).item!.status).toBe("accepted");
    expect((await f.call("PATCH", item.id, { status: "new" })).code).toBe(409);
    expect((await f.call("PATCH", item.id, { status: "dismissed" })).code).toBe(409);
  });

  it("отмену применённого боя запоминает и даёт вернуть предложение", async () => {
    const f = setup();
    const item = f.offer({ kind: "combat", actions: [{ kind: "next" }], changes: ["Ход → Мира"] });
    await f.accept(item);
    expect((await f.call("PATCH", item.id, { status: "new" })).code).toBe(409);
    expect((await f.call("PATCH", item.id, { status: "dismissed" })).item).toMatchObject({ status: "dismissed" });
    expect((await f.call("PATCH", item.id, { status: "new" })).item).toMatchObject({ status: "new" });
  });

  it("не отдаёт чужие предложения и отклоняет неверный запрос", async () => {
    const f = setup();
    const item = f.offer(fisher);
    const other = f.documents.create({ campaignId: f.campaign.id, type: "session", title: "Другая" });
    const foreign = "/api/documents/" + other.id + "/live/suggestions";
    expect((await f.app.inject(foreign)).json()).toEqual([]);
    expect((await f.app.inject({ method: "PATCH", url: foreign + "/" + item.id, payload: { status: "dismissed" } })).statusCode).toBe(404);
    expect((await f.call("PATCH", "не-номер", { status: "new" })).code).toBe(400);
    expect((await f.call("PATCH", item.id, { status: "готово" })).code).toBe(400);
    expect((await f.accept(item, { owner: "я" })).code).toBe(400);
    const npc = f.documents.create({ campaignId: f.campaign.id, type: "npc", title: "Марфа" });
    expect((await f.app.inject("/api/documents/" + npc.id + "/live/suggestions")).statusCode).toBe(404);
  });

  it("после завершения встречи ничего не выполняет", async () => {
    const f = setup();
    const item = f.offer(fisher);
    f.documents.update(f.session.id, { status: "played" });
    expect((await f.accept(item)).code).toBe(409);
    expect(f.documents.listByCampaign(f.campaign.id)).toHaveLength(1);
  });
});

describe("откуда берутся предложения", () => {
  const reply = (actions: object[], text = "Хорошо.") => text + "\n```table\n" + JSON.stringify(actions) + "\n```";

  it("запись в журнале без микрофона даёт карточку сразу, а разбор записи — действия модели один раз", async () => {
    const f = setup({ answer: () => JSON.stringify({ summary: "Герои у проруби", utterances: [],
      actions: [{ kind: "create", type: "npc", title: "Марфа", text: "Дочь рыбака" }] }) });
    const note = async (content: string) => f.app.inject({ method: "POST", url: f.url + "/conversation/messages", payload: { role: "user", journal: true, content } });
    await note("У проруби сидит рыбак по имени Еремей");
    expect(await f.list()).toMatchObject([{ source: "journal", status: "new", data: { kind: "entity", title: "Еремей" } }]);
    const analyze = async () => (await f.app.inject({ method: "POST", url: f.url + "/live/analyze", payload: { force: true } })).json();
    expect(await analyze()).toMatchObject({ status: "done", suggested: 1 });
    expect(f.prompts[0]).toContain("У проруби сидит рыбак по имени Еремей");
    expect((await f.list()).map((s) => s.data.kind === "entity" && s.data.title)).toEqual(["Еремей", "Марфа"]);
    await analyze();
    // Запись уже разобрана: в новых репликах её больше нет.
    expect(f.prompts[1].split("Новые реплики")[1]).not.toContain("Еремей");
  });

  it("действия из ответа чата ждут мастера рядом с ответом и не повторяются после перезагрузки", async () => {
    const f = setup({ answer: () => reply([{ kind: "create", type: "location", title: "Ледяной мыс", text: "Там видели огни" },
      { kind: "idea", title: "Если герои уйдут", options: ["Лёд трещит", "Навстречу идёт обоз"] }]) });
    await f.app.inject({ method: "POST", url: f.url + "/assistant", payload: { mode: "game", message: "Что дальше?", meta: { actorKind: "master" } } });
    await expect.poll(async () => (await f.list()).length).toBe(2);
    const answer = (await f.app.inject(f.url + "/conversation")).json().at(-1);
    expect(answer).toMatchObject({ role: "assistant", content: "Хорошо." });
    expect(await f.list()).toMatchObject([{ source: "chat", at: answer.createdAt, data: { kind: "entity", title: "Ледяной мыс" } }, { at: answer.createdAt, data: { kind: "idea" } }]);
    expect(await f.list()).toHaveLength(2);
  });

  it("по умолчанию факты речи предлагаются, в автоматическом журнале пишутся сразу", async () => {
    const answer = () => JSON.stringify({ summary: "Бой окончен", utterances: [{ n: 1, relevant: true }], events: [{ n: 1, title: "Рыбак отдал ключ", important: true }] });
    for (const journal of [false, true]) {
      const f = setup({ answer, settings: { journal } });
      const time = new Date(Date.now() - 1000).toISOString();
      f.live.addUtterance({ sessionId: f.session.id, source: "gm", startedAt: time, endedAt: time, text: "Старик протягивает ключ" });
      const result = (await f.app.inject({ method: "POST", url: f.url + "/live/analyze", payload: {} })).json();
      const facts = [{ title: "Рыбак отдал ключ", important: true }];
      expect(result.events).toMatchObject(journal ? facts : []);
      expect(f.live.events(f.session.id)).toMatchObject(journal ? facts : []);
      expect((await f.list()).map((s) => s.data)).toMatchObject(journal ? [] : [{ kind: "note", items: facts }]);
    }
  });

  it("при заминке просит у модели ход, не повторяя уже предложенное", async () => {
    const f = setup({ answer: () => JSON.stringify({ summary: "Тишина", utterances: [], actions: [{ kind: "idea", title: "Обоз на льду", options: ["Возница зовёт на помощь"] }] }) });
    f.offer({ kind: "idea", title: "Волчий вой", options: ["Стая обходит лагерь"] });
    const conversations = new ConversationService(f.db);
    conversations.addMessage(conversations.getOrCreateForDocument(f.campaign.id, f.session.id).id, "user", "Герои грустят у костра");
    const res = await f.app.inject({ method: "POST", url: f.url + "/live/analyze", payload: { force: true, lull: true } });
    expect(res.json()).toMatchObject({ status: "done", suggested: 1 });
    expect(f.prompts[0]).toContain("заминка");
    expect(f.prompts[0]).toContain("Волчий вой");
    expect(f.prompts[0]).toContain("Герои грустят у костра");
  });

  it("создаёт карточки без вопроса, только если это разрешено", async () => {
    const f = setup({ settings: { autoCards: true } });
    await f.app.inject({ method: "POST", url: f.url + "/conversation/messages", payload: { role: "user", journal: true, content: "У проруби сидит рыбак по имени Еремей" } });
    const [item] = await f.list();
    expect(item).toMatchObject({ status: "accepted", result: { auto: true, documentId: expect.any(String) } });
    expect(f.documents.get(item.result.documentId!)).toMatchObject({ title: "Еремей", type: "npc" });
  });
});
