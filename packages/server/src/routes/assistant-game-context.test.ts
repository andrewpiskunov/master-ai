import { afterEach, describe, expect, it } from "vitest";
import type { CompleteInput } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { CampaignService } from "../services/campaigns.js";
import { ConversationService } from "../services/conversations.js";
import { DocumentService } from "../services/documents.js";
import { textToDoc } from "../services/proposals.js";

const opened: { app: ReturnType<typeof buildApp>; sqlite: ReturnType<typeof createDb>["sqlite"] }[] = [];
afterEach(async () => { for (const f of opened.splice(0)) { await f.app.close(); f.sqlite.close(); } });

function setup(answer = "Ответ") {
  const { db, sqlite } = createDb(":memory:");
  const campaigns = new CampaignService(db);
  const documents = new DocumentService(db);
  const campaign = campaigns.create({ name: "Маяк", description: "BRIEF: северная готика, магия требует цены." });
  const session = documents.create({ campaignId: campaign.id, type: "session", title: "Сессия 1", contentJson: textToDoc("SERVER_CURRENT_SESSION_PLAN") });
  const seen: CompleteInput[] = [];
  const app = buildApp({ db, llm: { async *complete(input) { seen.push(input); yield answer; } } });
  opened.push({ app, sqlite });
  const create = (title: string, content: string, type = "npc", campaignId = campaign.id) =>
    documents.create({ campaignId, type, title, contentJson: textToDoc(content) });
  return { app, campaign, session, documents, conversations: new ConversationService(db), seen, create };
}

async function start(f: ReturnType<typeof setup>, message: string, system?: string) {
  const response = await f.app.inject({ method: "POST", url: `/api/documents/${f.session.id}/assistant`, payload: { mode: "game", message, system } });
  expect(response.statusCode).toBe(202);
  await expect.poll(() => f.seen.length).toBe(1);
  return f.seen[0];
}

function context(input: CompleteInput) {
  expect(input.system).toContain("Контекст кампании (JSON):\n");
  return JSON.parse(input.system!.split("Контекст кампании (JSON):\n")[1].split("\n")[0]) as {
    documents: Array<{ id: string; title: string; type: string; status: string | null; updatedAt: string; content: string; contentTruncated: boolean; images?: unknown[] }>;
  };
}

