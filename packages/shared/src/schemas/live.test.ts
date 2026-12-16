import { expect, it } from "vitest";
import { UtteranceSchema } from "./live.js";

it("читает прежние реплики и проверяет уровень личного входа", () => {
  const old = {
    sessionId: "s", id: "u", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:01Z",
    source: "table", speaker: null, relevant: null, text: "Да",
  };
  expect(UtteranceSchema.parse(old)).toEqual(old);
  const line = { ...old, characterId: "pc", speaker: "Мира", level: 0.2 };
  expect(UtteranceSchema.parse(line)).toEqual(line);
  for (const level of [-0.1, 1.1, NaN, "1"]) expect(UtteranceSchema.safeParse({ ...line, level }).success).toBe(false);
});
