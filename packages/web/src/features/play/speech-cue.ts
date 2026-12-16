import type { GameSystem, RuleHit } from "@master-ai/shared";

const words = (text: string) => text.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\d]+/gu) ?? [];
const mechanical = /^(?:проверк[а-я]*|брос(?:ок|к[а-я]*)|инициатив[а-я]*|спасброс(?:ок|к[а-я]*)|(?:кида|броса)(?:ю|й|йте|ем)|\d*d\d+)$/;
const action = /^(?:хватаю|схватить|атакую|бью|убеждаю|убедить|пытаюсь|крадусь|колдую|лечу|урон[а-я]*|хит[ыаов]*|хп|бой|атакует|нападаю|защищаюсь|напал[аи]?|ранен[а-я]*|здоровь[ея]|помогаю)$/;

export type SpeechCue = { query: string; terms: string[]; urgent: boolean };

export function speechCue(text: string, definition?: GameSystem): SpeechCue | undefined {
  const tokens = words(text);
  const phrase = " " + tokens.join(" ") + " ";
  const request = tokens.some((w) => mechanical.test(w)) || / (?:како[ей]|какие|по какому) правил[а-я]* /.test(phrase);
  const play = request || tokens.some((w) => action.test(w));
  // В словарике встречаются и бытовые слова вроде «деньги» и «купить».
  if (/ проверка (?:связи|звука|микрофона) /.test(phrase)) return;
  if (!request && / (?:чай|кофе|пицц[а-я]*|обед[а-я]*|перерыв|интернет|микрофон[а-я]*|звук|закажем|доставк[а-я]*) /.test(phrase)) return;
  const terms: string[] = [];
  let precise = play;
  for (const entry of definition?.lexicon ?? []) {
    const titles = entry.term.split("/").map((title) => title.trim()).filter(Boolean);
    const matches = (word: string) => phrase.includes(" " + words(word).join(" ") + " ");
    const title = titles.some(matches);
    const aliases = entry.words.filter(matches);
    if (!title && !aliases.length) continue;
    precise ||= title || aliases.some((w) => !/^(?:помо[а-я]+|купить|продать|деньги|слышу|ищу|заметил|отойти|приготовить|бегу|настроиться)$/i.test(w));
    terms.push(...titles);
  }
  if (!play && !terms.length) {
    if (/ (?:где|кто|входит|вош[её]л|вошла|приходит|появляется|появил[а-я]+|вижу|рядом|зову|позвать) /.test(phrase)) {
      return { query: "", terms: [], urgent: false };
    }
    return;
  }
  if (!precise && terms.length) return { query: "", terms: [], urgent: false };
  const query = [...new Set([...terms, ...tokens.filter((w) => w.length >= 3)])].join(" ").slice(0, 500);
  return { query, terms, urgent: request || terms.length > 0 };
}

export function relevantRules(hits: RuleHit[], cue: SpeechCue) {
  const terms = cue.terms.map((term) => words(term).join(" "));
  const query = words(cue.query);
  let best = true;
  const fits = (hit: RuleHit) => {
    const heading = words(hit.path.at(-1) ?? "");
    const title = " " + heading.join(" ") + " ";
    if (terms.some((term) => title.includes(" " + term + " "))) return true;
    // Одного общего слова мало: «Обман» не повод показывать «Заклинания домена обмана».
    // Следующим разделам после лучшего нужно больше половины названия.
    const long = heading.filter((word) => word.length >= 5);
    const known = long.filter((word) => query.some((q) =>
      q === word || (q.length >= 5 && q.slice(0, 5) === word.slice(0, 5))));
    return best ? known.length > 0 && known.length * 2 >= long.length : known.length * 2 > long.length;
  };
  return hits.filter((hit) => {
    const ok = fits(hit);
    if (ok) best = false;
    return ok;
  });
}
