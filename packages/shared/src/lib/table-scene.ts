import type { AudioMood, AudioScene } from "../schemas/audio.js";
import type { LiveMoment, LiveScene } from "../schemas/live.js";

import { situations, type TableCue } from "./situation-catalog.js";
export type { TableCue, SituationKey } from "./situation-catalog.js";

// Обстановка, фаза и исход — разные признаки. В частности, и победа, и
// поражение завершают бой, но их музыка не должна быть взаимозаменяемой.
function cue<K extends string>(key: K, title: string, scene: AudioScene, moods: AudioMood[],
  energy: number, moment: Exclude<LiveMoment, "action" | "check"> = "scene_change", illustrate = false) {
  return { key, title, scene, moods, energy, moment, illustrate };
}

const baseCues = [
  cue("loss", "Все погибли", "finale", ["sad"], 1, "combat_end"),
  cue("victory", "Противники побеждены", "finale", ["heroic", "joyful"], 4, "combat_end"),
  cue("end", "Бой завершён", "rest", ["calm"], 1, "combat_end"),
  cue("combat", "Начался бой", "combat", ["tense", "heroic"], 4, "combat_start"),
  cue("chase", "Началась погоня", "chase", ["tense"], 5),
  cue("ritual", "Начался ритуал", "ritual", ["dark", "mysterious"], 3, "scene_change", true),
  cue("tavern", "Герои в таверне", "tavern", ["calm", "joyful"], 2),
  cue("dungeon", "Герои в подземелье", "dungeon", ["mysterious", "dark"], 2, "scene_change", true),
  cue("city", "Герои в городе", "city", ["joyful"], 3),
  cue("rest", "Герои остановились на отдых", "rest", ["calm"], 1),
  cue("travel", "Герои отправились в путь", "travel", ["calm"], 2),
  cue("stealth", "Герои крадутся", "stealth", ["tense"], 2),
  cue("reveal", "Открылась новая сцена", "exploration", ["mysterious"], 3, "scene_change", true),
  cue("fear", "Обстановка стала зловещей", "exploration", ["scary", "dark", "tense"], 3),
  cue("dialogue", "Начались переговоры", "dialogue", ["calm"], 2),
  cue("arrival", "Герои прибыли на место", "exploration", ["calm"], 2),
];
type Key = typeof baseCues[number]["key"];
export const tableCues: TableCue[] = [...baseCues, ...situations];
const byKey = new Map(tableCues.map((entry) => [entry.key, entry]));
export function tableCue(key?: string) {
  return key ? byKey.get(key) : undefined;
}
export type TableContext = {
  recent?: string[]; journal?: string[]; previous?: AudioScene | null; combat?: boolean;
  // Признаки из карточки названного места и из трекера, а не из плана сессии.
  location?: AudioScene; place?: string;
  identify?: (clause: string) => { side?: "party" | "enemy"; last?: boolean; others?: boolean } | undefined;
};

