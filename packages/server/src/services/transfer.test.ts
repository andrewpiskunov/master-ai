import { describe, it, expect } from "vitest";
import { createDb } from "../db/client.js";
import { buildApp } from "../app.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "./campaigns.js";
import { ConversationService } from "./conversations.js";
import { DocumentService } from "./documents.js";
import { LiveService } from "./live.js";

function makeApp() {
  const { db } = createDb(":memory:");
  return buildApp({ db, llm: new FakeProvider(["Ответ ИИ."]) });
}

describe("Экспорт/импорт кампании (JSON)", () => {
  it("перевязывает закрепления и акторов чата, пропускает удалённые карточки", async () => {
    const { db } = createDb(":memory:");
    const app = buildApp({ db, llm: new FakeProvider([]) });
    const campaignId = new CampaignService(db).create({ name: "Порт" }).id;
    const docs = new DocumentService(db);
    const hero = docs.create({ campaignId, type: "pc", title: "Алдар" });
    const session = docs.create({ campaignId, type: "session", title: "Пирс", fields: { pins: ["gone", hero.id] } });
    const chat = new ConversationService(db);
    const conv = chat.getOrCreateForDocument(campaignId, session.id);
    chat.addMessage(conv.id, "user", "Ищу", { actorId: hero.id, actorName: hero.title });
    chat.addMessage(conv.id, "user", "Прячусь", { actorId: "gone", actorName: "Тень" });
    chat.addMessage(conv.id, "user", "У пирса", { table: { signal: "arrival", documents: [hero.id, "gone"] } });
    const data = (await app.inject(`/api/campaigns/${campaignId}/export-json`)).json();
    delete data.audioTracks;
    delete data.audioLinks;
    const res = await app.inject({ method: "POST", url: "/api/campaigns/import-json", payload: data });
    expect(res.statusCode).toBe(201);
    const copy = res.json();
    const items = docs.listByCampaign(copy.id);
    const actor = items.find((d) => d.type === "pc")!;
    const game = items.find((d) => d.type === "session")!;
    expect(actor.id).not.toBe(hero.id);
    expect(game.fields.pins).toEqual([actor.id]);
    expect(chat.listMessages(chat.getOrCreateForDocument(copy.id, game.id).id).map((m) => m.meta))
      .toEqual([{ actorId: actor.id, actorName: hero.title }, { actorName: "Тень" },
        { table: { signal: "arrival", documents: [actor.id] } }]);
    expect(copy.missingAudio).toBe(0);
    await app.close();
  });

  it("отвергает секреты и неверные настройки до записи, список кампаний по-прежнему читается", async () => {
    const { db } = createDb(":memory:");
    const app = buildApp({ db, llm: new FakeProvider([]) });
    const campaigns = new CampaignService(db);
    const id = campaigns.create({ name: "Порт" }).id;
    const fast = { provider: "cli" as const, model: "quick" };
    campaigns.update(id, { llmProvider: "openai", llmSettings: { apiKey: "secret", model: "main", fast, baseUrl: "https://api.example/v1?key=secret" } });
    const data = (await app.inject(`/api/campaigns/${id}/export-json`)).json();
    expect(data.campaign.llmSettings).toEqual({ model: "main", fast });
    const restore = (changes: object) => app.inject({ method: "POST", url: "/api/campaigns/import-json",
      payload: { ...data, campaign: { ...data.campaign, ...changes } } });
    for (const llmSettings of [{ apiKey: 123 }, { apiKey: "secret" }, { fast: { ...fast, apiKey: "secret" } },
      { fast: { ...fast, model: "-bad" } }, { baseUrl: [] }, { baseUrl: "https://me:secret@api.example/v1" }, { model: 4 }]) {
      const bad = await restore({ llmSettings });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toContain("настройки нейросети");
    }
    expect((await restore({ llmProvider: "bad" })).statusCode).toBe(400);
    const list = await app.inject("/api/campaigns");
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject([{ id }]);
    const copy = await restore({});
    expect(copy.statusCode).toBe(201);
    expect(campaigns.llmConfig(copy.json().id)).toEqual({ llmProvider: "openai", llmSettings: { model: "main", fast } });
    await app.close();
  });

  it("переносит всю расшифровку и события только по флажку, не затрагивая другие кампании", async () => {
    const { db } = createDb(":memory:");
    const app = buildApp({ db, llm: new FakeProvider([]) });
    const live = new LiveService(db);
    const session = (name: string) => new DocumentService(db).create({
      campaignId: new CampaignService(db).create({ name }).id, type: "session", title: name,
    });
    const original = session("Первая");
    const other = session("Другая");
    const at = "2026-01-02T03:04:05.000Z";
    const event = live.addEvent({ sessionId: original.id, at, title: "Тайный ход", important: true });
    live.addEvent({ sessionId: other.id, at, title: "Чужое событие", important: false });
    const line = { startedAt: at, endedAt: "2026-01-02T03:04:06.000Z", source: "table" as const };
    live.addUtterance({ ...line, sessionId: other.id, text: "Чужой текст" });
    for (let i = 0; i < 201; i++) live.addUtterance({ ...line, sessionId: original.id, text: "Пароль" });
    const url = "/api/campaigns/" + original.campaignId + "/export-json";
    const restore = (payload: object) => app.inject({ method: "POST", url: "/api/campaigns/import-json", payload });
    const plain = (await app.inject(url)).json();
    expect(plain).not.toHaveProperty("utterances");
    expect(plain).not.toHaveProperty("liveEvents");
    expect((await restore(plain)).statusCode).toBe(201);
    expect((await app.inject(url + "?transcript=yes")).statusCode).toBe(400);
    const full = (await app.inject(url + "?transcript=1")).json();
    expect(full.utterances).toHaveLength(201);
    expect(full.liveEvents).toEqual([event]);
    expect(JSON.stringify(full)).not.toContain("Чуж");
    const copy = (await restore(full)).json();
    const again = (await app.inject("/api/campaigns/" + copy.id + "/export-json?transcript=1")).json();
    const sessionId = again.documents.find((doc: { type: string }) => doc.type === "session").id;
    expect(sessionId).not.toBe(original.id);
    expect(again.liveEvents).toEqual([{ ...event, sessionId, id: expect.not.stringMatching(event.id) }]);
    expect(again.utterances).toHaveLength(201);
    expect(again.utterances[0]).toMatchObject({ ...line, text: "Пароль", sessionId });
    expect(again.utterances[0].id).not.toBe(full.utterances[0].id);
    const hero = new DocumentService(db).create({ campaignId: original.campaignId, type: "pc", title: "Мира" });
    live.addUtterance({ ...line, sessionId: original.id, characterId: hero.id, speaker: hero.title, text: "Ответ", level: 0.4 });
    const withHero = (await app.inject(url + "?transcript=1")).json();
    const imported = (await restore(withHero)).json();
    const items = new DocumentService(db).listByCampaign(imported.id);
    const newId = items.find((item) => item.type === "pc")!.id;
    expect(newId).not.toBe(hero.id);
    expect(live.utterances(items.find((item) => item.type === "session")!.id, 300))
      .toContainEqual(expect.objectContaining({ characterId: newId, speaker: hero.title, level: 0.4 }));
    for (const u of full.utterances) {
      delete u.characterId;
      delete u.level;
      delete u.speakerEdited;
    }
    expect((await restore(full)).statusCode).toBe(201);
    full.liveEvents[0].sessionId = other.id;
    expect((await restore(full)).statusCode).toBe(400);
    await app.close();
  });

  it("полный цикл: экспорт всего содержимого и импорт как новой кампании с перевязкой id", async () => {
    const app = makeApp();
    const c = (await app.inject({ method: "POST", url: "/api/campaigns", payload: { name: "Корона", system: "D&D 5e", description: "мрачно" } })).json();

    // Наполняем: документы со связью сессий, беседа мастерской с сообщением, связь, расход.
    const npc = (await app.inject({ method: "POST", url: "/api/documents", payload: { campaignId: c.id, type: "npc", title: "Барон Кройц" } })).json();
    const sess = (await app.inject({
      method: "POST", url: "/api/documents",
      payload: { campaignId: c.id, type: "session", title: "Сессия 1", fields: { sessionNumber: 1, sessionLog: "лог", combat: { combatants: [{ documentId: npc.id }, { hp: 4 }] } } },
    })).json();
    const next = (await app.inject({ method: "POST", url: `/api/documents/${sess.id}/next-session` })).json();
    await app.inject({ method: "POST", url: `/api/campaigns/${c.id}/links`, payload: { campaignId: c.id, fromDocId: sess.id, toDocId: npc.id, kind: "упоминает" } });
    await app.inject({ method: "POST", url: `/api/campaigns/${c.id}/brainstorm`, payload: { message: "придумай злодея" } });

    const res = await app.inject({ method: "GET", url: `/api/campaigns/${c.id}/export-json` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toContain("master-ai.json");
    const data = res.json();
    expect(data.format).toBe("master-ai-campaign");
    expect(data.version).toBe(1);
    expect(data.documents.length).toBeGreaterThanOrEqual(3);
    expect(data.messages.length).toBeGreaterThanOrEqual(2); // приветствие + вопрос/ответ мастерской
    expect(data.llmUsage.length).toBeGreaterThanOrEqual(1);
    // Ключ API не должен утекать в файл.
    expect(JSON.stringify(data)).not.toContain("apiKey");

    // Импорт: новая кампания, всё содержимое на месте, id перевязаны.
    const imported = (await app.inject({ method: "POST", url: "/api/campaigns/import-json", payload: data })).json();
    expect(imported.id).not.toBe(c.id);
    expect(imported.name).toBe("Корона");

    const docs = (await app.inject({ method: "GET", url: `/api/campaigns/${imported.id}/documents` })).json();
    expect(docs).toHaveLength(data.documents.length);
    const iSess = docs.find((d: { title: string }) => d.title === "Сессия 1");
    const iNext = docs.find((d: { title: string }) => d.title === next.title);
    // Ссылки prev/next перевязаны на НОВЫЕ id, а не на старые из файла.
    expect(iSess.fields.nextSessionId).toBe(iNext.id);
    expect(iNext.fields.prevSessionId).toBe(iSess.id);
    const importedNpc = docs.find((d: { type: string }) => d.type === "npc");
    expect(iSess.fields.combat.combatants).toEqual([{ documentId: importedNpc.id }, { hp: 4 }]);

    const conv = (await app.inject({ method: "GET", url: `/api/campaigns/${imported.id}/conversation` })).json();
    expect(conv.length).toBe(data.messages.length);

    const usage = (await app.inject({ method: "GET", url: `/api/campaigns/${imported.id}/llm-usage` })).json();
    expect(usage.total.requests).toBe(data.llmUsage.length);

    // Поиск работает по импортированным документам (FTS переиндексирован).
    const found = (await app.inject({ method: "GET", url: `/api/campaigns/${imported.id}/search?q=Кройц` })).json();
    expect(found.some((h: { title: string }) => h.title === "Барон Кройц")).toBe(true);
  });

  it("битый файл → 400 с понятной ошибкой, экспорт несуществующей кампании → 404", async () => {
    const app = makeApp();
    const bad = await app.inject({ method: "POST", url: "/api/campaigns/import-json", payload: { format: "что-то" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain("master-ai-campaign");
    expect((await app.inject({ method: "GET", url: "/api/campaigns/нет/export-json" })).statusCode).toBe(404);
  });

  it("lets image-rich campaign payloads above 100 MiB reach parsing", async () => {
    const app = makeApp();
    try {
      // Exercise the parser's advertised-length gate without a 100+ MiB allocation.
      // Eight 10 MiB images already need more than 100 MiB after base64 encoding.
      const res = await app.inject({
        method: "POST", url: "/api/campaigns/import-json", payload: "{}",
        headers: { "content-type": "application/json", "content-length": String(128 * 1024 * 1024) },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("FST_ERR_CTP_INVALID_CONTENT_LENGTH");
    } finally { await app.close(); }
  });

  it("rejects imports above 512 MiB with a readable size error", async () => {
    const app = makeApp();
    try {
      const res = await app.inject({
        method: "POST", url: "/api/campaigns/import-json", payload: "{}",
        headers: { "content-type": "application/json", "content-length": String(512 * 1024 * 1024 + 1) },
      });
      expect(res.statusCode).toBe(413);
      expect(res.json().error).toContain("512 МиБ");
    } finally { await app.close(); }
  });
});
