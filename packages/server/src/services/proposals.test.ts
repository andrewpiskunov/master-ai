import { describe, it, expect } from "vitest";
import { createDb } from "../db/client.js";
import { applyChange, ProposalConflict, ProposalService, textToDoc } from "./proposals.js";
import { proposals as table } from "../db/schema.js";
import { DocumentService } from "./documents.js";

function setup() {
  const { db } = createDb(":memory:");
  return { proposals: new ProposalService(db), documents: new DocumentService(db) };
}

describe("ProposalService", () => {
  it("не подменяет промах или неоднозначную правку созданием и проверяет версию до начала генерации", () => {
    const { proposals, documents } = setup();
    const campaignId = "c1";
    const old = documents.create({ campaignId, type: "npc", title: "Барон" });
    const snapshot = [old, documents.create({ campaignId, type: "npc", title: "Барон" })];
    const create = (title: string, documentId?: string) => proposals.create({
      campaignId, conversationId: "k1", snapshot, draft: { action: "update", documentId, type: "npc", title, content: "Изменено" },
    });
    expect(() => create("Барон")).toThrow(ProposalConflict);
    expect(() => create("Баронн")).toThrow(ProposalConflict);
    expect(() => create("Барон", "другая")).toThrow(ProposalConflict);
    documents.update(old.id, { title: "Граф" });
    const stale = create("Барон", old.id);
    expect(() => proposals.approve(stale.id, documents)).toThrow(ProposalConflict);
    expect(proposals.approve(create("Барон", snapshot[1].id).id, documents)?.id).toBe(snapshot[1].id);
    expect(documents.listByCampaign(campaignId)).toHaveLength(2);
  });

  it("ошибка модели в типе не мешает найти единственную карточку, у одноимённых тип решает", () => {
    const { proposals, documents } = setup();
    const card = (type: string, title: string) => documents.create({ campaignId: "c1", type, title });
    const update = (type: string, title: string) => proposals.create({
      campaignId: "c1", conversationId: "k1", draft: { action: "update", type, title, content: "Изменено" },
    });
    const lada = card("npc", "Лада");
    expect(proposals.approve(update("location", "лада").id, documents)?.id).toBe(lada.id);
    card("npc", "Туман");
    const guild = card("faction", "Туман");
    expect(proposals.approve(update("faction", "Туман").id, documents)?.id).toBe(guild.id);
    expect(() => update("lore", "Туман")).toThrow(ProposalConflict);
  });

  it("applyChange удаляет, вставляет и заменяет текст на стыке узлов, повтор фразы не угадывает", () => {
    const edit = (md: string, before: string, after: string) => {
      const doc = textToDoc(md) as Parameters<typeof applyChange>[0];
      return applyChange(doc, { before, after }) && doc;
    };
    expect(edit("**Долг**: 50 монет", "Долг: 50 монет", "Долг: 50 монет и конь")).toEqual(textToDoc("**Долг**: 50 монет и конь"));
    expect(edit("**Долг**: 50 монет", "Долг: 50 монет", "Долг: 50")).toEqual(textToDoc("**Долг**: 50"));
    expect(edit("один **два** три", "один два три", "четыре")).toEqual(textToDoc("четыре"));
    expect(edit("да **и** да", "да", "нет")).toBe(false);
  });

  it("открывает старое предложение без привязки и не затирает одноимённый документ", () => {
    const { db, sqlite } = createDb(":memory:");
    const proposals = new ProposalService(db);
    const documents = new DocumentService(db);
    const doc = documents.create({ campaignId: "c", type: "npc", title: "Барон" });
    db.insert(table).values({ campaignId: "c", conversationId: "k", id: "p", type: "npc",
      title: "Барон", content: "Старая правка", action: "update", createdAt: "x" }).run();
    expect(proposals.get("p")?.content).toBe("Старая правка");
    expect(() => proposals.approve("p", documents)).toThrow(ProposalConflict);
    expect(documents.get(doc.id)).toEqual(doc);
    expect(proposals.reject("p")?.status).toBe("rejected");
    sqlite.close();
  });

  it("create сохраняет pending-предложение", () => {
    const { proposals } = setup();
    const p = proposals.create({ campaignId: "c1", conversationId: "k1", draft: { type: "npc", title: "Барон", content: "текст" } });
    expect(p.status).toBe("pending");
    expect(proposals.listByCampaign("c1", "pending")).toHaveLength(1);
  });

  it("approve создаёт документ и помечает approved", () => {
    const { proposals, documents } = setup();
    const p = proposals.create({ campaignId: "c1", conversationId: "k1", draft: { type: "npc", title: "Барон", content: "Мрачный аристократ." } });
    const doc = proposals.approve(p.id, documents);
    expect(doc?.title).toBe("Барон");
    expect(doc?.type).toBe("npc");
    expect(proposals.get(p.id)?.status).toBe("approved");
    expect(documents.listByCampaign("c1")).toHaveLength(1);
  });

  it("reject помечает rejected и не создаёт документ", () => {
    const { proposals, documents } = setup();
    const p = proposals.create({ campaignId: "c1", conversationId: "k1", draft: { type: "npc", title: "X", content: "Y" } });
    proposals.reject(p.id);
    expect(proposals.get(p.id)?.status).toBe("rejected");
    expect(documents.listByCampaign("c1")).toHaveLength(0);
  });

  it("reject не трогает уже одобренное предложение", () => {
    const { proposals, documents } = setup();
    const p = proposals.create({ campaignId: "c1", conversationId: "k1", draft: { type: "npc", title: "X", content: "Y" } });
    proposals.approve(p.id, documents);
    expect(proposals.reject(p.id)).toBeUndefined();
    expect(proposals.get(p.id)?.status).toBe("approved");
  });

  it("approve повторно не создаёт второй документ", () => {
    const { proposals, documents } = setup();
    const p = proposals.create({ campaignId: "c1", conversationId: "k1", draft: { type: "npc", title: "X", content: "Y" } });
    proposals.approve(p.id, documents);
    expect(proposals.approve(p.id, documents)).toBeUndefined();
    expect(documents.listByCampaign("c1")).toHaveLength(1);
  });

  it("approve create-предложения с существующим названием и типом не плодит дубликат", () => {
    const { proposals, documents } = setup();
    const first = documents.create({ campaignId: "c1", type: "lore", title: "Песнь Хора", contentJson: textToDoc("Оригинал.") });
    const p = proposals.create({ campaignId: "c1", conversationId: "k1", draft: { type: "lore", title: "песнь хора", content: "Повтор." } });
    const doc = proposals.approve(p.id, documents);
    expect(doc?.id).toBe(first.id);
    expect(documents.listByCampaign("c1")).toHaveLength(1);
    // содержимое существующего документа не перезаписывается
    expect(JSON.stringify(documents.get(first.id)?.contentJson)).toContain("Оригинал");
    expect(proposals.get(p.id)?.status).toBe("approved");
  });

  it("approve create-предложения с тем же названием, но другим типом создаёт отдельный документ", () => {
    const { proposals, documents } = setup();
    documents.create({ campaignId: "c1", type: "arc", title: "Корона", contentJson: textToDoc("Арка.") });
    const p = proposals.create({ campaignId: "c1", conversationId: "k1", draft: { type: "secret", title: "Корона", content: "Секрет." } });
    const doc = proposals.approve(p.id, documents);
    expect(doc?.type).toBe("secret");
    expect(documents.listByCampaign("c1")).toHaveLength(2);
  });

  it("textToDoc делает параграфы из строк", () => {
    const doc = textToDoc("первая\nвторая") as { content: unknown[] };
    expect(doc.content).toHaveLength(2);
  });

  // Паритет с веб-конвертером markdownToDoc: тот же образец markdown должен давать
  // тот же нормализованный текст. Зеркальный тест — packages/web/src/features/documents/editor/convparity.test.ts;
  // при изменении образца или ожидания правьте оба.
  it("паритет с markdownToDoc (веб): одинаковый извлечённый текст", async () => {
    const { proseMirrorToText } = await import("./prosemirror-text.js");
    const md = "## Заголовок\nАбзац с **жирным** и *курсивом*.\n- первый пункт\n- второй пункт\n1. раз\n2. два";
    const normalized = proseMirrorToText(textToDoc(md)).replace(/\n+/g, "\n").trim();
    expect(normalized).toBe("Заголовок\nАбзац с жирным и курсивом.\nпервый пункт\nвторой пункт\nраз\nдва");
  });
});