// Индекс отдельных понятий. Одно слово может вносить вклад в несколько признаков.
// «=» обозначает целое слово. Остальные основы учитывают окончания и производные.
const concepts = {
  group: "отряд команд групп парти дружин компани",
  party: "геро защитник союзник персонаж приключен путник отряд дружин игрок",
  enemy: "враг неприятел противник супостат нападающ преследовател злоде",
  people: "=вас =нас =вам =нам =вы =мы",
  all: "=все =вся =весь =всё целиком поголовно полностью никого никто",
  last: "последн единственн",
  dead: "мертв замертв умерл погиб полег бездыхан скончал убит перебит изрублен уничтожен сгину =пал =пала =пали погублен повержен",
  alive: "жив выжил выжив уцелел",
  yield: "сдались сдается сдаются капитулиров разгромлен побежден повержен разбит отступил",
  triumph: "победил победу торжеств триумф ликов одолел выиграл",
  battle: "=бой =боя =бою битв сражен схватк драк стычк побоищ сеч потасовк",
  attack: "напал напада атак наброс налетел накинул",
  rush: "бросаются бросается бросился бросились бросилась рину кинулись кинулся врыва",
  towards: "=на",
  assault: "нападени атака =атаку засад вторжени штурм",
  threat: "окруж угрожа опас угрож обнаж угрюм преград бандит разбойник хищник",
  onset: "нача начина вступ завяз разгор вспых разраз разворач переход объявля приступ затева",
  finish: "законч заверши завершен оконч кончил конец утих стих прекрат позади отгремел",
  initiative: "инициатив =инит",
  roll: "кида кинь броса брось определя катай ролл",
  move: "добрал добира выход прибыл прибыва пришл приход вош вхо заш заход вбег въех въез спуст спуск отправ двин выдвиг тронул вернул возвращ отправл оказал оказыва пересек выш привел дошл подошл подходим подъехал подъезж начинаем",
  here: "=в =во =у =на =перед вокруг внутри посреди находимся теперь",
  destination: "=в =во =на =к =ко =до",
  tavern: "таверн кабак трактир харчевн гостиниц корчм бармен трактирщик постоял",
  feast: "пив эль кружк выпив стойк разлива пируш хмель бард",
  dungeon: "подзем пещер катакомб склеп шахт подвал гробниц руин лабиринт",
  city: "город столиц рыно базар улиц площад ворот поселени деревн",
  rest: "отдых ночлег привал ночев сон ночевк передышк",
  camp: "лагер палатк костер костр очаг",
  stay: "разби разбил останов стави поставил устро устраив ложим укладыва",
  road: "путь пути дорог путешеств поход странств",
  chase: "погон преслед гонят гнал нагоня догоня следом вдогонку",
  escape: "убеж убега удира побежа бежи бежа оторва бегств мчим несет скачем ускакал",
  pursue: "=за вслед пуска пустил броса устрем",
  ritual: "ритуал обряд жертвопринош призыв",
  magic: "магическ алтар рун заклина закляти волшебн",
  quiet: "бесшум тих незамет скрыт тайком крадуч шепот шумет цыпочк",
  sneak: "крадет крадем крадус прокрад пробира прокрал подкрад пряч скрыва скольз",
  discover: "открыва предстает раскинул возника появля показал выраст возвыша взмыва замеча видит",
  sight: "огромн гигант чудовищ панорам древн величест удивит зал башн портал замок дракон крепост долин водопад",
  fear: "жутк страш ужас пуга страх кошмар зловещ холодок леденящ",
  dark: "темнот мрак темн тень теней шепот скрежет шорох стон",
  talk: "бесед переговор диалог разговор допрос торгова договарива",
} as const;
type Feature = keyof typeof concepts | "actor" | "place";

const index = new Map<string, Feature[]>();
for (const name of Object.keys(concepts) as (keyof typeof concepts)[]) {
  for (const root of concepts[name].split(" ")) {
    const key = root.replaceAll("ё", "е");
    index.set(key, [...(index.get(key) ?? []), name]);
  }
}
function features(word: string) {
  const values = [...(index.get("=" + word) ?? [])];
  for (let n = 2; n <= Math.min(word.length, 16); n++) {
    const hit = index.get(word.slice(0, n));
    if (hit) values.push(...hit);
  }
  return values;
}

// Время действия и предмет разговора не равны смене фазы. В «раунд
// боя завершён» заканчивается раунд. В «после окончания боя» нет
// утверждения о том, что бой только что кончился.
function currentFeatures(tokens: string[], at: number): Feature[] {
  const word = tokens[at], before = tokens[at - 1];
  const signs = features(word);
  // Сторона отряда определяется владельцем. В косвенном падеже
  // («в отряде противника») речь может идти об одном бойце.
  if (signs.includes("group") && (/^вражеск/.test(before ?? "") ||
      /^(?:враг|противник|неприятел)(?:а|я|ов|ей)$/.test(tokens[at + 1] ?? ""))) {
    const whole = /^(?:отряд|группа|команда|партия|дружина|компания)$/.test(word);
    return whole ? ["enemy", "all"] : ["enemy"];
  }
  // В пассивном обороте «убиты врагами» враги совершили действие.
  if (signs.includes("enemy") && /(?:ами|ями|ом|ем)$/.test(word) &&
      tokens.some((w) => features(w).includes("dead"))) return signs.filter((sign) => sign !== "enemy");
  if (!signs.length || !before) return signs;
  // В «все оплакивают погибшего короля» причастие определяет
  // дополнение. Гибель подлежащего здесь не утверждалась.
  if (signs.includes("dead") && /(?:шего|ших|шему|шую|шегося|ого|ому|ыми|ую|ых)$/.test(word)) {
    return signs.filter((sign) => sign !== "dead");
  }
  if (/^(?:в|во|к|с|от|до|после|перед|без|о|на)$/.test(before) &&
      signs.some((sign) => sign === "onset" || sign === "finish")) {
    return signs.filter((sign) => sign !== "onset" && sign !== "finish");
  }
  if (signs.includes("battle") && (/^(?:раунд|этап|ход|фаз)/.test(before) ||
      (/^(?:в|во|к|о)$/.test(before) && /[ею]$/.test(word)))) {
    return signs.filter((sign) => sign !== "battle");
  }
  return signs;
}

