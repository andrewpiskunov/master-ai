import { fileURLToPath } from "node:url";
import { describe, it, expect, vi } from "vitest";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "./campaigns.js";
import { DocumentService } from "./documents.js";
import { buildGamePrompt } from "./game-prompt.js";
import { buildWorkshopContext } from "./workshop-context.js";

describe("Карточки в контексте ИИ", () => {
  it("отдаёт описание без оглавления, передаёт текущий лист только ИИ и учитывает бой в чате", async () => {
    const { db, sqlite } = createDb(":memory:");
    const campaigns = new CampaignService(db);
    campaigns.systems.syncBuiltin(fileURLToPath(new URL("../../systems", import.meta.url)));
    const documents = new DocumentService(db);
    const llm = new FakeProvider(["ответ"]);
    const spy = vi.spyOn(llm, "complete");
    const app = buildApp({ db, llm });
    try {
      const url = "/api/systems/dnd5e/definition";
      expect((await app.inject({ url })).json()).toEqual(campaigns.systems.ready("dnd5e"));
      expect((await app.inject({ url: "/api/systems/missing/definition" })).statusCode).toBe(404);
      expect((await app.inject({ url: "/api/systems/" + "a".repeat(101) + "/definition" })).statusCode).toBe(414);
      const campaignId = campaigns.create({ name: "Остров", systemId: "dnd5e" }).id;
      const pc = documents.create({ campaignId, title: "Барон", type: "pc", fields: {
        sheet: { dnd5e: { str: 16, hp: 12, hp_max: 20 }, other: { story: "ЗАКРЫТО" } }, tags: ["знатный"],
      } });
      const session = documents.create({ campaignId, title: "Лес", type: "session", fields: {
        combat: { round: 7, turn: 0, combatants: [{ name: "Барон", hp: 8, maxHp: 20, conditions: "ослеплён" }] },
      } });
      const ask = async (url: string, payload: Record<string, unknown> = {}) => {
        const response = await app.inject({ method: "POST", url, payload });
        expect(response.statusCode).toBeLessThan(300);
        return spy.mock.calls.at(-1)![0];
      };
      const message = "Кто здесь?";
      const workshop = await ask(`/api/campaigns/${campaignId}/brainstorm`, { message });
      const assistant = await ask(`/api/documents/${pc.id}/assistant`, { message });
      const game = await ask(`/api/documents/${session.id}/assistant`, { message, mode: "game" });
      const summary = await ask(`/api/documents/${session.id}/next-session`);
      for (const prompt of [workshop.system, assistant.system, game.system, summary.messages.at(-1)?.content]) {
        expect(prompt).toContain("Сила: 16; Хиты: 12 из 20");
        expect(prompt).not.toContain("ЗАКРЫТО");
      }
      expect(game.system).toContain("раунд 7, ход — Барон");
      expect(game.system).toContain("Хиты 8/20");
      expect(game.system).toContain("ослеплён");
      expect(game.system).toContain("знатный");
      expect(game.system).not.toMatch(/"combatants"|"hp_max"/);
      expect(JSON.stringify(game.messages)).not.toMatch(/ослеплён|Сила: 16/);

      const selected = { id: "dnd5e", definition: campaigns.systems.ready("dnd5e")! };
      const empty = { ...pc, fields: { tags: ["знатный"] } };
      expect(buildWorkshopContext([{ ...pc, fields: { ...empty.fields, sheet: { other: { str: 5 } } } }], [], "", {}, "game", selected))
        .toEqual(buildWorkshopContext([empty], [], "", {}, "game"));
      const input = { campaignName: "Лес", session: { ...session, fields: {} }, messages: [], documents: [empty] };
      expect(buildGamePrompt({ ...input, system: selected })).toBe(buildGamePrompt(input));
    } finally {
      await app.close();
      sqlite.close();
    }
  });
});
