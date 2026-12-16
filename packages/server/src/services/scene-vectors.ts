import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sceneStem } from "./scene-stem.js";

const dimensions = 300;
const groups = dimensions / 3;
const ignored = new Set((
  "это этот эти эту тот там тут где вот уже перед под над за без около между через сейчас потом вдруг очень " +
  "они них его она ему ней им вам нам меня тебя него нас вас все моя твоя наш ваши ваш свой мой твой кто что как для или тоже так " +
  "был будет стал есть быть после когда чтобы снова сразу каждый ничего никто самый какой который пока вот только же " +
  "герой герои персонаж игрок мастер отряд группа видим видите вижу вокруг рядом находится начинаем начинает начинается " +
  "снаружи впереди вернулись сюда прямо тотчас ещё большой огромный странный новый маленький сильный просто"
).split(" ").map(sceneStem));
// Отдельный результат броска может совпадать с другой основой («семь» и
// «семья»). Убираем числительные до стемминга только при поиске ситуации.
const numbers = new Set("один одна одно два две три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать двадцать".split(" "));

export function situationWords(text: string): string[] {
  const stems = new Set<string>();
  for (const token of text.toLowerCase().match(/[а-яё]+/g) ?? []) {
    if (token.length < 3 || token.length > 40 || numbers.has(token)) continue;
    const stem = sceneStem(token);
    if (!ignored.has(stem) && stem.length >= 2) stems.add(stem);
    if (stems.size === 24) break;
  }
  return [...stems];
}

// Словарь Navec. Вместо массива из 24 млн чисел храним индексы
// трёхмерных блоков и достаём их только для слов текущей реплики.
function load() {
  const data = readFileSync(new URL("../../scene-vectors/ru.bin", import.meta.url));
  if (createHash("sha256").update(data).digest("hex") !== "58b663c378f8cd673fcee193673203510dbf48610be80a0501738a50fb35872d") {
    throw Error("Повреждён словарь русских векторов");
  }
  const length = data.readUInt32LE(0);
  const codes = new Float32Array(data.buffer, data.byteOffset + 8, groups * 256 * 3);
  const offsets = data.subarray(8 + codes.byteLength, data.length - length);
  const keys = new Map<string, number>();
  data.toString("utf8", data.length - length).split("\n").forEach((key, i) => keys.set(key, i * groups));
  return { codes, offsets, keys };
}
let dictionary: ReturnType<typeof load> | null | undefined;

export function sceneEmbedding(stems: string[]): Float32Array {
  const vector = new Float32Array(dimensions);
  if (!stems.length) return vector;
  if (dictionary === undefined) {
    try { dictionary = load(); }
    catch {
      console.warn("Словарь сцен недоступен. Подбор продолжится по словам и контексту.");
      dictionary = null;
    }
  }
  if (!dictionary) return vector;
  const { codes, offsets, keys } = dictionary;
  for (const stem of stems) {
    const row = keys.get(stem);
    if (row === undefined) continue;
    for (let i = 0; i < groups; i++) {
      const start = (i * 256 + offsets[row + i]) * 3;
      vector[i * 3] += codes[start];
      vector[i * 3 + 1] += codes[start + 1];
      vector[i * 3 + 2] += codes[start + 2];
    }
  }
  const norm = Math.sqrt(similarity(vector, vector));
  if (norm) for (let i = 0; i < dimensions; i++) vector[i] /= norm;
  return vector;
}

// Скалярное произведение нормированных векторов равно косинусной близости.
export function similarity(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < dimensions; i++) sum += a[i] * b[i];
  return sum;
}