// Профили ситуаций в пространстве признаков. Первый признак должен поступить
// сейчас. Остальные могут прийти из недавних реплик, журнала и состояния боя.
const profiles: Record<Key, Feature[][]> = {
  loss: [["dead", "all"], ["dead", "group"], ["dead", "last", "party"], ["alive", "all"]],
  victory: [["dead", "enemy", "all"], ["dead", "enemy", "last"], ["alive", "enemy", "all"], ["yield", "enemy"], ["triumph", "party"], ["triumph", "people"]],
  end: [["finish", "battle"], ["battle", "finish"]],
  combat: [["battle", "onset"], ["onset", "battle"], ["initiative", "roll"], ["roll", "initiative"], ["assault", "threat"],
    ["attack", "enemy"], ["attack", "people"], ["people", "attack"], ["assault", "attack"], ["attack", "threat"], ["attack", "actor"],
    ["rush", "towards", "people"], ["rush", "towards", "enemy"], ["rush", "towards", "party"], ["rush", "assault", "threat"]],
  tavern: [["tavern", "move"], ["tavern", "people", "here"], ["tavern", "party", "here"], ["feast", "tavern"], ["tavern", "feast"]],
  dungeon: [["dungeon", "move"], ["dungeon", "people", "here"], ["dungeon", "party", "here"]],
  city: [["city", "move"], ["city", "party", "here"]],
  rest: [["rest", "onset"], ["camp", "stay"], ["rest", "stay"], ["rest", "camp"], ["camp", "rest"]],
  travel: [["road", "move"], ["road", "party", "here"]],
  chase: [["chase", "onset"], ["chase", "pursue"], ["chase", "escape"], ["escape", "chase"], ["escape", "pursue", "enemy"]],
  stealth: [["sneak", "quiet"], ["quiet", "sneak"], ["sneak", "people"]],
  ritual: [["ritual", "onset"], ["ritual", "magic"], ["magic", "ritual"]],
  reveal: [["sight", "discover"], ["discover", "sight"]],
  fear: [["fear", "dark"], ["dark", "fear"]],
  dialogue: [["talk", "onset"], ["talk", "people"]],
  arrival: [["place", "move", "destination"]],
};
const clauses = (text: string) => text.toLowerCase().replaceAll("ё", "е")
  .replace(/,\s*(?:а|но|зато)\s+/g, ";").match(/[^.?!;\n]+[.?!;]?/g) ?? [];
const words = (s: string): string[] => s.match(/[\p{L}\d]+/gu) ?? [];
// В описании пути может встретиться сразу два места. Исключаем исходный
// пункт из признаков прибытия и из запроса карточек локаций. Сохраняем
// индексы слов для границы двух фрагментов речи.
function destinationWords(tokens: string[]) {
  if (!tokens.includes("из") || !tokens.some((word) => features(word).includes("move"))) return tokens;
  let origin = 0;
  return tokens.map((word) => {
    if (word === "из") origin = 5;
    if (!origin) return word;
    const stop = word === "и" || features(word).some((sign) =>
      sign === "destination" || sign === "move" || sign === "people" || sign === "all" || sign === "attack");
    origin = stop ? 0 : origin - 1;
    return origin ? "" : word;
  });
}

export function tableDestination(text: string) {
  if (!/из/i.test(text)) return text;
  return clauses(text).map((clause) => destinationWords(words(clause)).join(" ")).join(". ");
}

const uncertain = / (?:если|якобы|почти|кажется|будто|допустим|представим|возможно|могли|бы|обсужда[а-я]+|расскажи[а-я]*|вспомнили|помните|раньше|вчера|прошл(?:ую|ая|ого|ой|ом|ый|ые|ым|ых|ое)|предыдущ[а-я]+|сне|проверка микрофона|проверка звука|а вдруг|может|хотел|планируем|обсудим|завтра|когда|ли|или|либо|кроме|исключением|споре|спорим) /;

