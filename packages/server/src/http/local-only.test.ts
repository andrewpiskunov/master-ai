import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "../services/campaigns.js";

const opened: { app: ReturnType<typeof buildApp>; sqlite: ReturnType<typeof createDb>["sqlite"] }[] = [];
afterEach(async () => { for (const f of opened.splice(0)) { await f.app.close(); f.sqlite.close(); } });

function setup() {
  const { db, sqlite } = createDb(":memory:");
  const app = buildApp({ db, sqlite, llm: new FakeProvider(["ok"]) });
  opened.push({ app, sqlite });
  return { app, campaigns: new CampaignService(db) };
}

describe("доступ к API только с этого компьютера", () => {
  it.each([
    ["без Origin, как у скриптов", {}],
    ["интерфейс Vite", { origin: "http://localhost:5173", "sec-fetch-site": "same-origin" }],
    ["другой порт Vite", { origin: "http://127.0.0.1:5176" }],
    ["IPv6", { origin: "http://[::1]:5173", host: "[::1]:5173" }],
  ])("пропускает: %s", async (_name, headers) => {
    const { app } = setup();
    expect((await app.inject({ method: "GET", url: "/api/campaigns", headers })).statusCode).toBe(200);
  });

  it.each([
    ["чужой сайт", { origin: "https://foreign.example" }],
    ["похожее имя", { origin: "http://localhost.foreign.example" }],
    ["изолированная страница", { origin: "null" }],
    ["расширение с именем localhost", { origin: "chrome-extension://localhost" }],
    ["чужое имя, указывающее на 127.0.0.1", { host: "foreign.example:5174" }],
    ["картинка или форма с чужого сайта", { "sec-fetch-site": "cross-site" }],
  ])("отклоняет: %s", async (_name, headers) => {
    const { app } = setup();
    const response = await app.inject({ method: "GET", url: "/api/campaigns", headers });
    expect(response.statusCode).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("чужой сайт не может изменить данные и не получает разрешение CORS", async () => {
    const { app, campaigns } = setup();
    const campaign = campaigns.create({ name: "Маяк" });
    const url = `/api/campaigns/${campaign.id}`;
    const origin = "https://foreign.example";
    const preflight = await app.inject({ method: "OPTIONS", url, headers: { origin, "access-control-request-method": "DELETE" } });
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
    expect((await app.inject({ method: "DELETE", url, headers: { origin } })).statusCode).toBe(403);
    expect(campaigns.get(campaign.id)?.name).toBe("Маяк");
  });
});
