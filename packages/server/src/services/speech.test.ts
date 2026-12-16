import { afterEach, describe, expect, it, vi } from "vitest";
import { SpeechClient } from "./speech.js";
import { formatSpeechQuotes, isSpeechNoise, samePlayerSpeech, sameSpeech } from "./speech-filter.js";
import { speechPrompt } from "./speech-store.js";
import { makeWav, readPcm } from "./speech-wav.js";

const config = {
  settings: { baseUrl: "http://localhost:9000/base/", path: "/speech", model: "turbo", language: "ru" },
  apiKey: "test-key",
};
const wav = makeWav(Buffer.alloc(320));
afterEach(() => { vi.unstubAllGlobals(); });

describe("Распознавание", () => {
  it.each([
    ['{"text":" Да "}', "Да"],
    ['{"text":"Бью","segments":[],"language":"ru"}', "Бью"],
    ['{"segments":[{"text":" За "},{"text":" мной!"}]}', "За мной!"],
    [" Спасибо\n", "Спасибо"],
  ])("разбирает ответ %s", async (body, expected) => {
    const fetch = vi.fn(async () => new Response(body));
    vi.stubGlobal("fetch", fetch);
    const client = new SpeechClient();
    expect(await client.transcribe(config, wav, "Ильва", new AbortController().signal)).toBe(expected);
    expect(fetch).toHaveBeenCalledWith(new URL("http://localhost:9000/base/speech"), expect.objectContaining({
      redirect: "manual", headers: { Authorization: "Bearer test-key" },
    }));
  });

  it.each([
    [401, "ключ"], [403, "ключ"], [400, "модель"], [404, "модель"], [504, "время"], [302, "адрес"],
    [200, "ответ"],
  ])("не повторяет HTTP %s и не раскрывает ответ сервера", async (status, message) => {
    const fetch = vi.fn(async () => new Response("model test-key", { status }));
    vi.stubGlobal("fetch", fetch);
    const promise = new SpeechClient().transcribe(config, wav, "", new AbortController().signal);
    await expect(promise).rejects.toThrow(message);
    await expect(promise).rejects.not.toThrow("test-key");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("делает ровно один повтор только при обрыве связи", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("test-key")).mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(Response.json({ text: "Да" }));
    vi.stubGlobal("fetch", fetch);
    const send = () => new SpeechClient().transcribe(config, wav, "", new AbortController().signal);
    expect(await send()).toBe("Да");
    await expect(send()).rejects.toThrow("Проверьте адрес");
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("ограничивает очередь, освобождает места при отмене и таймауте", async () => {
    let count = 0, peak = 0;
    const fetch = vi.fn((_url, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
      peak = Math.max(peak, ++count);
      signal!.addEventListener("abort", () => { count--; reject(signal!.reason); });
    }));
    vi.stubGlobal("fetch", fetch);
    const client = new SpeechClient();
    const callers = Array.from({ length: 9 }, () => new AbortController());
    const cloud = { settings: { ...config.settings, baseUrl: "https://speech.example" } };
    const results = callers.map((c, i) => client.transcribe(cloud, wav, "", c.signal, i === 0 ? 50 : 5000)
      .catch((e: Error) => e.message));
    expect(await results[8]).toContain("Очередь");
    expect(fetch).toHaveBeenCalledTimes(2);
    callers[2].abort();
    callers[1].abort();
    expect(await results[2]).toContain("отменено");
    expect(await results[0]).toContain("время");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    for (const c of callers) c.abort();
    await Promise.all(results);
    expect(peak).toBe(2);
    expect(count).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("на локальном сервере разбирает входы по одному и ставит вторую фразу в хвост", async () => {
    const order: string[] = [];
    let active = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url, { body }: RequestInit) => {
      order.push(String((body as FormData).get("prompt")));
      expect(++active).toBe(1);
      await Promise.resolve();
      active--;
      return Response.json({ text: "Да" });
    }));
    const client = new SpeechClient();
    const say = (name: string) => client.transcribe(config, wav, name, new AbortController().signal);
    await Promise.all([say("Мастер").then(() => say("Ещё мастер")), say("Ли"), say("Рита"), say("Звонок")]);
    expect(order).toEqual(["Мастер", "Ли", "Рита", "Звонок", "Ещё мастер"]);
  });
});