// Имена и количество участников берём только из утвердительной части речи.
// Вопрос об отсутствующем NPC не должен перенести его в следующий бой.
export function tableStatements(text: string) {
  return clauses(text).filter((clause) => {
    const sentence = " " + words(clause).join(" ") + " ";
    return !clause.endsWith("?") && !uncertain.test(sentence) && !/ (?:не|нет|было|обсуждаем|вспоминаем) /.test(sentence);
  }).join(". ");
}

// Одни и те же признаки определяют присутствие для чата и состава боя.
export function describesEncounter(text: string) {
  return words(tableStatements(text)).some((w) =>
    /^(?:комнат|перед|видит|замеча|встреча|появ|вош|врыва|стоит|стоят|сидит|сидят|рядом|напротив|окруж|участву|вступа)/.test(w));
}

// У квантора может быть своя группа, даже если в кампании нет её карточки.
// Без явной стороны или совпадения с трекером ей нельзя приписывать ни
// поражение героев, ни победу над упомянутыми в прошлой реплике врагами.
function unknownGroup(tokens: string[]) {
  const signs = new Set(tokens.flatMap(features));
  if (signs.has("party") || signs.has("group") || signs.has("enemy") || signs.has("people")) return false;
  return tokens.some((word, i) => {
    const next = tokens[i + 1];
    if (!next || /^(они|них|их|эти|же)$/.test(next)) return false;
    if (word === "среди" || (word === "из" && tokens[i - 1] === "никто")) return true;
    if (word === "весь" || word === "вся") return true;
    return word === "все" && /^[а-я]{2,}[ыиаея]$/.test(next) &&
      !features(next).some((sign) => sign === "dead" || sign === "alive" || sign === "yield");
  });
}

function classify(fresh: Set<Feature>, prior: Map<Feature, number>, noSurvivors: boolean, context: TableContext) {
  let best: TableCue | undefined;
  let high = 0;
  for (const cue of baseCues) {
    if (cue.key === "loss" && (fresh.has("enemy") || (fresh.has("alive") && !noSurvivors))) continue;
    if (cue.key === "loss" && fresh.has("actor") && !fresh.has("party") && !fresh.has("people")) continue;
    if (cue.key === "victory" && fresh.has("party") && fresh.has("yield") && !fresh.has("enemy")) continue;
    if (cue.key === "combat" && fresh.has("finish")) continue;
    for (const pattern of profiles[cue.key]) {
      if (!fresh.has(pattern[0]) || (pattern[0] === "alive" && !noSurvivors)) continue;
      // Явно названный участник имеет приоритет над прежним предметом разговора.
      if (pattern.includes("enemy") && !fresh.has("enemy") && (fresh.has("party") || fresh.has("people"))) continue;
      let score = 0;
      for (const feature of pattern) {
        const value = fresh.has(feature) ? 1 : prior.get(feature);
        if (!value) { score = 0; break; }
        score += value;
      }
      if (!score) continue;
      // Исход важнее места, в котором он произошёл, даже без открытого трекера.
      if (cue.moment === "combat_end") score += context.combat || context.previous === "combat" ? 2 : 1.5;
      if (cue.moment === "combat_start") score += 1.25;
      if (cue.scene === context.location) score += 0.5;
      if (score > high) { high = score; best = cue; }
    }
  }
  return best;
}

