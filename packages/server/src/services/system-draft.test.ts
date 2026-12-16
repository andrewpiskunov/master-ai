import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GameSystemSchema, type SystemDraft } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "./campaigns.js";
import { selectDraftSections } from "./system-draft.js";
import { UsageService } from "./usage.js";

let database: ReturnType<typeof createDb>;
let app: ReturnType<typeof buildApp>;
let campaigns: CampaignService;
let id: string;
const llm = new FakeProvider([]);
const complete = vi.spyOn(llm, "complete");
const info = { title: "Знаки", fileName: "rules.md", format: "md" as const, pageCount: null };
const section = { page: 5, path: ["Основы", "Риск"], text: "Разрешите спор монетой." };

function answer(...messages: unknown[]) {
  for (const msg of messages) {
    const fake = new FakeProvider([typeof msg === "string" ? msg : JSON.stringify(msg)]);
    complete.mockImplementationOnce((input, opts) => fake.complete(input, opts));
  }
}

function book(sections = [section]) {
  const systems = campaigns.systems;
  const draft = systems.addDraft(id, info, sections);
  return systems.saveBook(id, draft.id, info.title, []);
}
const post = (payload = {}, headers = {}) => app.inject({ method: "POST", url: "/api/systems/" + id + "/draft", payload, headers });

beforeEach(() => {
  database = createDb(":memory:");
  campaigns = new CampaignService(database.db);
  id = campaigns.systems.create({ name: "Остров", edition: "1" }).id;
  complete.mockReset();
  app = buildApp({ db: database.db, llm });
});

afterEach(async () => {
  await app.close();
  database.sqlite.close();
});

it("выбирает разделы по заголовкам, учитывает оба запроса и отдаёт исправленный черновик без записи", async () => {
  await book([section, { ...section, path: ["Бестиарий", "Тритон"], text: "Хвост." }]);
  campaigns.systems.addDraft(id, info, [{ ...section, path: ["Черновик"] }]);
  const original = campaigns.systems.get(id);
  const campaign = campaigns.create({ name: "Восток" });
  const track = { name: "Дух", max: 5, direction: "up", kind: "clock" };
  answer({ sections: [1, 200, 1, -3, "2"] }, {
    core: "я".repeat(6100), turnOrder: { kind: "sides" },
    tracks: [track, { ...track, id: "dukh" }, { ...track, max: -1 }],
    checks: [{ name: "Спор", kind: "under", dice: "1d6", outcomes: [{ name: "Да" }] }, { kind: "pool" }],
    sheets: { pc: [{ title: "Лист", fields: [{ label: "Мечта", type: "text" }, {}] }] },
    examples: [{ situation: "Шум", answer: "Проверка" }], lexicon: [{ term: "Спор", words: ["поспорить"] }, {}],
  });
  const response = await post({ campaignId: campaign.id });
  expect(response.statusCode).toBe(200);
  const { definition, warnings, sources } = response.json<SystemDraft>();
  expect(complete).toHaveBeenCalledTimes(2);
  const [toc, rules] = complete.mock.calls.map(([input]) => input.messages[0].content);
  expect(toc).toMatch(/1.*Основы → Риск/);
  expect(toc).not.toMatch(/Тритон|монетой|Черновик/);
  expect(rules).toContain(section.text);
  expect(rules).not.toContain("Хвост");
  expect(sources).toEqual([{ bookTitle: info.title, path: section.path, page: 5 }]);
  expect(GameSystemSchema.parse(definition)).toEqual(definition);
  expect(definition.core).toHaveLength(6000);
  expect(definition.tracks.map((t) => t.id)).toEqual(["dukh", "dukh_2"]);
  expect(definition.checks).toMatchObject([{ id: "spor", outcomes: [{ id: "da" }] }]);
  expect(definition.sheets.pc[0].fields).toMatchObject([{ id: "mechta" }]);
  expect(definition.lexicon).toHaveLength(1);
  expect(warnings.join(" ")).toMatch(/Проверки → 2/);
  expect(warnings.join(" ")).toMatch(/Шкалы → 3/);
  expect(campaigns.systems.get(id)).toEqual(original);
  expect(new UsageService(database.db).statsByCampaign(campaign.id).total.requests).toBe(2);
});

