import { describe, expect, it } from "vitest";
import { blockSize, Segmenter, type Phrase } from "./segmenter.js";

function signal() {
  const recorder = new Segmenter();
  const phrases: Phrase[] = [];
  let at = 0;
  let seed = 1;
  function play(ms: number, volume = 0, background = 0, noise = 0) {
    for (let end = at + ms; at < end; at += 20) {
      const samples = Float32Array.from({ length: blockSize }, (_, i) => {
        seed = (seed * 16807) % 2147483647;
        const t = (at + i / 16) / 1000;
        return volume * Math.sin(t * 2 * Math.PI * 200) * (1 + 0.25 * Math.sin(t * 27))
          + background * (Math.cos(t * 2764) + Math.cos(t * 2073)) + noise * (seed / 2147483647 - 0.5);
      });
      const phrase = recorder.push(samples, at);
      if (phrase) phrases.push(phrase);
    }
  }
  return { play, phrases, recorder };
}

describe("Нарезка речи", () => {
  it("оставляет тишину, стук и короткий кашель в браузере", () => {
    const { play, phrases } = signal();
    play(3000); play(40, 0.9); play(1100); play(200, 0.15); play(1000);
    expect(phrases).toEqual([]);
  });

  it("подстраивается под ровный шум и его плавное усиление", () => {
    const { play, phrases, recorder } = signal();
    for (let i = 1; i <= 8; i++) play(1000, 0, 0, 0.03 + 0.005 * i);
    play(1000);
    expect(recorder.speaking).toBe(false);
    expect(phrases).toEqual([]);
  });

  it("перестраивает порог при внезапном появлении ровного шума после тишины", () => {
    const { play, phrases } = signal();
    play(1000); play(2200, 0, 0, 0.03);
    play(600, 0.05, 0, 0.03); play(1000, 0, 0, 0.03);
    expect(phrases).toHaveLength(1);
    expect(phrases[0]).toMatchObject({ startedAt: 2900, endedAt: 3800 });
  });

  it("оставляет запас перед тихой речью и делит длинную фразу при первой паузе между словами", () => {
    const { play, phrases } = signal();
    play(1000); play(600, 0.006); play(440); play(400, 0.006); play(120);
    expect(phrases).toHaveLength(0);
    play(20);
    expect(phrases[0]).toMatchObject({ startedAt: 700, endedAt: 2440 });
    play(560); play(600, 0.1); play(1000);
    expect(phrases.map((p) => [p.startedAt, p.endedAt, p.samples.length / 16])).toEqual([[700, 2440, 1740], [2840, 3740, 900]]);
  });

  it("отделяет речь на фоне музыки", () => {
    const { play, phrases } = signal();
    play(2500, 0, 0.02); play(1200, 0.12, 0.02); play(2500, 0, 0.02);
    expect(phrases).toHaveLength(1);
    expect(phrases[0]).toMatchObject({ startedAt: 2200, endedAt: 3700 });
  });

  it("предпочитает спокойный промежуток между словами одиночному провалу уровня внутри слова", () => {
    const { play, phrases } = signal();
    play(1000); play(1300, 0.1);
    play(140, 0.009);
    play(320, 0.1); play(20); play(1250, 0.1);
    expect(phrases[0].endedAt).toBeGreaterThanOrEqual(2340);
    expect(phrases[0].endedAt).toBeLessThanOrEqual(2400);
  });

  it("отдаёт речь на распознавание в первые три секунды и не теряет продолжение", () => {
    const { play, phrases } = signal();
    play(1000); play(3000, 0.12);
    expect(phrases).toHaveLength(1);
    play(20_000, 0.12); play(100); play(5000, 0.1); play(800);
    expect(phrases[0].startedAt).toBe(700);
    for (let i = 1; i < phrases.length; i++) expect(phrases[i].startedAt).toBe(phrases[i - 1].endedAt);
    expect(phrases.at(-1)?.endedAt).toBe(29_100);
    expect(phrases.every((p) => p.samples.length <= 3 * 16000)).toBe(true);
  });

  it("пропускает повторные и запоздалые блоки", () => {
    const { play, phrases, recorder } = signal();
    play(1000); play(500, 0.02);
    for (const at of [1480, 400, NaN]) recorder.push(new Float32Array(blockSize), at);
    play(800);
    expect(phrases[0].samples.length).toBe(800 * 16);
  });
});
