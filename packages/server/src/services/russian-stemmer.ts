import { stemRussian } from "@master-ai/shared";
export { stemRussian };

const stop = new Set((
  "а без бы в во вот вы где да для до его если есть ещё же за и из или их к как какая какие какой когда кто ли " +
  "мне может можно мой на над надо не нет но нужно о об он она они от по под при с со так то у что чтобы это я " +
  "будет быть делать чем чего почему сколько какое каков эту эти этого этом нам мы ты после перед"
).replaceAll("ё", "е").split(" "));

// Snowball не учитывает беглые гласные и чередование т/ч в этих игровых терминах.
const searchForms = new Map([
  ["бросок", "броск"], ["спасбросок", "спасброск"], ["рывок", "рывк"],
  ["схвачен", "схват"], ["захвачен", "захват"],
]);

export function ruleTokens(text: string) {
  const result: { stem: string; index: number }[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0].toLowerCase().replaceAll("ё", "е");
    if (stop.has(word)) continue;
    const stem = stemRussian(word.replace(/^(\d*)[кд](\d+)$/, "$1d$2"));
    result.push({ stem: searchForms.get(stem) ?? stem, index: match.index });
  }
  return result;
}
