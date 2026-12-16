import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addCombatant, combatSheetFields, parseCombat, type SheetPreview } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { CampaignService } from "../services/campaigns.js";
import { DocumentService } from "../services/documents.js";
import { FakeProvider } from "../llm/fake.js";

const opened: { app: ReturnType<typeof buildApp>; sqlite: ReturnType<typeof createDb>["sqlite"] }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { app, sqlite } of opened.splice(0)) {
    await app.close();
    sqlite.close();
  }
});

function setup() {
  const { db, sqlite } = createDb(":memory:");
  const campaigns = new CampaignService(db);
  const documents = new DocumentService(db);
  const llm = new FakeProvider(["ИТОГИ: Игра завершена.\nЗАДЕЛ: Следы в лесу."]);
  const app = buildApp({ db, llm });
  opened.push({ app, sqlite });
  const campaignId = campaigns.create({ name: "Остров" }).id;
  const session = documents.create({ campaignId, type: "session", title: "Сессия 4", fields: { combat: { hp: 10 } } });
  const url = "/api/documents/" + session.id;
  const campaignUrl = "/api/campaigns/" + campaignId;
  const next = () => app.inject({ method: "POST", url: url + "/next-session" }).then((response) => response);
  const patch = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: "/api/documents/" + id, payload });
  return { app, campaigns, documents, campaignId, session, url, campaignUrl, next, patch, llm, sqlite };
}

function slowSummary() {
  const f = setup();
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const complete = vi.spyOn(f.llm, "complete").mockImplementation(async function* () {
    await waiting;
    yield "ИТОГИ: Готово";
  });
  return { ...f, complete, release };
}

describe("Следующая сессия", () => {
  it("два окна ждут одну модель, правки за время ожидания не теряются", async () => {
    const f = slowSummary();
    const first = f.next();
    const second = f.next();
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalled());
    const fields = { pins: ["a"], combat: { hp: 3 }, summary: "Итог мастера" };
    f.documents.update(f.session.id, { fields, title: "Новое название" });
    f.release();
    const [a, b] = await Promise.all([first, second]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(b.json()).toEqual(a.json());
    expect(a.json().title).toBe("Сессия 2");
    expect(a.body).toContain("Итог мастера");
    expect((await f.next()).json().id).toBe(a.json().id);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.documents.listByCampaign(f.campaignId)).toHaveLength(2);
    expect(f.documents.get(f.session.id)).toMatchObject({
      status: "played", title: "Новое название", fields: { ...fields, nextSessionId: a.json().id },
    });
  });

  it.each(["кампания", "сессия"])("если удалена %s, новая сессия не появляется", async (what) => {
    const f = slowSummary();
    const next = f.next();
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalled());
    if (what === "кампания") f.campaigns.delete(f.campaignId);
    else f.documents.delete(f.session.id);
    f.release();
    expect((await next).statusCode).toBe(404);
    expect(f.documents.listByCampaign(f.campaignId)).toEqual([]);
  });

  it("повторно проверяет связь после ответа ИИ", async () => {
    const f = slowSummary();
    const next = f.next();
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalled());
    const created = f.documents.create({ campaignId: f.campaignId, type: "session", title: "Продолжение" });
    f.documents.update(f.session.id, { fields: { nextSessionId: created.id } });
    f.release();
    expect((await next).json().id).toBe(created.id);
    expect(f.documents.listByCampaign(f.campaignId)).toHaveLength(2);
  });

  it("откатывает создание при ошибке записи и позволяет повторить", async () => {
    const f = setup();
    f.sqlite.exec("CREATE TRIGGER broken BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT, 'fail'); END");
    expect((await f.next()).statusCode).toBe(500);
    expect(f.documents.listByCampaign(f.campaignId)).toEqual([f.session]);
    f.sqlite.exec("DROP TRIGGER broken");
    expect((await f.next()).statusCode).toBe(201);
  });
});

