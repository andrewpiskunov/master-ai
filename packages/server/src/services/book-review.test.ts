import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { BookDetails, BookReview } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "./campaigns.js";
import { GameSystemService } from "./game-systems.js";
import { buildSystemContext } from "./system-context.js";

let db: ReturnType<typeof createDb>;
let app: ReturnType<typeof buildApp>;
let svc: GameSystemService;
let system: string;
let draft: BookDetails;
let url: string;
let first: string;
let last: string;
const info = { title: "Знаки", fileName: "rules.md", format: "md" as const, pageCount: null };
const section = { path: ["Река"], text: "Глубокая вода.", page: 10 };
const patch = (data: object) => app.inject({ method: "PATCH", url, payload: data });
const publish = (data: object) => app.inject({ method: "PUT", url, payload: data });
const read = async () => (await app.inject(url)).json<BookDetails>();
const change = (): BookReview => ({
  title: "Новый том", revision: 0, opened: first, excluded: [last],
  edit: { id: first, heading: "Лес", level: 1, page: 15, text: "Тропинка. Ручей." },
});

beforeEach(() => {
  db = createDb(":memory:");
  app = buildApp({ db: db.db, llm: new FakeProvider([]) });
  svc = new GameSystemService(db.db);
  system = svc.create({ name: "Остров", edition: "" }).id;
  draft = svc.addDraft(system, info, [section,
    { ...section, path: ["Река", "Мост"], text: "Переправа." },
    { ...section, path: ["Содержание"], text: "Указатель." },
  ]);
  url = `/api/systems/${system}/books/${draft.id}`;
  first = draft.toc[0].id;
  last = draft.toc[2].id;
});
afterEach(async () => {
  await app.close();
  db.sqlite.close();
});

it("восстанавливает правку и флажки, обновляет пути детей, публикует только исправленный текст", async () => {
  const data = change();
  expect((await patch(data)).json()).toMatchObject({ revision: 1 });
  const result = await read();
  expect(result).toMatchObject({ title: "Новый том", review: { opened: first, excluded: [last], revision: 1 } });
  expect(result.toc.map((r) => r.path)).toEqual([["Лес"], ["Лес", "Мост"], ["Содержание"]]);
  expect(svc.rule(system, first)).toMatchObject({ page: 15, text: "Тропинка. Ручей." });
  expect(svc.search(system, "тропинка")).toEqual([]);
  expect((await patch(data)).statusCode).toBe(409);
  expect((await publish({ title: "Старый", revision: 0 })).statusCode).toBe(409);
  expect((await publish({ title: data.title, revision: 1 })).json()).toMatchObject({ ruleCount: 2, status: "ready" });
  expect(svc.search(system, "тропинка")).toMatchObject([{ id: first, page: 15, bookTitle: data.title }]);
  expect(svc.search(system, "вода указатель")).toEqual([]);
  expect(svc.search(system, "мост")[0].path).toEqual(["Лес", "Мост"]);
  expect((await patch({ ...data, revision: 1 })).statusCode).toBe(409);
  for (const table of ["book_reviews", "book_originals"]) {
    expect(db.sqlite.prepare("SELECT count(*) FROM " + table).pluck().get()).toBe(0);
  }
});

it("разрезает в месте курсора, меняет вложенность, объединяет с предыдущим и возвращает исходную разметку", async () => {
  const data = change();
  const split = { ...data, excluded: [first], edit: { ...data.edit, splitAt: 9 } };
  const response = await patch(split);
  expect(response.statusCode).toBe(200);
  const added = await read();
  expect(response.json().book).toEqual(added);
  const second = added.toc[1].id;
  expect(added.toc.map((r) => r.id)).toEqual([first, second, draft.toc[1].id, last]);
  expect(added.review).toMatchObject({ opened: second, excluded: [first, second] });
  expect(svc.rule(system, first)?.text).toBe("Тропинка.");
  expect(svc.rule(system, second)).toMatchObject({ page: 15, text: "Ручей." });
  const edit = { id: second, heading: "Водоёмы", level: 2, text: "Ручей.", page: null };
  expect((await patch({ ...data, revision: 1, opened: second, edit })).statusCode).toBe(200);
  expect(svc.rule(system, second)).toMatchObject({ path: ["Лес", "Водоёмы"], page: null });
  expect((await patch({ ...data, revision: 2, opened: second, edit: { ...edit, merge: true } })).statusCode).toBe(200);
  expect((await read()).review).toMatchObject({ opened: first, excluded: [last] });
  expect(svc.rule(system, second)).toBeUndefined();
  expect(svc.rule(system, first)).toMatchObject({ text: "Тропинка.\n\nРучей.", page: 15 });
  expect((await patch({ title: info.title, revision: 3, opened: first, excluded: [], reset: true })).statusCode).toBe(200);
  expect(await read()).toMatchObject({ toc: draft.toc, review: { revision: 4, opened: null, excluded: [last] } });
  expect(svc.rule(system, first)).toMatchObject(section);
});

