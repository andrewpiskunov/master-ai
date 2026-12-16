import { describe, it, expect } from "vitest";
import { ProposalSchema, DraftProposalSchema, ProposalTargetSchema } from "./proposal.js";

describe("proposal schemas", () => {
  it("требует версию у привязки и основание у каждой правки из журнала", () => {
    const target = { documentId: "d", updatedAt: "v1" };
    expect(ProposalTargetSchema.safeParse({ documentId: "d" }).success).toBe(false);
    const change = { before: "", after: "Получил письмо", events: [] };
    const review = { sessionId: "s", changes: [change] };
    expect(ProposalTargetSchema.safeParse({ ...target, review }).success).toBe(false);
    expect(ProposalTargetSchema.parse(target)).toEqual(target);
    const draft = { type: "npc", action: "update", documentId: "d", title: "Барон", content: "Получил письмо" };
    expect(DraftProposalSchema.parse({ ...draft, target })).toEqual(draft);
  });

  it("ProposalSchema принимает валидное предложение", () => {
    const v = {
      id: "p1", campaignId: "c1", conversationId: "k1",
      type: "npc", title: "Барон", content: "Мрачный аристократ.",
      fields: {}, action: "create", status: "pending", createdAt: "2026-06-29T00:00:00.000Z",
    };
    expect(ProposalSchema.parse(v)).toEqual(v);
  });

  it("DraftProposalSchema требует type/title/content", () => {
    const d = DraftProposalSchema.parse({ type: "npc", title: "X", content: "Y" });
    expect(d.title).toBe("X");
  });

  it("ProposalSchema отвергает неизвестный статус", () => {
    expect(() =>
      ProposalSchema.parse({ id: "p", campaignId: "c", conversationId: "k", type: "npc", title: "t", content: "c", fields: {}, status: "maybe", createdAt: "x" }),
    ).toThrow();
  });
});