export function tableSignal(text: string, prefix = "", context: TableContext = {}): TableCue | undefined {
  const prior = new Map<Feature, number>();
  const place = context.location === "travel" ? "road" : context.location;
  const venue = place === "tavern" || place === "city" || place === "road" || place === "dungeon" ? place : undefined;
  let lastFighter = false;
  let partOfSide = false;
  function remember(lines: string[], weight: number, recent = true) {
    for (const line of lines) for (const clause of clauses(line)) {
      const tokens = words(clause);
      if (clause.endsWith("?") || uncertain.test(" " + tokens.join(" ") + " ")) continue;
      const signs = new Set(tokens.flatMap((_, i) => currentFeatures(tokens, i)));
      const actor = context.identify?.(clause);
      if (actor?.side) signs.add(actor.side);
      if (actor || signs.has("party") || signs.has("enemy")) {
        // Местоимение относится к последнему однозначному субъекту. Если
        // обсуждались обе стороны, угадывать исход по порядку профилей нельзя.
        prior.delete("party");
        prior.delete("enemy");
        prior.delete("last");
        lastFighter = false;
        partOfSide = false;
        if (signs.has("party") !== signs.has("enemy")) {
          prior.set(signs.has("party") ? "party" : "enemy", weight);
          if (signs.has("last") && !signs.has("dead")) prior.set("last", weight);
          lastFighter = !!actor?.last && recent && !signs.has("dead");
          partOfSide = !!actor?.others && recent;
        }
      }
      for (const feature of signs) {
        if (feature === "chase" || feature === "pursue" ||
          feature === "threat" || feature === "dark" || feature === "fear" || feature === "tavern" || feature === "camp") {
          prior.set(feature, weight);
        }
      }
    }
  }
  remember(context.journal?.slice(0, 3).reverse() ?? [], 0.45, false);
  remember(context.recent?.slice(-6) ?? [], 0.7);
  // Трекер повышает вес явного исхода в classify, но сам по себе
  // не делает начало или конец любого действия началом или концом боя.
  let result: TableCue | undefined;
  let carry = /[.?!;]\s*$/.test(prefix) ? [] : words(clauses(prefix).at(-1) ?? "").slice(-9);
  for (const clause of clauses(text)) {
    const tokens = words(clause);
    const sentence = " " + [...carry, ...tokens].join(" ") + " ";
    const history = carry;
    carry = [];
    if (clause.endsWith("?") || uncertain.test(sentence)) continue;
    // Отрицание выживания или присутствия отличается от отрицания гибели.
    const none = / (?:никто|никого|ни) /.test(sentence);
    const survivors = [...history, ...tokens].some((w) => features(w).includes("alive"));
    const noSurvivors = (none && survivors && / (?:не (?:выжил|уцелел)[а-я]*|нет) /.test(sentence)) ||
      ((none || survivors) && / не оста(?:лось|лись|лся|лась|ется|ются) /.test(sentence)) ||
      / (?:от|из|среди) (?:[а-я]+ ){1,3}(?:никого в живых|в живых никого) /.test(sentence);
    if (!noSurvivors && / не (?!шум|привлека|замет)/.test(sentence)) continue;
    const route = destinationWords([...history, ...tokens]);
    const fresh = new Set<Feature>();
    const evidence = new Map(prior);
    for (let i = 0; i < history.length; i++) for (const feature of currentFeatures(route, i)) evidence.set(feature, 0.9);
    const actor = context.identify?.(sentence);
    if (actor) {
      fresh.add("actor");
      evidence.delete("last");
      evidence.delete("party");
      evidence.delete("enemy");
      if (actor.side) fresh.add(actor.side);
      if (actor.last) fresh.add("last");
    } else if (lastFighter && / (?:он|она) /.test(sentence)) fresh.add("last");
    // У места из кампании может быть своя тема без типовой метки. Важно
    // направление движения: выход из локации ещё не означает прибытие в неё.
    if (context.place && !venue) fresh.add("place");
    if (noSurvivors) fresh.add("all");
    if (venue && evidence.has("move")) fresh.add(venue);
    let best = classify(fresh, evidence, noSurvivors, context);
    for (let i = history.length; i < route.length; i++) {
      const signs = currentFeatures(route, i);
      if (!signs.length) continue;
      for (const sign of signs) fresh.add(sign);
      if (venue && fresh.has("move")) fresh.add(venue);
      best = classify(fresh, evidence, noSurvivors, context);
    }
    if (best?.key === "victory" || best?.key === "loss") {
      const refersToGroup = !actor && partOfSide && / (?:они|них|их) /.test(sentence) &&
        !fresh.has("party") && !fresh.has("enemy");
      if (actor?.others || refersToGroup || (!actor?.side && unknownGroup(route))) best = undefined;
    }
    if (best) {
      result = best;
      if (best.key === "loss" && !fresh.has("all") && !evidence.has("all")) result = { ...best, title: "Потери среди героев" };
      if (best.key === "arrival" && context.place) result = { ...best, title: "Новое место — " + context.place.slice(0, 180) };
    }
    remember([clause], 0.85);
  }
  return result;
}

export function tableScene(cue: TableCue, documents: string[] = []): LiveScene {
  return { scene: cue.scene, moods: cue.moods, energy: cue.energy, summary: cue.title, documents };
}