describe("game assistant campaign context", () => {
  it("отличает присутствующих от закреплённых и отделяет служебные действия от решений игроков", async () => {
    const f = setup();
    const inn = f.create("Кривой Якорь", "Трактир у причала", "location");
    const keeper = f.create("Роланд", "Хозяин");
    f.documents.update(f.session.id, { fields: { pins: [keeper.id], combat: { combatants: [
      { name: "Мира", hp: 12, side: "Герои", init: 18 }, { name: "Барс", hp: 8, side: "Противники", init: 12 },
    ] } } });
    const input = await start(f, "Мы вошли в Кривой Якорь");
    const system = input.system!;
    expect(system).not.toContain("не пиши НИЧЕГО, кроме служебного log-блока");
    expect(system).toContain("Выбор действий персонажей оставь игрокам");
    expect(system).toContain('"scene":"tavern"');
    expect(system).toContain('"present":["' + inn.title + '"]');
    expect(system).toContain('"pinned":["' + keeper.title + '"]');
    expect(system).toContain("Мира — Герои, инициатива 18");
    expect(system).toContain("Барс — Противники, инициатива 12");
    expect(system).toContain("combat|chase|travel");
  });
  it("оставляет действия мастеру отдельным предложением и отбрасывает неизвестные операции", async () => {
    const combat = { combatants: [{ name: "Страж", hp: 12 }] };
    const change = { kind: "track", target: "Страж", track: "hp", value: 7 };
    const f = setup("Проверим последствия.\n```table\n" + JSON.stringify([change, { kind: "delete", target: "Страж" },
      { kind: "track", target: "Страж", track: "hp", value: "пять" }]) + "\n```");
    f.documents.update(f.session.id, { fields: { combat } });
    const input = await start(f, "У стража осталось семь хитов");
    expect(input.system).toContain("```table");
    const conv = f.conversations.getOrCreateForDocument(f.campaign.id, f.session.id);
    await expect.poll(() => f.conversations.listMessages(conv.id).at(-1)).toMatchObject({
      role: "assistant", content: "Проверим последствия.",
    });
    const offers = (await f.app.inject("/api/documents/" + f.session.id + "/live/suggestions")).json();
    expect(offers).toMatchObject([{ source: "chat", status: "new", data: { kind: "combat", actions: [change], changes: [expect.stringMatching(/Страж.*12.*7/)] } }]);
    expect(f.documents.get(f.session.id)?.fields.combat).toEqual(combat);
  });
  it("uses latest full campaign documents, fields and statuses with IDs and brief despite a stale client plan", async () => {
    const f = setup();
    for (const type of ["npc", "pc", "location", "scene", "secret", "item", "reference"]) {
      f.create(`Карточка ${type}`, `Содержимое ${type}: Сила 3, Ловкость 2.`, type);
    }
    const npc = f.documents.listByCampaign(f.campaign.id).find((d) => d.type === "npc")!;
    const current = f.documents.update(npc.id, { status: "active", fields: { mechanics: { strength: 271828 } }, contentJson: textToDoc("CURRENT_NPC_TEXT_END") })!;
    const removed = f.create("Убрана", "DELETED_MATERIAL");
    f.documents.delete(removed.id);
    f.create("Чужая", "FOREIGN_CAMPAIGN_SECRET", "npc", "another-campaign");

    const input = await start(f, "Измени карточки после разговора", "CLIENT_OLD_SESSION_PLAN");
    const sources = context(input).documents;
    expect(sources).toHaveLength(8);
    expect(sources.find((d) => d.id === current.id)).toMatchObject({ title: current.title, type: "npc", status: "active", updatedAt: current.updatedAt, contentTruncated: false });
    expect(sources.find((d) => d.id === current.id)!.content).toContain("CURRENT_NPC_TEXT_END");
    expect(sources.find((d) => d.id === current.id)!.content).toContain('"mechanics":{"strength":271828}');
    expect(sources.find((d) => d.id === f.session.id)!.content).toBe("SERVER_CURRENT_SESSION_PLAN");
    for (const type of ["pc", "location", "scene", "secret", "item", "reference"]) {
      expect(sources.find((d) => d.type === type)!.content).toBe(`Содержимое ${type}: Сила 3, Ловкость 2.`);
    }
    expect(sources.every((d) => !("images" in d))).toBe(true);
    expect(input.system).toContain("BRIEF: северная готика, магия требует цены.");
    expect(input.system).not.toContain("CLIENT_OLD_SESSION_PLAN");
    expect(input.system).toContain("План сессии:\nSERVER_CURRENT_SESSION_PLAN");
    expect(input.system).toContain("сессию «Сессия 1» кампании «Маяк»");
    expect(input.system).not.toContain("FOREIGN_CAMPAIGN_SECRET");
    expect(input.system).not.toContain("DELETED_MATERIAL");
    expect(input.system).toContain("```edit-doc");
    expect(input.system).toContain("id:");
    expect(input.system).toContain("title:");
    expect(input.system).toContain("rename:");
    expect(input.system).toContain("\n---\n");
    expect(input.system).not.toContain("action: update");
    expect(input.messages.at(-1)?.content).toBe("Измени карточки после разговора");
  });

  it("builds the game prompt on the server with the stored event log", async () => {
    const f = setup();
    const conversation = f.conversations.getOrCreateForDocument(f.campaign.id, f.session.id);
    f.conversations.addMessage(conversation.id, "assistant", "Дверь открыта", { log: { title: "Вскрыли подвал", important: true } });
    const input = await start(f, "Что дальше?");
    expect(input.system).toContain("Лог событий этой сессии:\n- [важно] Вскрыли подвал");
    expect(input.system).toContain("## Прочитай игрокам");
    expect(input.system).toContain(`«Сессия 1» (Сессия) [id: ${f.session.id}]`);
  });

  it("marks oversized sources, keeps small cards and prioritizes a named full card within the shared budget", async () => {
    const f = setup();
    f.create("Большой архив", "A".repeat(200000));
    f.create("Ключевая сцена", "B".repeat(100000) + "TARGET_FINAL_CLUE", "scene");
    f.create("Короткая улика", "SMALL_BUT_ESSENTIAL_CLUE");
    const input = await start(f, "Обнови Ключевая сцена");
    const sources = context(input).documents;
    expect(sources).toHaveLength(4);
    expect(sources.find((d) => d.title === "Ключевая сцена")).toMatchObject({ content: "B".repeat(100000) + "TARGET_FINAL_CLUE", contentTruncated: false });
    expect(sources.find((d) => d.title === "Короткая улика")).toMatchObject({ content: "SMALL_BUT_ESSENTIAL_CLUE", contentTruncated: false });
    expect(sources.find((d) => d.title === "Большой архив")!.contentTruncated).toBe(true);
    expect(sources.reduce((sum, d) => sum + d.content.length, 0)).toBeLessThanOrEqual(180000);
    expect(input.system).toContain("Не выдавай её за полный текст");
  });
});