describe("Два окна", () => {
  it("объединяет закрепление с боем, конфликт боя возвращает 409", async () => {
    const { session, patch, documents } = setup();
    const base = { expectedUpdatedAt: session.updatedAt, expectedFields: { combat: { hp: 10 } } };
    expect((await patch(session.id, { ...base, fields: { combat: { hp: 3 } } })).statusCode).toBe(200);
    expect((await patch(session.id, {
      expectedUpdatedAt: session.updatedAt, expectedFields: {}, fields: { pins: ["npc"] },
    })).json().fields).toEqual({ combat: { hp: 3 }, pins: ["npc"] });
    expect((await patch(session.id, { ...base, fields: { combat: null } })).statusCode).toBe(409);
    expect((await patch(session.id, { fields: { combat: null } })).statusCode).toBe(400);
    expect(documents.get(session.id)?.fields.combat).toEqual({ hp: 3 });
  });

  it("объединяет независимые поля листа, защищает предел и исходную систему", async () => {
    const f = setup();
    const sys = f.campaigns.systems.create({ name: "Дом", edition: "" });
    f.campaigns.update(f.campaignId, { systemId: sys.id });
    const base = { hp: 18, hp_max: 20, str: 10 };
    const fields = { sheet: { [sys.id]: base, old: { hp: 7 } } };
    const pc = f.documents.create({ campaignId: f.campaignId, type: "pc", title: "Рита", fields });
    const save = (value: object) => f.patch(pc.id, {
      expectedUpdatedAt: pc.updatedAt, expectedSystemId: sys.id, expectedFields: { sheet: { [sys.id]: base } },
      fields: { sheet: { [sys.id]: { ...base, ...value } } },
    });
    expect((await save({ hp: 4, hp_max: 19 })).statusCode).toBe(200);
    expect((await save({ str: 11 })).json().fields).toEqual({ sheet: { [sys.id]: { hp: 4, hp_max: 19, str: 11 }, old: { hp: 7 } } });
    expect((await save({ hp_max: 8 })).statusCode).toBe(409);
    expect((await save({ hp: 0 })).statusCode).toBe(409);
    f.campaigns.update(f.campaignId, { systemId: null });
    expect((await f.patch(pc.id, {
      expectedSystemId: sys.id, expectedUpdatedAt: f.documents.get(pc.id)!.updatedAt, fields: { sheet: { [sys.id]: { hp: 1 } } },
    })).statusCode).toBe(409);
  });
});