describe("Заголовок WAV", () => {
  it("разбирает необязательный блок с выравниванием, проверяет границы", () => {
    const extra = Buffer.from([74, 85, 78, 75, 1, 0, 0, 0, 42, 0]);
    const file = Buffer.concat([wav.subarray(0, 36), extra, wav.subarray(36)]);
    file.writeUInt32LE(file.length - 8, 4);
    expect(readPcm(file)).toEqual(Buffer.alloc(320));
    file.writeUInt32LE(999, 40);
    expect(readPcm(file)).toBeUndefined();
    expect(readPcm(wav.subarray(0, -1))).toBeUndefined();
    expect(readPcm(makeWav(Buffer.alloc(0)))).toBeUndefined();
  });

  it.each([0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40])("отвергает повреждённое поле по смещению %s", (pos) => {
    const file = Buffer.from(wav);
    file[pos]++;
    expect(readPcm(file)).toBeUndefined();
  });
});

describe("Текст", () => {
  it.each([
    ['в таверну"Три цапли"заходит маг.', "в таверну «Три цапли» заходит маг."],
    ['"Стой!"сказал он:"Кто там?"', "«Стой!» сказал он: «Кто там?»"],
    ['В "Трёх цаплях", у входа.', "В «Трёх цаплях», у входа."],
    ["Улица«Ночь»и дом («Свет»).", "Улица «Ночь» и дом («Свет»)."],
    ['The inn"Three Herons"is open.', 'The inn "Three Herons" is open.'],
    ['Экраны 12" и 17", вывеска"Бар".', 'Экраны 12" и 17", вывеска «Бар».'],
    ['Размер 5\'10", план 6"×8".', 'Размер 5\'10", план 6"×8".'],
    ["Д'Артаньян и О’Брайен", "Д'Артаньян и О’Брайен"],
    ['В таверну"Три цапли', 'В таверну"Три цапли'],
    ['Ответ"да"и фраза"без конца', 'Ответ «да» и фраза"без конца'],
    ["В таверну«Три цапли", "В таверну«Три цапли"],
  ])("расставляет пробелы только у парных кавычек в реплике %s", (source, expected) => {
    expect(formatSpeechQuotes(source)).toBe(expected);
    expect(formatSpeechQuotes(expected)).toBe(expected);
  });

  it("у двух игроков пропускает отдельные короткие ответы и различает отрицание и почти дословное эхо", () => {
    expect(samePlayerSpeech("Я иду!", "Я иду.")).toBe(false);
    expect(samePlayerSpeech("Я открываю большие ворота", "Я не открываю большие ворота")).toBe(false);
    expect(samePlayerSpeech("Поднимите решётку", "Поднимите решетку!")).toBe(true);
    expect(samePlayerSpeech("Заглядываю под старый мост", "Заглядываю под старый мостик")).toBe(true);
  });
  it.each(["", " — ... ?! 🎲", "Субтитры сделал DimaTorzok", "Продолжение следует…", "Спасибо за просмотр!",
    "Редактор субтитров А. Сёмкин", "да да да да да да", "за мной, за мной, за мной!", "Ильва. Тёмный лес. Фаро."])("отсеивает %s", (text) => {
    expect(isSpeechNoise(text, "Ильва, Темный лес, Фаро")).toBe(true);
  });
  it.each(["Да", "Бью!", "Спасибо", "Да-да", "Ильва", "Бегите в Тёмный лес!", "12"])("сохраняет %s", (text) => {
    expect(isSpeechNoise(text, "Ильва, Тёмный лес")).toBe(false);
  });
  it("различает ошибки в окончаниях, опечатки и другую реплику", () => {
    expect(isSpeechNoise("Дракмар!", "Дракмар")).toBe(false);
    expect(isSpeechNoise("Ларс из Тёмного леса!", "Ларс из Тёмного леса")).toBe(false);
    expect(sameSpeech("Вы видите старые ворота", "вы видите старых ворот")).toBe(true);
    expect(sameSpeech("У ворот стоит стражник", "У варот стоит стражник.")).toBe(true);
    expect(sameSpeech("Да.", "ДА!")).toBe(true);
    expect(sameSpeech("Бью", "Пью")).toBe(false);
    expect(sameSpeech("Открываю ворота", "Не открываю ворота")).toBe(false);
    expect(sameSpeech("У ворот стоит стражник", "Я отвлекаю стражника от ворот")).toBe(false);
    expect(sameSpeech("У ворот стоит стражник", "У ворот стоит стражник. Бью!")).toBe(false);
    expect(sameSpeech("У ворот стоит стражник", "Бью! У ворот стоит стражник.")).toBe(false);
  });
  it("ограничивает подсказку и не рвёт имена", () => {
    const prompt = speechPrompt(["Ильва", "ИЛЬВА", "А".repeat(900), ...Array.from({ length: 100 }, (_, i) => "Фракция " + i)]);
    expect(prompt.startsWith("Ильва, Фракция 0")).toBe(true);
    expect(prompt.length).toBeLessThan(450);
    expect(prompt).toMatch(/Фракция \d+$/);
    expect(speechPrompt(["A".repeat(801)])).toBe("");
  });
});
