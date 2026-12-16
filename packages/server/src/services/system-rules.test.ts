import { describe, expect, it } from "vitest";
import { parseRules } from "./system-rules.js";

describe("Формат правил", () => {
  it("восстанавливает путь и наследует страницу через смену глав", () => {
    const rules = parseRules("\uFEFF# Бой\r\n<!-- стр. 94 -->\r\n## Атаки\n### Условия\n#### Туман\nСкрывает.\n## Защита\nЩит.\n# Отдых\nСон.\n## Сон\n<!-- стр. 98 -->\nНочь.");
    expect(rules).toEqual([
      { path: ["Бой", "Атаки", "Условия", "Туман"], page: 94, text: "Скрывает." },
      { path: ["Бой", "Защита"], page: 94, text: "Щит." },
      { path: ["Отдых"], page: 94, text: "Сон." },
      { path: ["Отдых", "Сон"], page: 98, text: "Ночь." },
    ]);
  });

  it("делит длинный текст по абзацам и не рвёт таблицы и списки", () => {
    const table = "| Имя | Вес |\n|---|---|\n" + "| Груз | 2 |\n".repeat(160).trim();
    const list = Array.from({ length: 220 }, (_, i) => (i + 1) + ". Элемент списка").join("\n\n");
    const blocks = ["я".repeat(1700), table, list, "ю".repeat(1800)];
    expect(parseRules("# Глава\n" + blocks.join("\n\n")).map((s) => s.text)).toEqual(blocks);
    const chunks = parseRules("# Глава\n" + ("а".repeat(599) + "\n\n").repeat(11));
    expect(chunks.every((s) => s.text.length >= 1000 && s.text.length <= 3000 && s.path[0] === "Глава")).toBe(true);
  });

  it.each(["", "текст", "## Нет главы\nтекст", "# Глава\n<!-- стр. ? -->\nтекст", "# Глава\n##\nтекст"])("отклоняет испорченный файл %s", (text) => {
    expect(() => parseRules(text)).toThrow();
  });
});
