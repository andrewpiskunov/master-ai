import { expect, it } from "vitest";
import { gameLogText, mergeGameLog } from "./game.js";

const at = (n: number) => new Date(n).toISOString();
const message = (title: string, time: number) => ({ id: title, createdAt: at(time), meta: { log: { title, important: false } } });
const event = (title: string, time: number) => ({ id: title, at: at(time), title, important: true, sessionId: "s" });

it("соединяет журналы по времени, сохраняя источник, порядок при равенстве и исходные массивы", () => {
  const messages = [message("А", 1), {}, message("Б", 3)];
  const events = [event("В", 3), event("Г", 2)];
  expect(mergeGameLog(messages, events).map((e) => [e.id, e.source])).toEqual([
    ["А", "chat"], ["Г", "live"], ["Б", "chat"], ["В", "live"],
  ]);
  expect(gameLogText(messages, events)).toContain("<game-log>\n- А\n- [важно] Г\n- Б\n- [важно] В\n</game-log>");
  expect(events[0].id).toBe("В");
});

it("без речи формат и исходный порядок лога остаются прежними", () => {
  expect(gameLogText([message("Б", 2), message("А", 1)], [])).toBe("- Б\n- А");
  expect(gameLogText([])).toBe("");
});
