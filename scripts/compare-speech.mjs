import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SpeechClient, SpeechError } from "../packages/server/src/services/speech.ts";
import { bytesPerSecond, makeWav, readPcm, wavError } from "../packages/server/src/services/speech-wav.ts";

// Окна по 20 мс. Порог зависит от фонового шума, но не может превысить
// четверти уровня громких окон. Оставляем запас, чтобы не срезать согласные.
export function splitOnPauses(pcm) {
  const frame = bytesPerSecond / 50;
  const levels = [];
  for (let i = 0; i < pcm.length; i += frame) {
    const end = Math.min(i + frame, pcm.length);
    let sum = 0;
    for (let pos = i; pos < end; pos += 2) sum += pcm.readInt16LE(pos) ** 2;
    levels.push(Math.sqrt(sum * 2 / (end - i)));
  }
  const sorted = levels.slice().sort((a, b) => a - b);
  const level = (fraction) => sorted[Math.floor(sorted.length * fraction)];
  const threshold = Math.max(100, Math.min(3 * level(0.1), level(0.95) / 4));
  const parts = [];
  let start = -1, last = -1, previousEnd = 0;
  function cut(end) {
    parts.push({ startMs: start * 20, pcm: pcm.subarray(start * frame, end * frame) });
    previousEnd = end;
    start = -1;
  }
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] >= threshold) {
      if (start < 0) start = Math.max(previousEnd, i - 8);
      last = i;
    }
    if (start < 0) continue;
    if (i - last >= 25) cut(last + 9);
    else if (i - start + 1 >= 1500) cut(i + 1);
  }
  if (start >= 0) cut(Math.min(last + 9, levels.length));
  return parts;
}

function words(text) {
  return text.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) ?? [];
}

// Расстояние Левенштейна по словам. Для длинной записи держим одну строку матрицы.
export function wordErrorRate(reference, transcript) {
  const expected = words(reference), actual = words(transcript);
  if (!expected.length) throw new Error("В эталоне нет слов.");
  const row = Array.from({ length: actual.length + 1 }, (_, i) => i);
  for (let i = 1; i <= expected.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= actual.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + Number(expected[i - 1] !== actual[j - 1]));
      diagonal = above;
    }
  }
  return row[actual.length] / expected.length;
}

function variant(item, i) {
  const invalid = new Error("Проверьте вариант №" + (i + 1) + " в JSON. Ключ задаётся через keyEnv.");
  if (!item || typeof item !== "object" || Object.keys(item).some((k) =>
    !["name", "baseUrl", "path", "model", "keyEnv"].includes(k))) throw invalid;
  const { name, baseUrl, path, model, keyEnv } = item;
  if (![name, baseUrl, path, model].every((v) => typeof v === "string" && v.trim())) throw invalid;
  const url = URL.parse(baseUrl);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      /[\s\\?#]/.test(baseUrl + path) || !path.startsWith("/") || path.startsWith("//")) throw invalid;
  if (keyEnv !== undefined && (typeof keyEnv !== "string" || !/^[A-Za-z_]\w*$/.test(keyEnv))) throw invalid;
  const apiKey = keyEnv ? process.env[keyEnv] : undefined;
  if (keyEnv && !apiKey) throw new Error("Задайте переменную окружения " + keyEnv + ".");
  return { name, settings: { baseUrl, path, model, language: "ru" }, apiKey };
}

function cell(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("|", "&#124;").replace(/\s+/g, " ").trim();
}

function line(cells) {
  return "| " + cells.map(cell).join(" | ") + " |";
}

export async function compare(wav, variants, reference) {
  const pcm = readPcm(wav);
  if (!pcm) throw new Error(wavError);
  if (!Array.isArray(variants) || !variants.length) throw new Error("Укажите хотя бы один вариант в JSON.");
  const configs = variants.map(variant);
  if (reference !== undefined && !words(reference).length) throw new Error("В эталоне нет слов.");
  const parts = splitOnPauses(pcm);
  if (!parts.length) throw new Error("В записи не обнаружена речь. Проверьте громкость.");
  const seconds = parts.reduce((sum, part) => sum + part.pcm.length, 0) / bytesPerSecond;
  const report = [
    "# Сравнение распознавания речи", "",
    "Длина записи " + (pcm.length / bytesPerSecond).toFixed(2) + " с. Отправлено каждому серверу " +
      seconds.toFixed(2) + " с в " + parts.length + " фрагм.", "",
    line(["Вариант", "Медиана, мс", "P90, мс", "Время / звук", ...(reference === undefined ? [] : ["WER"])]),
    line(["---", "---:", "---:", "---:", ...(reference === undefined ? [] : ["---:"])]),
  ];
  const client = new SpeechClient();
  const results = [];
  const percent = (n) => (n * 100).toFixed(1) + "%";
  for (const config of configs) {
    const texts = [], times = [];
    for (const part of parts) {
      const audio = makeWav(part.pcm);
      const start = performance.now();
      try {
        texts.push(await client.transcribe(config, audio, "", new AbortController().signal));
      } catch (error) {
        const message = error instanceof SpeechError ? error.message : "Ошибка запроса.";
        throw new Error(config.name + ", фрагмент " + (texts.length + 1) + ". " + message);
      }
      times.push(performance.now() - start);
    }
    results.push(texts);
    times.sort((a, b) => a - b);
    const median = (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2;
    const p90 = times[Math.ceil(times.length * 0.9) - 1];
    const share = times.reduce((a, b) => a + b) / (seconds * 1000);
    report.push(line([config.name, median.toFixed(1), p90.toFixed(1), percent(share),
      ...(reference === undefined ? [] : [percent(wordErrorRate(reference, texts.join(" ")))]),
    ]));
  }
  report.push("", "## Расшифровка", "", line(["Время, с", ...configs.map((c) => c.name)]),
    line(["---", ...configs.map(() => "---")]));
  parts.forEach(({ startMs, pcm }, i) => {
    const start = startMs / 1000;
    report.push(line([start.toFixed(2) + "–" + (start + pcm.length / bytesPerSecond).toFixed(2), ...results.map((texts) => texts[i])]));
  });
  return report.join("\n");
}

async function main() {
  const [recording, list, reference] = process.argv.slice(2);
  if (!recording || !list || process.argv.length > 5) {
    throw new Error("Запуск: node scripts/compare-speech.mjs запись.wav варианты.json [эталон.txt]");
  }
  const readText = async (path) => (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  const input = await readText(list);
  let variants;
  try { variants = JSON.parse(input); } catch { throw new Error("Проверьте синтаксис JSON со списком вариантов."); }
  console.log(await compare(await readFile(recording), variants, reference ? await readText(reference) : undefined));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
