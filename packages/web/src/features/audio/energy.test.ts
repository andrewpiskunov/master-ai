import { expect, it, vi } from "vitest";
import { estimateEnergy, measureEnergy } from "./energy.js";

it("оценивает RMS по всем каналам, различает тишину и отсутствие данных", () => {
  expect(estimateEnergy([])).toBeNull();
  expect(estimateEnergy([new Float32Array([NaN])])).toBeNull();
  expect([0, 0.02, 0.06, 0.2, 0.6].map((x) => estimateEnergy([new Float32Array([x, -x])]))).toEqual([1, 2, 3, 4, 5]);
  expect(estimateEnergy([new Float32Array([0]), new Float32Array([-1])])).toBe(5);
});

it("не читает файлы больше 60 МБ и пропускает ошибку декодера", async () => {
  const arrayBuffer = vi.fn().mockResolvedValue(new ArrayBuffer(0));
  vi.stubGlobal("OfflineAudioContext", class {
    decodeAudioData() { throw Error("codec"); }
  });
  try {
    const size = 60 * 1024 * 1024;
    expect(await measureEnergy({ size: size + 1, arrayBuffer })).toBeNull();
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(await measureEnergy({ size, arrayBuffer })).toBeNull();
    expect(arrayBuffer).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
