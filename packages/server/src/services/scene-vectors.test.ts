import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { sceneEmbedding, similarity, situationWords } from "./scene-vectors.js";

describe("Смысловая близость реплик", () => {
  const score = (a: string, b: string) => similarity(sceneEmbedding(situationWords(a)), sceneEmbedding(situationWords(b)));

  it.each([
    ["Ливень", "Дождь", "Подземелье"],
    ["Монарх", "Король", "Шторм"],
    ["Бой", "Сражение", "Праздник"],
    ["Базар", "Рынок", "Гробница"],
    ["Погребение", "Похороны", "Поцелуй"],
    ["Внезапная буря", "Разразилась гроза", "Торжественный приём"],
  ])("узнаёт смысл без одинаковых основ — %s и %s", (text, similar, other) => {
    expect(situationWords(text).some((term) => situationWords(similar).includes(term))).toBe(false);
    expect(score(text, similar)).toBeGreaterThan(score(text, other) + 0.14);
    expect(score(text, text)).toBeCloseTo(1);
  });

  it("нормализует форму слова и не создаёт сходства из служебных слов и вымышленных имён", () => {
    expect(score("КОРОНАЦИЯ", "коронации")).toBeCloseTo(1);
    expect(score("мы к вам", "мы к вам")).toBe(0);
    expect(score("Фыжьшищк", "Фыжьшищк")).toBe(0);
    expect(situationWords(("Ворота дворца. ").repeat(200))).toHaveLength(2);
  });

  it("ограничивает размер входа и локального словаря", () => {
    expect(situationWords("а".repeat(5000))).toEqual([]);
    expect(readFileSync(new URL("../../scene-vectors/ru.bin", import.meta.url)).length).toBeLessThan(12 * 1024 * 1024);
  });
});
