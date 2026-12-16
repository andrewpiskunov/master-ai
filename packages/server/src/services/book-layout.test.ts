import { describe, expect, it } from "vitest";
import { parseLayout } from "./book-layout.js";
import type { BookItem, BookPage } from "./book-lines.js";
import { parseBookText, suggestedExclude } from "./system-rules.js";
import { ruleTokens } from "./russian-stemmer.js";

const item = (str: string, x: number, y: number, size = 9, width = str.length * 5, font = "обычный"): BookItem =>
  ({ str, x, y, size, width, font });
const page = (page: number, ...items: BookItem[]): BookPage => ({ page, width: 600, height: 800, items });

describe("Вёрстка PDF", () => {
  it("поднимает буквицу к началу абзаца и собирает заголовок из двух строк", () => {
    const rules = parseLayout([page(1,
      item("КАРТА", 40, 710, 16), item("СЕВЕРА IV", 40, 692, 16),
      item("Г", 40, 650, 32, 24), item("ород стоит на берегу.", 66, 670),
      item("Ветер приносит запах", 66, 660), item("леса и трав.", 66, 650),
      item("КД у ворот равен 12.", 40, 640), item("Море близко.", 40, 630),
      item("Зимой вода замерзает.", 57, 620),
    )], [], "Север");
    expect(rules[0].path).toEqual(["Карта севера IV"]);
    expect(rules[0].text).toContain("Город стоит на берегу.");
    expect(rules[0].text).toContain("КД у ворот равен 12. Море близко.\n\nЗимой");
  });

  it("не принимает случайные номера на полях за сдвиг страниц", () => {
    const rules = parseLayout([1, 2, 3].map((n) => page(n, item("Остров " + n, 45, 600, 17),
      item("Остров окружён мелями и рифами.", 45, 575), item(String(n * 7), 45, 16))), [], "Острова");
    expect(rules.map((r) => r.page)).toEqual([1, 2, 3]);
  });

  it("читает по колонкам между широкими полосами, собирает обе капители и вводку", () => {
    const rules = parseLayout([page(1,
      item("Правый верх", 320, 700), item("вторая строка.", 320, 690),
      item("Левый верх", 40, 700), item("первая строка.", 40, 690),
      item("Дальше лежит широкая полоса.", 40, 650, 9, 500),
      item("С", 320, 630, 11, 8), item("ОВЕТ", 328, 630),
      item("Закройте окно.", 320, 610),
      item("Б", 40, 760, 13, 9), item("РОСКИ АТАКИ", 49, 760, 10.6),
      item("Порог.", 40, 630, 9, 31, "жирный"), item("Бросьте 1к6.", 74, 630),
    )], [], "Сад");
    expect(rules.map((r) => r.path)).toEqual([["Броски атаки"], ["Броски атаки", "Совет"]]);
    expect(rules[0].text).toMatch(/Левый верх первая строка\.\s+Правый верх вторая строка\.\s+Дальше/);
    expect(rules[0].text).toContain("**Порог.** Бросьте 1к6.");
  });

  it("наследует раздел через страницу, убирает колонтитулы и находит постоянный сдвиг", () => {
    const pages = [1, 2, 3].map((n) => page(n, item("Альманах", 55, 775), item(String(n + 11), 290, 20),
      n === 1 ? item("Река", 45, 690, 18) : item("луна светит.", 45, 690),
      item("За окном мерцает какой-", 45, 675), item("то зверь. Куо-", 45, 665), item("тоа. Доро", 45, 655),
      item("-", 90, 655, 9, 3, "иной"), item("га уводит в лес.", 45, 645)));
    const rules = parseLayout(pages, [{ title: "Река\r", page: 1, top: 780, level: 1 }], "Записки");
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ page: 12, path: ["Река"] });
    expect(rules[0].text).toContain("какой-то зверь. Куо-тоа. Дорога");
    expect(rules[0].text).not.toMatch(/Альманах|1[234]/);
    expect(rules[0].text.match(/луна/g)).toHaveLength(2);
  });

  it("указывает печатную страницу начала каждого фрагмента, включая разрывы внутри абзаца", () => {
    const words = ["север", "восток", "запад", "южный"];
    const pages = words.map((word, i) => page(i + 1, item(String(i + 21), 290, 20),
      ...Array.from({ length: 42 }, (_, j) => item((word + " ").repeat(16).trim(), 40, 690 - 10 * j))));
    const rules = parseLayout(pages, [], "Карта");
    expect(rules.length).toBeGreaterThan(words.length);
    for (const part of rules) expect(part.page).toBe(21 + words.indexOf(part.text.split(" ")[0]));
    expect(rules.at(-1)?.page).toBe(24);
  });

  it("оставляет действия и читаемую таблицу в разделе существа, не склеивает соседей", () => {
    const rules = parseLayout([page(1, item("Звери", 40, 700, 20), item("Серпик", 40, 650, 15),
      item("Класс доспеха 17", 40, 635), item("Сила", 40, 610), item("Вес", 130, 610),
      item("4", 40, 598), item("8 | 9", 130, 598), item("Действия", 40, 565, 12),
      item("Касание. [Два] *цветка* IV.", 40, 545), item("Янтарник", 40, 510, 15),
      item("Класс доспеха 10", 40, 495))],
    [{ title: "Звери", page: 1, top: 790, level: 1 }], "Зоология");
    expect(rules.map((r) => r.path)).toEqual([["Звери", "Серпик"], ["Звери", "Янтарник"]]);
    expect(rules[0].text).toContain("| Сила | Вес |\n| --- | --- |\n| 4 | 8 \\| 9 |");
    expect(rules[0].text).toContain("Действия");
    expect(rules[0].text).toContain("\\[Два\\] \\*цветка\\* IV.");
  });

  it("сверяет закладки с местом заголовка и восстанавливает порядок без повторов", () => {
    const rules = parseLayout([page(1, item("Птицы", 40, 690, 21), item("Сокол", 40, 660, 15),
      item("Видит добычу издалека.", 40, 640), item("Аист", 40, 600, 15), item("Вьёт гнездо высоко над землёй.", 40, 580))],
    ["Птицы", "Аист", "Сокол"].map((title, i) => ({ title, level: i ? 2 : 1, page: 1, top: 790 })), "Атлас");
    expect(rules.map((r) => r.path)).toEqual([["Птицы", "Сокол"], ["Птицы", "Аист"]]);
  });

  it("узнаёт приложение с латинской буквой, выравнивает регистр и не берёт буквы указателя за заголовки", () => {
    const rules = parseLayout([page(1, item("ПРИЛОЖЕНИЕ A: КАРТЫ", 40, 700, 20), item("ДлЯ ПутНика", 40, 660, 15),
      item("Тропа ведёт к морю.", 40, 640), item("Ж Л", 40, 600, 15), item("Журавль, лиса.", 40, 580))],
    [{ title: "Приложение А. Карты", page: 1, top: 790, level: 1 }], "Атлас");
    expect(rules.map((r) => r.path)).toEqual([["Приложение А. Карты", "Для путника"]]);
    expect(rules[0].text).toContain("Журавль, лиса.");
  });

  it("ставит рядом существ с заголовками одного размера, даже если закладка есть не у всех", () => {
    const rules = parseLayout([page(1, item("Аист", 40, 700, 20), item("Вьёт гнездо высоко.", 40, 680),
      item("Выдра", 40, 600, 20), item("Плавает в реке.", 40, 580))],
    [{ title: "Аист", page: 1, top: 790, level: 1 }], "Звери");
    expect(rules.map((r) => r.path)).toEqual([["Аист"], ["Выдра"]]);
  });
});

it("читает текст без главы, глубокие заголовки и неизвестные метки страниц", () => {
  const rules = parseBookText("Вступление\n##### Переправа\n###### Мост\n<!-- стр. ? -->\nДоски.", "Край");
  expect(rules).toEqual([
    { path: ["Край"], page: null, text: "Вступление" },
    { path: ["Переправа", "Мост"], page: null, text: "<!-- стр. ? -->\nДоски." },
  ]);
  expect(parseBookText("мост ".repeat(1200), "Край").every((s) => s.text.length <= 3000)).toBe(true);
  for (const title of ["Содержание", "Предметный указатель", "Словарь имён", "Словарь терминов", "Выходные данные"]) {
    expect(suggestedExclude([title, "Порт"])).toBe(true);
  }
  expect(suggestedExclude(["Имена героев"])).toBe(false);
  expect(ruleTokens("К20 1к6 Д20").map((t) => t.stem)).toEqual(["d20", "1d6", "d20"]);
});
