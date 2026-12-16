import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "./campaigns.js";
import { DocumentService } from "./documents.js";
import { GameSystemService } from "./game-systems.js";
import { buildSystemContext } from "./system-context.js";
import { TransferService } from "./transfer.js";

const tmp = fileURLToPath(new URL("../../../../.superpowers/tmp/", import.meta.url));
const rules = "# Бой\n<!-- стр. 94 -->\n## Захват\nХватай на 1d6.\n## Защита\nБонус к КД при захвате.\n## Полёт\nБрось d20.";
let dir: string;
let svc: GameSystemService;
let database: ReturnType<typeof createDb>;
let app: ReturnType<typeof buildApp>;
const llm = new FakeProvider(["ответ"]);
const complete = vi.spyOn(llm, "complete");

function write(key: string, text: string) {
  const folder = join(dir, key);
  mkdirSync(join(folder, "rules"), { recursive: true });
  writeFileSync(join(folder, "system.json"), JSON.stringify({
    meta: { name: "Остров" }, core: "ВЫЖИМКА", turnOrder: { kind: "free" },
    checks: [{ id: "roll", name: "Удача", kind: "modifier", dice: "1d6", outcomes: [{ id: "ok", name: "Уцелел" }] }],
    examples: [{ situation: "Шторм", answer: "ОБРАЗЕЦ" }],
  }));
  writeFileSync(join(folder, "rules", "01.md"), text);
}

beforeEach(() => {
  mkdirSync(tmp, { recursive: true });
  dir = mkdtempSync(join(tmp, "systems-"));
  database = createDb(":memory:");
  svc = new GameSystemService(database.db);
  write("island", rules);
  svc.syncBuiltin(dir);
  complete.mockClear();
  app = buildApp({ db: database.db, llm });
});

