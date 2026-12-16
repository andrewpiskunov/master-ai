import { expect, it, vi } from "vitest";
import { averageLoudness, estimateEnergy, measureLoudness, trackGain } from "./energy.js";

it("считает среднюю громкость по всем каналам, различает тишину и отсутствие данных", () => {
  expect(averageLoudness([])).toBeNull();
  expect(averageLoudness([new Float32Array([NaN])])).toBeNull();
  expect(averageLoudness([new Float32Array([0, 0])])).toBe(-100);
  expect([0, 0.02, 0.06, 0.2, 0.6].map((x) => estimateEnergy(averageLoudness([new Float32Array([x, -x])])!))).toEqual([1, 2, 3, 4, 5]);
  expect(averageLoudness([new Float32Array([0]), new Float32Array([-1])])).toBeCloseTo(-3, 1);
});

it("приглушает громкие записи, усиливает тихие, а запись без замера считает громкой", () => {
  const level = (loudness: number | null) => 20 * Math.log10(trackGain({ loudness })) + (loudness ?? -14);
  for (const loudness of [-41, -24, -11, null]) expect(level(loudness)).toBeCloseTo(-24);
});

it("не читает файлы больше 60 МБ и пропускает ошибку декодера", async () => {
  const arrayBuffer = vi.fn().mockResolvedValue(new ArrayBuffer(0));
  vi.stubGlobal("OfflineAudioContext", class {
    decodeAudioData() { throw Error("codec"); }
  });
  try {
    const size = 60 * 1024 * 1024;
    expect(await measureLoudness({ size: size + 1, arrayBuffer })).toBeNull();
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(await measureLoudness({ size, arrayBuffer })).toBeNull();
    expect(arrayBuffer).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
