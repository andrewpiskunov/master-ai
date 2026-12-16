import { stemRussian } from "./russian-stemmer.js";

export function formatSpeechQuotes(text: string): string {
  const russian = /[а-яё]/i.test(text);
  // После числа прямая кавычка может обозначать дюймы. Не начинаем с неё пару.
  const pairs = /(?<!\d)"(?!\s)[^"\n]+(?<!\s)"|«[^«»\n]+»|“[^“”\n]+”/gu;
  return text.replace(pairs, (pair: string, start: number) => {
    const before = /[\p{L}\p{N}.,:;!?…]/u.test(text[start - 1] ?? "") ? " " : "";
    const after = /[\p{L}\p{N}]/u.test(text[start + pair.length] ?? "") ? " " : "";
    const quote = russian && pair.startsWith('"') ? "«" + pair.slice(1, -1) + "»" : pair;
    return before + quote + after;
  });
}

function words(text: string): string[] {
  return text.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function isSpeechNoise(text: string, prompt: string): boolean {
  const tokens = words(text);
  if (!tokens.length) return true;
  const line = tokens.join(" ");
  if (/^(субтитры (сделал|создал|подготовил|добавил|от )|редактор субтитров|продолжение следует|спасибо за просмотр)/.test(line)) return true;
  const hint = words(prompt).join(" ");
  if (prompt.includes(", ") && (line === hint || (tokens.length >= 4 && (" " + hint + " ").includes(" " + line + " ")))) return true;
  for (let period = 1; period * (period === 1 ? 4 : 3) <= tokens.length; period++) {
    if (tokens.every((word, i) => word === tokens[i % period])) return true;
  }
  return false;
}

function bigrams(text: string) {
  return Array.from({ length: text.length - 1 }, (_, i) => text.slice(i, i + 2));
}

// Доля совпадений от более длинной реплики. Если к эху добавились слова игрока,
// совпадения только с началом общей записи недостаточно.
function overlap(a: string[], b: string[]) {
  const counts = new Map<string, number>();
  for (const part of a) counts.set(part, (counts.get(part) ?? 0) + 1);
  let matches = 0;
  for (const part of b) {
    const left = counts.get(part) ?? 0;
    if (left > 0) {
      counts.set(part, left - 1);
      matches++;
    }
  }
  return matches / Math.max(a.length, b.length);
}

export function sameSpeech(first: string, second: string, simultaneous = true): boolean {
  const a = words(first), b = words(second);
  if (!a.length || !b.length) return false;
  // Короткое «да» или «я иду» вслед за мастером может быть самостоятельным ответом.
  if (!simultaneous && Math.min(a.length, b.length) <= 2) return false;
  const left = a.join(" "), right = b.join(" ");
  if (left === right) return true;
  if (Math.min(left.length, right.length) < 6 || a.includes("не") !== b.includes("не")) return false;
  if (left.startsWith(right + " ") || right.startsWith(left + " ") ||
      left.endsWith(" " + right) || right.endsWith(" " + left)) return false;
  return overlap(a.map(stemRussian), b.map(stemRussian)) >= 0.8 || overlap(bigrams(left), bigrams(right)) >= 0.78;
}

// Два игрока могут одновременно ответить «да». Для личных входов одного
// совпадения по смыслу мало, нужна почти дословная длинная фраза.
export function samePlayerSpeech(first: string, second: string): boolean {
  const a = words(first), b = words(second);
  if (Math.min(a.length, b.length) < 2 || a.includes("не") !== b.includes("не")) return false;
  const left = a.join(" "), right = b.join(" ");
  if (Math.min(left.length, right.length) < 10) return false;
  return left === right || (a.length === b.length && overlap(bigrams(left), bigrams(right)) >= 0.9);
}
