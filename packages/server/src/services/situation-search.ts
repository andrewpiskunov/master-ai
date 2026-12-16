import { tableCue, type TableCue } from "@master-ai/shared";
import { examples } from "./situation-examples.js";
import { sceneEmbedding, similarity, situationWords } from "./scene-vectors.js";

type Example = { words: string[]; vector: Float32Array; weight: number };
type Match = { cue: TableCue; score: number; cosine: number; words: number; coverage: number; evidence: number };

// Обычные детали повествования встречаются гораздо чаще, чем в маленьком
// наборе образцов. Один меч в руке не доказывает окружение, а окно — дождь.
const background = [
  "предметы вещи одежда шляпа плащ окно стена дверь ключ рука меч оружие одежда монета стол пол стены книга карман золото",
  "делать беру открываю открыть говорю происходит произошло проверка узнал проходить проходим прошли складываю сидеть сидим",
  "люди человек стража стражник друг чужой история зал город жизнь земля дом свет голова кровь деньги камень деревья слово",
  "путь дорога идти шаги иду говорит сказал стоять лежит вижу смотрю ответить место гость король двор принц старый большая",
  "черный красный синий последний первый это неожиданно внутри вокруг конец сражение битва враг сторона герой мёртвые поле",
  "услышал ноги глаза пристально план подбираю полка вошли падает торговец столб сундук осматриваю входим войдите отдай",
  "стороны всех со сбоку улица собой слово слова читаем осмотр крыша грудь стул старик царство советник дверь брата",
  "попытка подходит стук стучит беглец темнота костюм капитан голова оружие собственный древний дерево подвал старинный",
  "выпал выпало потерял потеряна молчание бросок результат кубик",
].flatMap(situationWords);

function buildIndex() {
  const count = new Map<string, number>();
  for (const word of background) count.set(word, 36);
  const entries = Object.entries(examples).map(([key, lines]) => {
    const cue = tableCue(key)!;
    const tokens = [cue.title, ...lines].map(situationWords).filter((line) => line.length);
    const frequency = new Map<string, number>();
    for (const line of tokens) for (const word of line) frequency.set(word, 1 + (frequency.get(word) ?? 0));
    for (const word of frequency.keys()) count.set(word, 1 + (count.get(word) ?? 0));
    return { cue, frequency, tokens, list: [] as Example[] };
  });
  // «Корабль» встречается во многих сценах, «парус» — в одной.
  const weight = (word: string) => 1 / Math.sqrt(count.get(word) ?? 1);
  const sum = (words: string[]) => words.reduce((n, word) => n + weight(word), 0);
  for (const { tokens, list } of entries) {
    for (const words of tokens) list.push({ words, vector: sceneEmbedding(words), weight: sum(words) });
  }
  return { entries, weight, sum };
}

let index: ReturnType<typeof buildIndex> | undefined;
export function warmSituationIndex() {
  index ??= buildIndex();
}

// Контекст перемещения проверяется отдельно. Вектор для «мы вошли в ...»
// должен быть близок к месту назначения, даже когда глагол не встречался.
const motion = new Set(situationWords("вошли войти входим приходим прибыли оказались находимся добрались достигли заходим зашли вышли заехали приехали идём попали спустились вышел перед сейчас пошёл"));
export function rankSituations(text: string): Match[] {
  const tokens = situationWords(text);
  const terms = tokens.filter((word) => !motion.has(word));
  if (!terms.length) return [];
  const { entries, weight, sum } = index ??= buildIndex();
  const vector = sceneEmbedding(terms);
  const semantic = vector.some((value) => value !== 0);
  const parts = semantic && terms.length > 1 && terms.length <= 6 ? terms.map((word) => sceneEmbedding([word])) : [];
  const unique = new Set(terms);
  const total = sum(terms);
  const ranked: Match[] = [];
  for (const { cue, list, frequency } of entries) {
    // Улики могут попасть в разные примеры одного класса. Учитываем их
    // совместно, с меньшим весом у общих слов и повторов одной основы.
    let evidence = 0;
    for (const term of terms) {
      const hits = frequency.get(term) ?? 0;
      if (hits) evidence += weight(term) * (hits === 1 ? 1 : 1.65);
    }
    let best: Match | undefined;
    for (const example of list) {
      let shared = 0, words = 0;
      for (const term of example.words) if (unique.has(term)) { shared += weight(term); words++; }
      // Если словарь недоступен, сравниваем взвешенные наборы основ.
      // У двух неизвестных слов без общей основы близость всегда нулевая.
      let cosine = semantic ? similarity(vector, example.vector) : shared / Math.sqrt(total * example.weight);
      // «Хлынул ливень» может не иметь ни одной общей основы с «дождём».
      // Близкий синоним поддерживает фразу, только если она сама уже близка.
      if (!shared && cosine >= 0.53 && example.words.length === 1 && parts.length) {
        const closest = Math.max(...parts.map((word) => similarity(word, example.vector)));
        if (closest > 0.73) cosine = (cosine + closest) / 2;
      }
      const coverage = shared / example.weight;
      const score = cosine + 0.3 * coverage + 0.18 * shared / total + 0.13 * Math.min(2, evidence);
      if ((!best || score > best.score) && score > 0.3) best = { cue, score, cosine, words, coverage, evidence };
    }
    if (best) ranked.push(best);
  }
  return ranked.sort((a, b) => b.score - a.score);
}