afterEach(async () => {
  await app.close();
  database.sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Комплект и поиск", () => {
  it("принимает обе поставляемые системы без файлов перевода", () => {
    for (const id of ["universal", "dnd5e"]) {
      mkdirSync(join(dir, id));
      copyFileSync(new URL(`../../systems/${id}/system.json`, import.meta.url), join(dir, id, "system.json"));
    }
    svc.syncBuiltin(dir);
    expect(svc.ready("dnd5e")?.checks).toHaveLength(5);
    expect(svc.ready("dnd5e")?.meta.attribution).toContain("Wizards of the Coast LLC");
    expect(svc.ready("dnd5e")?.sheets.npc.length).toBeGreaterThan(0);
    expect(svc.ready("universal")?.core).toBe("");
    expect(buildSystemContext(svc, "universal", [])).toBe("");
  });

  it("пропускает тот же хэш, обновляет индекс и сохраняет id при повторной загрузке", () => {
    const toc = svc.get("island")!.toc;
    const writes = () => database.sqlite.prepare("select total_changes()").pluck().get();
    const before = writes();
    svc.syncBuiltin(dir);
    expect(writes()).toBe(before);
    write("island", "# Море\nПаруса");
    svc.syncBuiltin(dir);
    expect(svc.search("island", "захват")).toHaveLength(0);
    expect(svc.search("island", "парус")).toHaveLength(1);
    write("island", rules);
    svc.syncBuiltin(dir);
    expect(svc.get("island")!.toc).toEqual(toc);
    expect(svc.search("island", "захват")).toHaveLength(2);
  });

  it("изолирует ошибки JSON и правил, откатывает замену при сбое внутри транзакции", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      write("bad", rules);
      writeFileSync(join(dir, "bad/system.json"), '{"meta":{}}');
      write("island", "нет главы");
      write("other", "# Лес\nДуб");
      svc.syncBuiltin(dir);
      expect(error).toHaveBeenCalledTimes(2);
      expect(svc.ready("bad")).toBeUndefined();
      expect(svc.search("other", "дуб")).toHaveLength(1);
      expect(svc.search("island", "захват")).toHaveLength(2);
      writeFileSync(join(dir, "island/rules/01.md"), Buffer.from([35, 32, 65, 10, 255]));
      svc.syncBuiltin(dir);
      expect(svc.search("island", "захват")).toHaveLength(2);
      database.sqlite.exec("CREATE TRIGGER broken BEFORE INSERT ON system_rules BEGIN SELECT RAISE(ABORT, 'сбой'); END");
      write("island", "# Новая\nТекст");
      svc.syncBuiltin(dir);
      expect(svc.search("island", "захват")).toHaveLength(2);
      expect(svc.search("island", "текст")).toHaveLength(0);
      expect(svc.ruleCount("island")).toBe(3);
    } finally { error.mockRestore(); }
  });

  it("ищет по основам через OR, повышает вес пути, не принимает синтаксис FTS", () => {
    expect(svc.search("island", 'как если можно что НЕИЗВЕСТНОЕ "захватом"* - OR () :^').map((r) => r.path[1])).toEqual(["Захват", "Защита"]);
    expect(svc.search("island", "что можно если как")).toEqual([]);
    expect(svc.search("island", "КД 1D6 d20")).toHaveLength(3);
    expect(svc.search("island", "полетом")[0].path).toEqual(["Бой", "Полёт"]);
    expect(svc.search("island", "бой")).toHaveLength(3);
  });

  it("находит раздел в первой пятёрке для 30 вопросов на небольшом тестовом комплекте", () => {
    const cases = [
      ["Концентрация", "После урона проверьте Телосложение.", "Как сбить концентрацию мага?"],
      ["Захват", "Схваченный не может двигаться.", "Как освободиться от захвата?"],
      ["Падение", "Высота определяет урон.", "Как считать урон при падении?"],
      ["Отдых", "Долгий отдых занимает ночь.", "Что восстанавливается после долгого отдыха?"],
      ["Критическое попадание", "Бросьте дополнительные кубы урона.", "Что удваивается на критическом попадании?"],
      ["Спасброски от смерти", "Считайте успехи и провалы отдельно.", "Что при единице на спасброске от смерти?"],
      ["Временные хиты", "Новый запас заменяет старый.", "Складываются ли временные хиты?"],
      ["Помеха", "Преимущество устраняет помеху.", "Как быть с преимуществом и двумя помехами?"],
      ["Укрытие", "Половина даёт бонус к КД.", "Что даёт половинное укрытие?"],
      ["Уязвимость", "Урон увеличивается.", "Если есть уязвимость к холоду, сколько урона?"],
      ["Сопротивление", "Уменьшите урон вдвое.", "Как округлить урон при сопротивлении?"],
      ["Инициатива", "При равенстве договоритесь о порядке.", "У двоих равная инициатива, кто ходит первым?"],
      ["Истощение", "Каждый уровень добавляет эффект.", "Как снять уровень истощения?"],
      ["Реакция", "Возвращается в начале хода.", "Когда можно снова потратить реакцию?"],
      ["Бонусное действие", "Одно за ход.", "Можно ли два бонусных действия?"],
      ["Рывок", "Увеличивает запас движения.", "Что со скоростью после рывка?"],
      ["Сложная местность", "Расход движения повышен.", "Как пройти по сложной местности?"],
      ["Скрытность", "Проверка Ловкости против Восприятия.", "Чем проверяют скрытность?"],
      ["Атаки по возможности", "Реакция на уход из зоны досягаемости.", "Когда выход из досягаемости вызывает атаку?"],
      ["Заклинания", "Расходуйте подходящую ячейку.", "Можно ли усилить заклинание ячейкой выше?"],
      ["Заговоры", "Не расходуют ячейки.", "Нужны ли ячейки для заговоров?"],
      ["Невидимость", "Скрывает от обычного зрения.", "Как обнаружить цель под невидимостью?"],
      ["Тёмное зрение", "В темноте не различает цвета.", "Видно ли цвета с темным зрением?"],
      ["Пассивная проверка", "Учитывайте бонусы к проверке.", "Как подсчитать пассивную проверку Восприятия?"],
      ["Состязание", "Сравните результаты проверок.", "Что значит ничья в состязании?"],
      ["Утопление", "Сколько можно задерживать дыхание, зависит от Телосложения.", "Надолго ли хватит дыхания под водой?"],
      ["Отравление", "Даёт помеху на проверки.", "Какие помехи при отравлении?"],
      ["Уклонение", "Защищает от видимого противника.", "Когда перестаёт действовать уклонение?"],
      ["Стабилизация", "Проверка Медицины.", "Какая СЛ Медицины для стабилизации?"],
      ["Скорость полёта", "Без опоры есть риск упасть.", "Что если скорость полета снизилась до нуля?"],
    ];
    write("sample", "# Примеры\n" + cases.map(([title, body]) => `## ${title}\n${body}`).join("\n"));
    svc.syncBuiltin(dir);
    for (const [title, , query] of cases) {
      expect.soft(svc.search("sample", query, 5).map((rule) => rule.path[1]), query).toContain(title);
    }
  });

  it("возвращает оглавление, оригинальные фрагменты и полный текст только в своей системе", async () => {
    write("other", "# Примеры\n" + Array.from({ length: 25 }, (_, i) => `## ${i}\nПолет\n`).join(""));
    svc.syncBuiltin(dir);
    const base = "/api/systems/island";
    expect((await app.inject("/api/systems")).json()).toContainEqual(expect.objectContaining({ id: "island", key: "island", ruleCount: 3 }));
    const { toc, definition } = (await app.inject(base)).json();
    expect(definition.core).toBe("ВЫЖИМКА");
    expect(toc[0]).not.toHaveProperty("text");
    const hits = (await app.inject(base + "/rules?q=1d6")).json();
    expect(hits).toEqual([{ ...toc[0], snippet: "Хватай на 1d6." }]);
    expect((await app.inject(base + "/rules/" + toc[0].id)).json()).toEqual({ ...toc[0], text: "Хватай на 1d6." });
    expect((await app.inject("/api/systems/other/rules/" + toc[0].id)).statusCode).toBe(404);
    expect((await app.inject("/api/systems/other/rules?q=" + encodeURIComponent("полёт"))).json()).toHaveLength(20);
    for (const suffix of ["", "?q=%20", "?q=a&q=b", "?q=" + "a".repeat(501)]) {
      expect((await app.inject(base + "/rules" + suffix)).statusCode).toBe(400);
    }
    expect((await app.inject("/api/systems/unknown")).statusCode).toBe(404);
  });
});

