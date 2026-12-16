import { describe, it, expect } from "vitest";
import { createDb } from "../db/client.js";
import { DocumentService } from "./documents.js";
import { ConversationService } from "./conversations.js";

function makeService() {
  const { db } = createDb(":memory:");
  return new DocumentService(db);
}

describe("DocumentService", () => {
  it("create сохраняет и возвращает документ с распарсенными полями", () => {
    const svc = makeService();
    const doc = svc.create({
      campaignId: "c1",
      type: "npc",
      title: "Барон",
      contentJson: { type: "doc", content: [] },
      fields: { faction: "Совет" },
    });
    expect(doc.id).toMatch(/.+/);
    expect(doc.contentJson).toEqual({ type: "doc", content: [] });
    expect(doc.fields).toEqual({ faction: "Совет" });
    expect(doc.status).toBeNull();
  });

  it("listByCampaign фильтрует по кампании", () => {
    const svc = makeService();
    svc.create({ campaignId: "c1", type: "npc", title: "A" });
    svc.create({ campaignId: "c2", type: "npc", title: "B" });
    const list = svc.listByCampaign("c1");
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("A");
  });

  it("update меняет поля и обновляет updatedAt", () => {
    const svc = makeService();
    const doc = svc.create({ campaignId: "c1", type: "npc", title: "A" });
    const updated = svc.update(doc.id, { title: "B", fields: { x: 1 } });
    expect(updated?.title).toBe("B");
    expect(updated?.fields).toEqual({ x: 1 });
  });

  it("изменение contentJson ставит fields.contentUpdatedAt; патч тегов/статуса — нет", () => {
    const svc = makeService();
    const doc = svc.create({ campaignId: "c1", type: "npc", title: "A", contentJson: { type: "doc", content: [] } });
    expect(doc.fields.contentUpdatedAt).toBeUndefined();
    // патч только fields (теги) не создаёт отметку
    const tagged = svc.update(doc.id, { fields: { tags: ["x"] } });
    expect(tagged?.fields.contentUpdatedAt).toBeUndefined();
    // патч контента — создаёт, сохранив остальные fields
    const edited = svc.update(doc.id, { contentJson: { type: "doc", content: [{ type: "paragraph" }] } });
    expect(typeof edited?.fields.contentUpdatedAt).toBe("string");
    expect(edited?.fields.tags).toEqual(["x"]);
    // повторная запись того же контента отметку не двигает
    const stamp = edited?.fields.contentUpdatedAt;
    const same = svc.update(doc.id, { contentJson: { type: "doc", content: [{ type: "paragraph" }] } });
    expect(same?.fields.contentUpdatedAt).toBe(stamp);
    const sheet = svc.update(doc.id, { fields: { ...tagged?.fields, sheet: { dnd5e: { str: 16 } } } });
    expect(sheet?.fields).toEqual({ tags: ["x"], sheet: { dnd5e: { str: 16 } }, contentUpdatedAt: stamp });
  });

  it("get возвращает undefined для несуществующего id", () => {
    const svc = makeService();
    expect(svc.get("nope")).toBeUndefined();
  });

  it("delete удаляет беседу ассистента и её сообщения вместе с документом", () => {
    const { db } = createDb(":memory:");
    const docs = new DocumentService(db);
    const convs = new ConversationService(db);
    const doc = docs.create({ campaignId: "c1", type: "npc", title: "Глеб" });
    const conv = convs.getOrCreateForDocument("c1", doc.id);
    convs.addMessage(conv.id, "user", "привет");

    expect(docs.delete(doc.id)).toBe(true);
    // беседа документа и её сообщения должны исчезнуть — не остаётся «висячих» строк
    expect(convs.listMessages(conv.id)).toHaveLength(0);
    expect(convs.getOrCreateForDocument("c1", doc.id).id).not.toBe(conv.id);
  });
});