describe("Смена системы", () => {
  function prepare() {
    const f = setup();
    f.campaigns.systems.syncBuiltin(fileURLToPath(new URL("../../systems", import.meta.url)));
    const from = "dnd5e";
    const to = f.campaigns.systems.copy(from).id;
    f.campaigns.update(f.campaignId, { systemId: from });
    const fields = { sheet: { [from]: { hp: 4, hp_max: 18, str: 16 } } };
    const pc = f.documents.create({ campaignId: f.campaignId, type: "pc", title: "Рита", fields });
    const npc = f.documents.create({ campaignId: f.campaignId, type: "npc", title: "Страж", fields });
    const preview = async (): Promise<SheetPreview> =>
      (await f.app.inject(f.campaignUrl + "/sheet-preview?sourceId=" + from + "&targetId=" + to)).json();
    const apply = (revision: string, selected: string[]) => f.app.inject({
      method: "PATCH", url: f.campaignUrl, payload: { systemId: to, sheetTransfer: { sourceId: from, revision, selected } },
    });
    return { ...f, preview, apply, from, to, pc, npc };
  }

  it("перед записью сверяет бойца с самой сессией, даже если лист не менялся", async () => {
    const f = prepare();
    const system = { id: f.from, definition: f.campaigns.systems.ready(f.from)! };
    const combat = addCombatant(parseCombat(null, system), "hero", { name: f.pc.title }, system, f.pc);
    const hero = combat.combatants[0];
    hero.tracks.hp.value = 1;
    const payload = {
      expectedUpdatedAt: f.pc.updatedAt, expectedSystemId: f.from,
      combatSource: { sessionId: f.session.id, combatantId: hero.id },
      fields: { sheet: combatSheetFields(f.pc, hero, system)!.sheet },
    };
    f.documents.update(f.session.id, { fields: { combat: null } });
    expect((await f.patch(f.pc.id, payload)).statusCode).toBe(409);
    expect(f.documents.get(f.pc.id)).toEqual(f.pc);
    f.documents.update(f.session.id, { fields: { combat } });
    expect((await f.patch(f.pc.id, payload)).statusCode).toBe(200);
    expect(f.documents.get(f.pc.id)?.fields.sheet).toMatchObject({ dnd5e: { hp: 1, str: 16 } });
  });

  it("переносит в копию D&D выбранные листы и сохраняет оригиналы и бой", async () => {
    const f = prepare();
    const first = await f.preview();
    expect(first.cards).toHaveLength(2);
    expect((await f.apply(first.revision, [f.pc.id])).statusCode).toBe(200);
    expect(f.documents.get(f.pc.id)?.fields.sheet).toEqual({
      [f.from]: { hp: 4, hp_max: 18, str: 16 }, [f.to]: { hp: 4, hp_max: 18, str: 16 },
    });
    expect(f.documents.get(f.npc.id)).toEqual(f.npc);
    expect(f.documents.get(f.session.id)).toEqual(f.session);
    f.campaigns.update(f.campaignId, { systemId: f.from });
    const second = await f.preview();
    expect(second.cards.find((c) => c.id === f.pc.id)?.pairs).toEqual([]);
    expect((await f.apply(second.revision, [])).statusCode).toBe(200);
    expect(f.documents.get(f.npc.id)).toEqual(f.npc);
  });

  it("не меняет систему и листы при устаревшем сравнении или чужой карточке", async () => {
    const f = prepare();
    const plan = await f.preview();
    expect((await f.apply(plan.revision, [f.session.id])).statusCode).toBe(409);
    f.documents.update(f.npc.id, { fields: { sheet: { [f.from]: { hp: 9 } } } });
    expect((await f.apply(plan.revision, [f.pc.id, f.npc.id])).statusCode).toBe(409);
    expect(f.campaigns.get(f.campaignId)?.systemId).toBe(f.from);
    expect(f.documents.get(f.pc.id)).toEqual(f.pc);
  });
});

it("создаёт сообщение с заголовком и отметкой журнала за один запрос", async () => {
  const f = setup();
  const url = f.url + "/conversation/messages";
  const add = (content: string) => f.app.inject({ method: "POST", url, payload: { role: "user", content, journal: true } });
  expect((await add("Рита вошла")).statusCode).toBe(201);
  expect((await add("я".repeat(161))).statusCode).toBe(400);
  const history = (await f.app.inject(f.url + "/conversation")).json();
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({ content: "Рита вошла", meta: { log: { title: "Рита вошла", important: false } } });
});

it.each(["http://host/v1", "https://other/v1", "https://host:444/v1", ""])("смена получателя ключа на %s не запрашивает модели", async (baseUrl) => {
  const f = setup();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Внешних запросов быть не должно"));
  f.campaigns.update(f.campaignId, { llmSettings: { baseUrl: "https://host/v1", apiKey: "test" } });
  f.campaigns.update(f.campaignId, { llmSettings: { baseUrl: "https://HOST:443/v2" } });
  expect(f.campaigns.llmConfig(f.campaignId)?.llmSettings.apiKey).toBe("test");
  const changed = await f.app.inject({ method: "PATCH", url: f.campaignUrl, payload: { llmSettings: { baseUrl } } });
  expect(changed.json().llmSettings.hasApiKey).toBeUndefined();
  expect((await f.app.inject(f.campaignUrl + "/llm-models")).json()).toEqual({ models: [] });
  expect(fetch).not.toHaveBeenCalled();
});