describe("Книги мастера", () => {
  const url = "/api/systems/island";
  const info = { title: "Звёзды", fileName: "тайна.md", format: "md" as const, pageCount: null };
  const secret = { path: ["Море", "Маяк"], page: 195, text: "Светляки собираются на 1к6." };
  const put = (path: string, payload: object) => app.inject({ method: "PUT", url: path, payload });

  it("скрывает черновик, проверяет владельца, публикует только выбранное и сохраняет книгу при обновлении комплекта", async () => {
    const draft = svc.addDraft("island", info, [secret, { path: ["Содержание"], page: 1, text: "Легенды" }]);
    const path = url + "/books/" + draft.id;
    expect((await app.inject(path)).json()).toEqual(draft);
    expect(draft.toc.map((r) => r.suggestedExclude)).toEqual([false, true]);
    const [keep, drop] = draft.toc;
    expect((await app.inject(url + "/rules/" + keep.id)).json().text).toBe(secret.text);
    expect(svc.get("island")!.toc).toHaveLength(3);
    expect(svc.list()[0].ruleCount).toBe(3);
    expect(svc.ruleCount("island")).toBe(3);
    expect(svc.search("island", "светляк")).toEqual([]);
    const context = () => buildSystemContext(svc, "island", [{ role: "user", content: "светляки" }]);
    expect(context()).not.toContain("Светляки");
    const save = { title: "Созвездия", excluded: [drop.id] };
    expect((await put(path.replace("island", "other"), save)).statusCode).toBe(404);
    expect((await put(path, { ...save, excluded: [keep.id, drop.id] })).statusCode).toBe(400);
    expect((await put(path, { ...save, excluded: [drop.id, "чужой"] })).statusCode).toBe(400);
    expect((await put(path, save)).json()).toMatchObject({ status: "ready", ruleCount: 1 });
    expect(svc.list()[0].ruleCount).toBe(4);
    expect(svc.rule("island", drop.id)).toBeUndefined();
    expect(context()).toContain("Созвездия: Море → Маяк, стр. 195");
    expect((await put(path, { title: "Ночь", excluded: [keep.id] })).statusCode).toBe(400);
    expect((await put(path, { title: "Ночь" })).statusCode).toBe(200);
    write("island", "# Река\nПереправа");
    svc.syncBuiltin(dir);
    expect(svc.get("island")!.toc).toHaveLength(2);
    expect(svc.search("island", "1D6")).toEqual([{ ...secret, id: keep.id, systemId: "island", bookId: draft.id, bookTitle: "Ночь" }]);
    expect(context()).toContain("Ночь: Море → Маяк, стр. 195");
    const campaign = new CampaignService(database.db).create({ name: "Порт", systemId: "island" });
    const data = new TransferService(database.db).export(campaign.id);
    expect(JSON.stringify(data)).not.toMatch(/Светляки|Маяк|Ночь|тайна\.md/);
    expect(JSON.stringify(data)).not.toContain(draft.id);
    expect((await app.inject({ method: "DELETE", url: path })).statusCode).toBe(200);
    expect(svc.rule("island", keep.id)).toBeUndefined();
    expect(database.sqlite.prepare("SELECT rule_id FROM system_rules_fts").all()).toHaveLength(1);
    expect(svc.get("island")!.books).toEqual([]);
  });

  it("не упирается в лимит параметров SQLite при большом числе исключений", async () => {
    const draft = svc.addDraft("island", info, Array(1501).fill(secret));
    const result = await put(url + "/books/" + draft.id, { title: "Маяки", excluded: draft.toc.slice(1).map((r) => r.id) });
    expect(result.json()).toMatchObject({ ruleCount: 1, toc: [{ id: draft.toc[0].id }] });
  });

  it("отличает короткое точное название от упоминаний в главе и в пути подразделов", async () => {
    const sections = Array.from({ length: 10 }, (_, i) => ({
      path: ["Манёвры", "Разворот", "Вариант " + i], page: i + 1,
      text: "Разворот против ветра меняет скорость корабля. ".repeat(45),
    }));
    const target = { path: ["Манёвры", "Разворот"], page: 25, text: "Потратьте одно действие." };
    const draft = svc.addDraft("island", info, [...sections, target]);
    await svc.saveBook("island", draft.id, info.title, []);
    expect(svc.search("island", "Скорость корабля после разворота", 1)[0].path).toEqual(target.path);
    expect(svc.search("island", "разворот вариант 3", 1)[0].path.at(-1)).toBe("Вариант 3");
  });

  it.each([
    ["таблице", "| Вещество | Цена |\n| --- | --- |\n| Янтарь | 15 |"],
    ["списке", "- **Янтарь** — 15 монет."],
    ["ячейке таблицы", "| Поселение | Товары |\n| --- | --- |\n| Порт | Соль, янтарь и перец |"],
    ["тексте пункта", "1. В порту купите янтарь для обмена."],
  ])("поднимает точное совпадение в %s и сохраняет находки в тексте", async (_, entry) => {
    const chapters = Array.from({ length: 12 }, (_, i) => ({
      path: ["Путевые заметки", "Город " + i], page: i + 1, text: "На рынке видели янтарь.",
    }));
    const catalog = { path: ["Торговля", "Прейскурант"], page: 20,
      text: "Товар зависит от сезона. ".repeat(80) + "\n\n" + entry };
    const draft = svc.addDraft("island", info, [...chapters, catalog]);
    await svc.saveBook("island", draft.id, info.title, []);
    const found = svc.search("island", "янтарь", 5);
    expect(found.map((r) => r.page)).toContain(20);
    expect(found).toHaveLength(5);
    expect(svc.search("island", "рынке", 1)[0]?.path[0]).toBe("Путевые заметки");
  });

  it("ставит в начало выдачи характеристики существа с запрошенным именем", async () => {
    const draft = svc.addDraft("island", info, ["Мотылёк", "Шелест", "Зимник", "Облачник", "Крапинка", "Серпик"].map((name) =>
      ({ path: ["Обитатели сада", name], page: 25, text: "Класс доспеха 12. Слышит шаги в траве. Действия. Зов." })));
    await svc.saveBook("island", draft.id, "Сад", []);
    expect(svc.search("island", "класс доспеха Серпика")[0].path.at(-1)).toBe("Серпик");
  });

  it("запрещает правки комплекта, создаёт готовую систему и удаляет её с книгами только после отвязки", async () => {
    const input = { name: "Край", edition: "1" };
    const changes = { ...input, edition: "2", core: "Считаем фонари." };
    expect((await put(url, changes)).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(403);
    const created = (await app.inject({ method: "POST", url: "/api/systems", payload: input })).json();
    const path = "/api/systems/" + created.id;
    expect(created.definition).toMatchObject({ tracks: [{ id: "hp" }], turnOrder: { kind: "initiative" } });
    expect(svc.list()).toContainEqual(expect.objectContaining({ ...input, status: "ready", builtin: false }));
    expect((await put(path, { ...changes, core: "я".repeat(6001) })).statusCode).toBe(400);
    expect((await put(path, changes)).json().definition).toMatchObject({ core: changes.core, meta: { edition: "2" } });
    const draft = svc.addDraft(created.id, info, [secret]);
    await svc.saveBook(created.id, draft.id, info.title, []);
    svc.addDraft(created.id, info, [secret]);
    const campaigns = new CampaignService(database.db);
    const selected = ["Облака", "Порт"].map((name) => campaigns.create({ name, systemId: created.id }));
    const remove = () => app.inject({ method: "DELETE", url: path });
    const failure = await remove();
    expect(failure.statusCode).toBe(409);
    for (const c of selected) {
      expect(failure.json().error).toContain(c.name);
      campaigns.update(c.id, { systemId: null });
    }
    expect((await remove()).statusCode).toBe(200);
    expect(svc.ready(created.id)).toBeUndefined();
    for (const table of ["system_books", "system_rules", "system_rules_fts"]) {
      expect(database.sqlite.prepare(`SELECT * FROM ${table} WHERE system_id = ?`).all(created.id)).toEqual([]);
    }
  });
});

describe("Описание мастера", () => {
  const info = { title: "Тайный том", fileName: "секрет.md", format: "md" as const, pageCount: null };
  const secret = { path: ["Скрытый путь"], page: 17, text: "Синяя птица." };

  it("дополняет вопрос только по всем основам фразы и сохраняет прямой запрос", async () => {
    const { id, definition } = svc.create({ name: "Путь", edition: "" });
    const sections = Array.from({ length: 10 }, (_, i) =>
      ({ ...secret, path: ["Совет " + i], text: "Руку крепко держу, держу чужую руку." }));
    const book = svc.addDraft(id, info, [...sections, { ...secret, path: ["Захват", "Примеры"], text: "Захват захват" },
      ...["Захват", "Помощь"].map((title) => ({ ...secret, path: [title] }))]);
    await svc.saveBook(id, book.id, info.title, []);
    const legacy = { ...definition, lexicon: undefined };
    database.sqlite.prepare("update game_systems set definition = ? where id = ?").run(JSON.stringify(legacy), id);
    expect(svc.get(id)?.definition.lexicon).toEqual([]);
    expect(svc.search(id, "помочь")).toEqual([]);
    svc.update(id, { ...definition, lexicon: [
      { term: "Захват", words: ["держу за руку", "если"] }, { term: "Помощь", words: ["помочь"] },
    ] });
    expect(svc.search(id, "руки крепко держу", 1)[0].path).toEqual(["Захват"]);
    expect(svc.search(id, "только руку").some((r) => r.path[0] === "Захват")).toBe(false);
    expect(svc.search(id, "помочь", 1)[0].path).toEqual(["Помощь"]);
    expect(svc.search(id, "помочь при захвате", 1)[0].path).toEqual(["Захват"]);
  });

  it("находит бытовые названия и варианты перевода в словарике D&D", async () => {
    svc.syncBuiltin(fileURLToPath(new URL("../../systems", import.meta.url)));
    const cases = [["Врасплох", "Внезапно напали"], ["Толкание существа", "Подставил подножку"],
      ["Захват", "Вцепился в плащ"], ["Падение", "Рухнул с крыши"], ["Скрытность", "Хочу спрятаться"]];
    const book = svc.addDraft("dnd5e", info, cases.map(([title]) => ({ ...secret, path: [title] })));
    await svc.saveBook("dnd5e", book.id, info.title, []);
    for (const [title, query] of cases) expect(svc.search("dnd5e", query)[0]?.path).toEqual([title]);
    expect(svc.search("dnd5e", "урон за ход и бросок")).toEqual([]);
  });

  it("создаёт системы по проверенным заготовкам и не добавляет сами заготовки в комплект", async () => {
    svc.syncBuiltin(fileURLToPath(new URL("../../systems", import.meta.url)));
    expect(svc.list().filter((s) => s.builtin).map((s) => s.id).sort()).toEqual(["dnd5e", "island", "universal"]);
    const create = (template: string) => app.inject({ method: "POST", url: "/api/systems",
      payload: { name: "Остров", edition: "Вторая", template } });
    expect((await create("../dnd5e/system")).statusCode).toBe(400);
    const minimal = await app.inject({ method: "POST", url: "/api/systems", payload: { name: "Остров" } });
    expect(minimal.json().definition.meta).toMatchObject({ edition: "", attribution: "", license: "" });
    expect((await create("empty")).json().definition).toMatchObject({ core: "", checks: [], tracks: [{ id: "hp" }] });
    for (const [template, check] of Object.entries({
      d20: { kind: "modifier", dice: "1d20" }, bands: { kind: "bands", dice: "2d6" },
      pool: { kind: "pool", die: 10, successAt: 7 }, under: { kind: "under", dice: "1d100" },
      best: { kind: "bands", dice: "1d6", basis: expect.stringContaining("лучший") },
    })) {
      const result = await create(template);
      expect(result.statusCode).toBe(201);
      const system = svc.ready(result.json().id)!;
      expect(system).toMatchObject({ meta: { name: "Остров", edition: "Вторая", license: "", attribution: "" },
        checks: [check], tracks: [{ id: "hp" }] });
      expect(system.core).not.toBe("");
      expect(system.turnOrder.description).not.toBe("");
      for (const sheet of Object.values(system.sheets)) expect(sheet[0].fields.some((f) => f.id === "hp")).toBe(true);
    }
  });

  it("сохраняет полное описание и объясняет, где исправить ошибку", async () => {
    const { id } = svc.create({ name: "Путь", edition: "" });
    const definition = { ...svc.ready("island")!, lexicon: [{ term: "Полёт", words: ["взлетел"] }] };
    const put = (payload: object) => app.inject({ method: "PUT", url: "/api/systems/" + id, payload });
    expect((await put(definition)).json().definition).toEqual(definition);
    const invalid = await put({ ...definition, checks: [{ ...definition.checks[0], dice: "1" }] });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toMatch(/Проверки → 1 → Кубы.*2d6/);
    expect(svc.ready(id)).toEqual(definition);
    expect((await app.inject({ method: "PUT", url: "/api/systems/island", payload: definition })).statusCode).toBe(403);
  });

  it("отделяет копию с готовыми книгами, индексом и авторством от оригинала и его кампаний", async () => {
    svc.syncBuiltin(fileURLToPath(new URL("../../systems", import.meta.url)));
    const original = svc.ready("dnd5e")!;
    const book = svc.addDraft("dnd5e", info, [secret]);
    await svc.saveBook("dnd5e", book.id, info.title, []);
    svc.addDraft("dnd5e", info, [secret]);
    const campaigns = new CampaignService(database.db);
    const campaign = campaigns.create({ name: "Восток", systemId: "dnd5e" });
    const res = await app.inject({ method: "POST", url: "/api/systems/dnd5e/copy" });
    expect(res.statusCode).toBe(201);
    const copy = res.json();
    expect(copy.builtin).toBe(false);
    expect(copy.definition).toEqual({ ...original, meta: { ...original.meta, name: original.meta.name + " — копия" } });
    expect(copy.books).toHaveLength(1);
    expect(copy.books[0].id).not.toBe(book.id);
    expect(svc.search(copy.id, "птица")).toMatchObject([{ ...secret, bookId: copy.books[0].id }]);
    svc.deleteBook(copy.id, copy.books[0].id);
    expect(svc.search("dnd5e", "птица")).toHaveLength(1);
    expect(campaigns.get(campaign.id)?.systemId).toBe("dnd5e");
    expect(svc.search(svc.copy("island").id, "захват")).toHaveLength(2);
  });

  it("переносит описание без книг, повторно использует местную систему и читает старый и повреждённый экспорт", async () => {
    const { id, definition } = svc.create({ name: "Путь", edition: "2" });
    const book = svc.addDraft(id, info, [secret]);
    await svc.saveBook(id, book.id, info.title, []);
    const campaign = new CampaignService(database.db).create({ name: "Восток", systemId: id });
    const data = new TransferService(database.db).export(campaign.id)!;
    expect(data.systemDefinition).toEqual(definition);
    expect(JSON.stringify(data)).not.toMatch(/Тайный том|секрет|Скрытый путь|Синяя птица/);
    expect(JSON.stringify(data)).not.toContain(book.id);
    const other = createDb(":memory:");
    try {
      const transfer = new TransferService(other.db);
      const systems = new GameSystemService(other.db);
      for (const systemDefinition of [undefined, { ...definition, tracks: [false] }]) {
        expect(transfer.import({ ...data, systemDefinition })).toMatchObject({ systemId: null, system: "Путь" });
      }
      expect(transfer.import(data).systemId).toBe(id);
      expect(systems.get(id)).toMatchObject({ definition, books: [], toc: [] });
      systems.update(id, { ...definition, core: "Местная версия" });
      expect(transfer.import(data).systemId).toBe(id);
      expect(transfer.import({ ...data, systemDefinition: undefined }).systemId).toBe(id);
      expect(systems.ready(id)?.core).toBe("Местная версия");
      expect(systems.list()).toHaveLength(1);
    } finally { other.sqlite.close(); }
  });
});

describe("Выбор и перенос", () => {
  it("сохраняет подпись, разрешает снять выбор и отвергает черновики и неизвестные системы", async () => {
    database.sqlite.exec("INSERT INTO game_systems SELECT 'draft',NULL,'draft',definition,NULL,created_at,updated_at FROM game_systems");
    const url = "/api/campaigns";
    const create = (systemId: unknown) => app.inject({ url, method: "POST", payload: { name: "Мир", systemId } });
    for (const id of ["draft", "missing", 42]) expect((await create(id)).statusCode).toBe(400);
    const campaign = (await create("island")).json();
    expect(campaign).toMatchObject({ systemId: "island", system: "Остров" });
    const patch = (systemId: string | null, system?: string) => app.inject({ url: url + "/" + campaign.id, method: "PATCH", payload: { systemId, system } });
    expect((await patch("draft")).statusCode).toBe(400);
    expect((await patch(null)).json()).toMatchObject({ systemId: null, system: "Остров" });
    expect((await patch("island", "Своя")).json()).toMatchObject({ systemId: "island", system: "Своя" });
    expect((await patch("island", " ")).json().system).toBe("Остров");
  });

  it("восстанавливает доступный ключ, без системы импортирует с прежней подписью", () => {
    const transfer = new TransferService(database.db);
    const campaign = new CampaignService(database.db).create({ name: "Мир", systemId: "island" });
    const data = transfer.export(campaign.id)!;
    expect(transfer.import(data).systemId).toBe("island");
    const other = createDb(":memory:");
    try {
      expect(new TransferService(other.db).import(data)).toMatchObject({ system: "Остров", systemId: null });
    } finally { other.sqlite.close(); }
  });
});

describe("Контекст системы", () => {
  it("добавляет предыдущий вопрос только при коротком запросе без совпадений", () => {
    const context = (last: string) => buildSystemContext(svc, "island", [
      { role: "user", content: "захват" }, { role: "assistant", content: "Полёт" }, { role: "user", content: last },
    ]);
    expect(context("А если?")).toContain("Хватай на 1d6");
    expect(context("А если?")).not.toContain("Брось d20");
    expect(context("Полёт")).not.toContain("Хватай на 1d6");
    expect(context("вопрос ".repeat(20))).toContain("не найдены");
    write("island", "# Море\n" + Array.from({ length: 7 }, (_, i) => `## Ветер ${i}\n${"а".repeat(2980)}\n`).join(""));
    svc.syncBuiltin(dir);
    const long = context("ветер");
    // Разделы идут целиком: сколько поместилось, столько и передано.
    expect(long.match(/Море → Ветер/g)).toHaveLength(3);
    expect(long.match(/а{2980}/g)).toHaveLength(3);
    expect(long).not.toContain("…");
  });

  it("передаёт правила трём помощникам, а в приветствие и итоги только выжимку", async () => {
    const post = (url: string, payload: Record<string, unknown> = {}) => app.inject({ method: "POST", url, payload });
    const campaign = (await post("/api/campaigns", { name: "Мир", systemId: "island", description: "Домашняя удача" })).json();
    const documents = new DocumentService(database.db);
    const note = documents.create({ campaignId: campaign.id, title: "Заметка", type: "note" });
    const session = documents.create({ campaignId: campaign.id, title: "Сессия", type: "session" });
    const message = "Захваты";
    await post(`/api/campaigns/${campaign.id}/brainstorm`, { message });
    await post(`/api/documents/${note.id}/assistant`, { message });
    await post(`/api/documents/${session.id}/assistant`, { message, mode: "game" });
    await post(`/api/documents/${session.id}/next-session`);
    const prompts = complete.mock.calls.map(([input]) => input.system!);
    expect(prompts).toHaveLength(5);
    for (const prompt of prompts) expect(prompt).toContain("ВЫЖИМКА");
    for (const prompt of [prompts[0], prompts[4]]) expect(prompt).not.toMatch(/ОБРАЗЕЦ|Уцелел|Хватай/);
    for (const prompt of prompts.slice(1, 4)) {
      expect(prompt).toContain(`[Бой → Захват, стр. 94](#rule-${svc.get("island")!.toc[0].id.slice(0, 12)})`);
      expect(prompt).toContain("Уцелел");
      expect(prompt).toContain("ОБРАЗЕЦ");
      expect(prompt).toContain("Домашние правила из брифа важнее");
      expect(prompt).toContain("Домашняя удача");
    }
    expect(prompts[3]).not.toContain("1d4 урона");
    expect(prompts[3]).toContain("Образец правильного ответа");
  });

  it("без выбора оставляет прежний игровой образец, подпись не меняет промпт", async () => {
    expect(buildSystemContext(svc, null, [])).toBe("");
    expect(buildSystemContext(svc, undefined)).toBe("");
    const campaigns = new CampaignService(database.db);
    const campaign = campaigns.create({ name: "Мир", system: "Остров" });
    const session = new DocumentService(database.db).create({ campaignId: campaign.id, type: "session", title: "Вход" });
    const ask = () => app.inject({ method: "POST", url: `/api/documents/${session.id}/assistant`, payload: { message: "Захват", mode: "game" } });
    await ask();
    campaigns.update(campaign.id, { system: null });
    await ask();
    const prompts = complete.mock.calls.map(([input]) => input.system!);
    expect(prompts[0]).toContain("Восприятие СЛ 13");
    expect(prompts[0]).not.toContain("ВЫЖИМКА");
    expect(prompts[1]).toEqual(prompts[0]);
  });
});
