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
  return { live: new LiveService(db), documents, session, sqlite };
}
const phrase = (sessionId: string, second: number, text: string) => ({
  sessionId, source: "gm" as const, text,
  startedAt: `2026-12-16T18:00:0${second}.000Z`, endedAt: `2026-12-16T18:00:0${second + 1}.000Z`,
});

describe("LiveService", () => {
  it("новая сессия получает настройки и сцену по умолчанию", () => {
    const { live, session } = setup();
    expect(live.state(session.id)).toEqual({
      settings: { hints: true, journal: true, music: false, intervalSec: 20 },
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
