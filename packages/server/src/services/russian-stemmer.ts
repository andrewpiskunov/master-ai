// Snowball Russian. Окончания снимаются в RV (после первой гласной),
// а суффикс -ость — только в R2 (после второй пары гласная + согласная).
const vowel = /[аеиоуыэюя]/;
const region = /[аеиоуыэюя][^аеиоуыэюя]/g;
const perfective = /(?:ив|ивши|ившись|ыв|ывши|ывшись|(?<=[ая])(?:в|вши|вшись))$/;
const adjective = /(?:ее|ие|ые|ое|ими|ыми|ей|ий|ый|ой|ем|им|ым|ом|его|ого|ему|ому|их|ых|ую|юю|ая|яя|ою|ею)$/;
const participle = /(?:ивш|ывш|ующ|(?<=[ая])(?:ем|нн|вш|ющ|щ))$/;
const verb = /(?:ила|ыла|ена|ейте|уйте|ите|или|ыли|ей|уй|ил|ыл|им|ым|ен|ило|ыло|ено|ят|ует|уют|ит|ыт|ены|ить|ыть|ишь|ую|ю|(?<=[ая])(?:ла|на|ете|йте|ли|й|л|ем|н|ло|но|ет|ют|ны|ть|ешь|нно))$/;
const noun = /(?:а|ев|ов|ие|ье|е|иями|ями|ами|еи|ии|и|ией|ей|ой|ий|й|иям|ям|ием|ем|ам|ом|о|у|ах|иях|ях|ы|ь|ию|ью|ю|ия|ья|я)$/;

export function stemRussian(token: string): string {
  const word = token.toLowerCase().replaceAll("ё", "е");
  const start = word.search(vowel) + 1;
  if (!start || !/^[а-я]+$/.test(word)) return word;
  let rv = word.slice(start);
  if (perfective.test(rv)) {
    rv = rv.replace(perfective, "");
  } else {
    rv = rv.replace(/с[яь]$/, "");
    if (adjective.test(rv)) rv = rv.replace(adjective, "").replace(participle, "");
    else if (verb.test(rv)) rv = rv.replace(verb, "");
    else rv = rv.replace(noun, "");
  }
  rv = rv.replace(/и$/, "");
  const base = rv.replace(/ость?$/, "");
  if (base !== rv && (word.slice(0, start + base.length).match(region)?.length ?? 0) >= 2) rv = base;
  if (rv.endsWith("нн")) rv = rv.slice(0, -1);
  else if (/ейше?$/.test(rv)) rv = rv.replace(/ейше?$/, "").replace(/нн$/, "н");
  else rv = rv.replace(/ь$/, "");
  return word.slice(0, start) + rv;
}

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