it("ограничивает оглавление и текст, сообщает о втором шаге и повторяет неразборчивый ответ", async () => {
  await book(Array.from({ length: 600 }, (_, i) => ({ ...section, path: ["Правила", "Проверки и другие важные правила " + i], text: "а".repeat(1800) })));
  answer([1], "???", 'Ответ: {"core":"Шаг"}');
  const response = await post({}, { accept: "application/x-ndjson" });
  const lines = response.body.trim().split("\n").map((line) => JSON.parse(line));
  expect(lines).toMatchObject([{ step: 2 }, { definition: { core: "Шаг" } }]);
  expect(complete.mock.calls[0][0].messages[0].content.length).toBeLessThanOrEqual(24000);
  expect(complete.mock.calls[1][0].messages[0].content).toHaveLength(60000);
  expect(complete.mock.calls[2][0].system).toContain("Ошибка");
});

it("восстанавливает ссылки диапазонов и пропускает отдельную проверку с неверной границей", async () => {
  await book();
  const check = {
    name: "Прыжок", kind: "bands", dice: "2d6",
    outcomes: [{ id: "Да", name: "Успех" }, { name: "Провал" }],
    bands: [{ min: null, max: 6, outcome: "Провал" }, { min: 7, max: null, outcome: "Да" }],
  };
  answer([1], { core: "Прыжок", checks: [check, { ...check, bands: [false, null] }] });
  const result = (await post()).json<SystemDraft>();
  expect(result.definition.checks).toMatchObject([{ bands: [{ outcome: "proval" }, { outcome: "uspekh" }] }]);
  expect(result.warnings.join(" ")).toContain("Проверки → 2 → Диапазоны");
});

it("отказывается от выдуманных номеров и пустого описания после одного повтора", async () => {
  await book();
  answer([55], "не JSON");
  expect((await post()).statusCode).toBe(502);
  expect(complete).toHaveBeenCalledTimes(2);
  answer([1], {}, { checks: [{}] });
  expect((await post()).statusCode).toBe(502);
  expect(complete).toHaveBeenCalledTimes(5);
});

it("не обращается к ИИ для встроенной системы, черновиков книг и неверной кампании", async () => {
  expect((await post()).statusCode).toBe(400);
  campaigns.systems.addDraft(id, info, [section]);
  expect((await post()).statusCode).toBe(400);
  await book();
  expect((await post({ campaignId: 7 })).statusCode).toBe(400);
  expect((await post({ campaignId: "нет" })).statusCode).toBe(404);
  campaigns.systems.syncBuiltin(fileURLToPath(new URL("../../systems", import.meta.url)));
  id = "universal";
  expect((await post()).statusCode).toBe(403);
  expect(complete).not.toHaveBeenCalled();
});

it("передаёт отмену провайдеру и не повторяет прерванный запрос", async () => {
  await book();
  const controller = new AbortController();
  const llmFor = vi.fn(() => llm);
  answer([1]);
  complete.mockImplementationOnce(async function* (_input, options) {
    controller.abort();
    options!.signal!.throwIfAborted();
    yield "{}";
  });
  const finish = await selectDraftSections({
    campaignsSvc: campaigns, systemsSvc: campaigns.systems, llmFor, trackUsage: () => ({ onUsage: vi.fn() }),
  }, id, undefined, controller.signal);
  await expect(finish()).rejects.toMatchObject({ name: "AbortError" });
  expect(llmFor).toHaveBeenCalledWith(undefined, "main");
  expect(complete).toHaveBeenCalledTimes(2);
  expect(complete.mock.calls[1][1]?.signal).toBe(controller.signal);
});
