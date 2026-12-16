import { expect, it, vi } from "vitest";
import { readSituation } from "./situations.js";

vi.mock("./scene-vectors.js", async (load) => ({
  ...await load<typeof import("./scene-vectors.js")>(),
  sceneEmbedding: () => new Float32Array(300),
}));

it("без словаря векторов продолжает узнавать явные события по основам и контексту", () => {
  expect(readSituation("Вошли в тронный зал").details?.focus).toBe("palace");
  expect(readSituation("Открывается портал").details?.focus).toBe("portal");
  expect(readSituation("Дождь кончился").details?.focus).toBe("clear_weather");
  expect(readSituation("Стражники нас окружили").details?.focus).toBe("surround");
  expect(readSituation("Начался бой").cue?.moment).toBe("combat_start");
});

it("без векторов не дополняет синонимы и не реагирует на отдельные общие слова", () => {
  for (const text of ["Снаружи хлынул ливень", "В тронный зал?", "Если откроется портал", "Я стою у стены", "В руках короля книга"]) {
    expect(readSituation(text), text).toEqual({});
  }
});