it("отклоняет чужие разделы и неверные правки без побочных изменений", async () => {
  const other = svc.addDraft(system, info, [section]).toc[0].id;
  const data = change();
  for (const edit of [{ heading: " " }, { text: "" }, { level: 0 }, { level: 2 }, { page: -1 }, { page: 1.5 },
    { splitAt: 0 }, { splitAt: 50 }, { splitAt: 2, merge: true }, { merge: true }, { id: other }]) {
    expect((await patch({ ...data, edit: { ...data.edit, ...edit } })).statusCode).toBe(400);
  }
  expect((await patch({ ...data, excluded: [other] })).statusCode).toBe(400);
  expect((await patch({ ...data, opened: other, edit: { ...data.edit, id: other } })).statusCode).toBe(400);
  expect(await read()).toEqual(draft);
  expect(svc.rule(system, first)).toMatchObject(section);
  expect((await patch(data)).statusCode).toBe(200);
  svc.deleteBook(system, draft.id);
  expect(db.sqlite.prepare("SELECT count(*) FROM book_originals").pluck().get()).toBe(0);
});

it("отвечает на запросы во время индексации и не публикует частичный индекс", async () => {
  const book = svc.addDraft(system, info, Array(1000).fill({ ...section, text: "Ветер в парусах. ".repeat(90) }));
  let done = false;
  const saving = svc.saveBook(system, book.id, info.title, []).then(() => { done = true; });
  await setImmediate();
  const list = await app.inject("/api/systems");
  expect(done).toBe(false);
  expect(list.json()[0].ruleCount).toBe(0);
  expect(db.sqlite.prepare("SELECT count(*) FROM system_rules_fts").pluck().get()).toBe(0);
  await saving;
  expect(svc.ruleCount(system)).toBe(1000);
  expect(svc.search(system, "паруса", 1)).toHaveLength(1);
});

it("при новой правке между подготовкой и записью оставляет черновик без индекса", async () => {
  const saving = svc.saveBook(system, draft.id, "Том", []);
  svc.reviewBook(system, draft.id, change());
  await expect(saving).rejects.toMatchObject({ status: 409 });
  expect((await read()).status).toBe("draft");
  expect(svc.ruleCount(system)).toBe(0);
});

it("открывает по короткой ссылке только опубликованный раздел текущей системы кампании", async () => {
  const campaigns = new CampaignService(db.db);
  const campaign = campaigns.create({ name: "Поход", systemId: system });
  const base = `/api/campaigns/${campaign.id}/rules/`;
  const link = base + first.slice(0, 12);
  expect((await app.inject(link)).statusCode).toBe(404);
  await svc.saveBook(system, draft.id, "Реки [том 1]", [last]);
  const prompt = buildSystemContext(svc, system, [{ role: "user", content: "Вода" }]);
  expect(prompt).toContain(`[Реки \\[том 1\\]: Река, стр. 10](#rule-${first.slice(0, 12)})`);
  expect((await app.inject({ method: "HEAD", url: link })).statusCode).toBe(200);
  expect((await app.inject(link)).json()).toMatchObject({ ...section, bookTitle: "Реки [том 1]" });
  expect((await app.inject(base + "123*")).statusCode).toBe(400);
  expect((await app.inject(base + last.slice(0, 12))).statusCode).toBe(404);
  campaigns.update(campaign.id, { systemId: svc.copy(system).id });
  expect((await app.inject(link)).statusCode).toBe(404);
  campaigns.update(campaign.id, { systemId: null });
  expect((await app.inject(link)).statusCode).toBe(404);
});

it("запоминает раскрытую главу без загрузки её текста и не принимает чужую главу", async () => {
  const other = svc.addDraft(system, info, [section]).toc[0].id;
  const state = { title: "Знаки", opened: null, excluded: [], revision: 0 };
  expect((await patch({ ...state, chapter: other })).statusCode).toBe(400);
  expect((await patch({ ...state, chapter: first })).statusCode).toBe(200);
  expect((await read()).review).toEqual({ opened: null, chapter: first, excluded: [], revision: 1 });
  expect(db.sqlite.prepare("SELECT count(*) FROM book_originals").pluck().get()).toBe(0);
});

it("позволяет вернуть прежний уровень, если у главы нет собственного текста", () => {
  const book = svc.addDraft(system, info, [{ ...section, path: ["Местность", "Река"] }]);
  const id = book.toc[0].id;
  const data = { ...change(), opened: id, excluded: [], edit: { ...change().edit!, id } };
  svc.reviewBook(system, book.id, data);
  expect(svc.rule(system, id)?.path).toEqual(["Лес"]);
  svc.reviewBook(system, book.id, { ...data, revision: 1, edit: { ...data.edit, level: 2 } });
  expect(svc.rule(system, id)?.path).toEqual(["Местность", "Лес"]);
});
