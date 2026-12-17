import {
  tableCue, tableDestination, tableSignal, tableStatements,
  type LiveScene, type SceneDetails, type TableContext, type TableCue,
} from "@master-ai/shared";
import { rankSituations } from "./situation-search.js";

type Observation = { cue?: TableCue; details?: SceneDetails };
type Match = ReturnType<typeof rankSituations>[number];
const places = new Map([
  ["tavern", "Таверна"], ["dungeon", "Подземелье"], ["city", "Город"], ["travel", "В пути"],
]);
const danger: Record<string, number> = { combat: 4, stealth: 2, chase: 4, fear: 3, ritual: 2, dungeon: 1 };
const notNow = / (?:запрещ[а-я]+|будет|будут|могут|собира[а-я]+|предлаг[а-я]+|хоч[а-я]+|хотим|решили|собираемся|давайте|следующ[а-я]+|обсуди[а-я]+|вспомина[а-я]+|рассказыва[а-я]+|напомни[а-я]*|сгенер[а-я]+|нарису[а-я]+|включи[а-я]*|музык[а-я]*|плейлист[а-я]*|микрофон[а-я]*|настройк[а-я]*|надо|планиру[а-я]+|мечта[а-я]+) /;
const contact = / (?:напад(?:ают|ает|аем)|напал[аи]?|атаку(?:ет|ют|ем|йте|й)|набросил[а-я]+) /;
const command = / (?:приказ[а-я]*|велит|велел[а-я]*|командует|скомандовал[а-я]*) /;
const reference = / (?:помню|помнит|описан[а-я]*|изображен[а-я]*|про|говор[а-я]+ о|спрашива[а-я]+ о|мечта[а-я]+ о|(?:книг|рассказ|баллад|сказк|легенд|песн|истори)[а-я]* (?:о|об)|на (?:карт[еуы]|картин[еуы]|фотографии|иллюстрации|рисунке)|в (?:книге|легенде|воспоминаниях)|изображ[а-я]+|покажи[а-я]*|жела[а-я]+|приснил[а-я]*|(?:год[а-я]*|дней|недел[а-я]*|месяц[а-я]*|час[а-я]*|лет) назад) /;
const question = /^ (?:а )?(?:где|куда|когда|сколько|зачем|почему|какой|какая|какие|стоит ли|что если|что делать|кто будет|кто знает|объясни) /;
const bigEnemy = / (?:дракон[а-я]*|босс[а-я]*|архидемон[а-я]*|владык[а-я]* тьмы|главн[а-я]+ (?:противник|злоде|враг)[а-я]*) /;
const ends = / (?:закончил|заканчива|прекрати|прекраща|утих|стихл|кончил|рассеял|рассеива|прошел|миновал|переста)[а-я]* /;
const position = / (?:в|во|к|ко|на|под|среди|перед|посреди|вдоль|внутри|за|около|у|по|между|над|до|вокруг|сквозь|через|вдали|прибы[а-я]+|прибыл[а-я]*|показал[а-я]+|вош[а-я]+|достиг[а-я]*|подош[а-я]+|вид[а-я]+|оказа[а-я]+) /;

function accepts(match: Match, rival: Match | undefined, line: string) {
  const { cue, score, words, coverage, cosine, evidence } = match;
  const margin = score - (rival?.score ?? 0);
  if (cue.layer === "weather" && / гроз(?:ит|ил|ят|ишь|ите|им) /.test(line)) return false;
  if (words && evidence < 0.48 && (words < 2 || coverage < 0.7)) return false;
  if (cue.key === "surround" && words <= 2 && evidence < 0.85) return false;
  if (cue.key === "surround" && / (?:враг|противник)[а-я]* /.test(line) &&
      / (?:окружен[а-я]*|(?:герои|мы|вы) окруж[а-я]*) /.test(line)) return false;
  if (cue.key === "wounded" && words === 1 && coverage < 1 && evidence <= 1) return false;
  if (cue.key === "level" && !/ (?:уровн[а-я]* персонаж[а-я]*|повыс[а-я]*|поднял[а-я]*|получ[а-я]*|достиг[а-я]*|новый|следующ[а-я]+) /.test(line)) return false;
  if (cue.key === "coronation" && words < 2 && !/ (?:коронаци[а-я]+|корону[а-я]+|венча[а-я]+) /.test(line)) return false;
  // При отсутствии общих слов нужен отрыв от другой интерпретации.
  // Совпадение одного из нескольких слов («плащ» у сыщика) слабо само по себе.
  const strong = words >= 2 && score >= 0.89 || coverage > 0.98 && score >= 0.94 ||
    (evidence >= 1.5 && score >= 0.89) || evidence >= 1 && score >= 0.9 && margin >= 0.06 ||
    words === 1 && cosine >= 0.72 && score >= 1.02 && margin >= 0.12;
  if (!strong && !(cosine >= 0.68 && margin >= 0.1 && !words)) return false;
  if (margin < 0.046 && rival?.cue.layer === cue.layer) return false;
  if (words < 2 && coverage < 1 && ["noir", "ghost_town", "settlement", "reinforcements"].includes(cue.key)) return false;
  if (cue.key === "resurrection" && !/ (?:воскрес|воскреш|ожил|ожива|восста|возвращ|вернул)/.test(line)) return false;
  if (cue.layer === "place") {
    if (cue.key === "castle" && / (?:сундук[а-я]*|двер[а-я]*|ключ[а-я]*|взлом[а-я]*|вскры[а-я]+|отмыч[а-я]+) /.test(line)) return false;
    // «Горит окно» и «горы» дают одну основу.
    if (cue.key === "mountains" && / гор(?:ит|ят|ел[аои]?|еть) /.test(line) && !/ (?:гор(?:а|ы|е|у|ой|ам|ами|ах|н[а-я]+)|скал[а-я]*|вершин[а-я]*|перевал[а-я]*|пик[а-я]*|хреб[а-я]+) /.test(line)) return false;
    if (cue.key === "mountains" && / гор[а-я]* (?:монет|золот|камней|предмет|книг)/.test(line)) return false;
    if (cue.key === "underwater" && words < 2 && !/ под вод/.test(line)) return false;
    if (words < 2 && !position.test(line) && !/ (?:кругом|впереди|открыва[а-я]+) /.test(line) && line.trim().includes(" ")) return false;
  }
  return true;
}

function identify(line: string, base: TableCue | undefined, active: boolean, previous?: SceneDetails) {
  const battling = base?.moment === "combat_start" || contact.test(line) ||
    command.test(line) && / (?:атаковать|напасть|в атаку|в бой) /.test(line);
  if (!battling && base?.moment === "combat_end") return { focus: base };
  const ranked = rankSituations(line);
  const match = ranked[0];
  const found = match && accepts(match, ranked[1], line) ? match.cue : undefined;
  // Выбор ведущей темы не должен стирать фон. «На рассвете в лесу на нас
  // напали» даёт три независимых признака по одному проходу по индексу.
  const layer = (kind: TableCue["layer"]) => ranked.slice(0, 5).find((m, i) => m.cue.layer === kind &&
    (i === 0 ? found === m.cue : m.score >= 0.97 && m.coverage > 0.98 && accepts(m, undefined, line)))?.cue;
  const site = layer("place");
  const time = layer("time");
  const weather = layer("weather");
  if (!battling && !base && weather && ends.test(line)) return { focus: tableCue("clear_weather"), site, time };
  if (battling) {
    const boss = bigEnemy.test(line) || previous?.activity === "boss" ||
      previous?.focus === "boss_arrival" && / (?:он|она|оно) /.test(line);
    const ambush = / (?:засад[а-я]*|из укрытия) /.test(line);
    const fight = boss ? "boss" : ambush ? "ambush" : found?.key === "brawl" ? "brawl" : "combat";
    return { focus: tableCue(fight), site, time, weather };
  }
  // Соседство описаний в словаре само по себе не доказывает начало боя.
  let focus = found;
  if (!found || found.moment === "combat_start" || found.scene === "combat" && !active && !found.layer ||
      (base && (match.words < 2 && match.coverage < 0.98 && match.cosine < 0.9 && match.score < 1.18 ||
        (base.key === "arrival" && found.layer !== "place") ||
        (base.key === "chase" && (found.layer === "place" || found.key === "pursuit" && match.words < 2))))) {
    focus = base;
  }
  if (focus?.layer === "time" || focus?.layer === "weather") focus = base ?? site ?? focus;
  return { focus, site, time, weather };
}

function observe(focus: TableCue, site: TableCue | undefined, context: TableContext, prior?: LiveScene): Observation {
  const previous = prior?.details;
  const active = prior?.scene === "combat";
  const location = focus.layer === "place" || places.has(focus.key) || focus.key === "arrival" ? focus : site;
  const background = focus.layer === "time" || focus.layer === "weather";
  const moved = !!location && (location.key !== previous?.site || (context.place && context.place !== previous?.place));
  const secondary = focus.layer === "detail" || background && (!!previous?.activity || active) ||
    active && (context.combat || !moved) && focus.moment === "scene_change" && focus.scene !== "combat" && focus.key !== "retreat";
  const cue = secondary ? undefined : focus;
  const action = !cue || background ? previous?.activity : location === cue ? undefined : cue.key;
  const atmosphere = cue ?? tableCue(prior?.lastSignal?.key);
  const details: SceneDetails = {
    focus: focus.key, activity: action ?? (secondary && active ? "combat" : undefined),
    place: location ? (context.place?.slice(0, 200) ?? places.get(location.key) ?? location.title) : previous?.place,
    site: location?.key ?? previous?.site,
    weather: focus.key === "clear_weather" ? undefined : focus.layer === "weather" ? focus.key : moved ? undefined : previous?.weather,
    time: focus.layer === "time" ? focus.key :
      location && ["space", "astral", "underwater"].includes(location.key) ? undefined : previous?.time,
    mood: atmosphere?.moods[0] ?? previous?.mood ?? prior?.moods[0],
    danger: cue ? cue.danger ?? danger[cue.key] ?? 0 : previous?.danger ?? (active ? 4 : 0),
    important: !!(focus.important || focus.moment !== "scene_change"),
  };
  return { cue, details };
}

// Число проверяемых отрезков ограничено даже при вставке большой записи
// в чат. Старый фрагмент служит контекстом, но не запускает действие сам.
export function readSituation(text: string, prefix = "", context: TableContext = {}, prior?: LiveScene): Observation {
  const sentences = (text.slice(-4000).match(/[^.?!;\n]+[.?!;]?/g) ?? []).slice(-5);
  let open = /[.?!;]\s*$/.test(prefix) ? "" : prefix;
  const lines = sentences.filter((part, i) => {
    const words = ((i === 0 ? open + " " : "") + part).toLowerCase().replaceAll("ё", "е").match(/[а-я\d]+/g) ?? [];
    const spoken = " " + words.join(" ") + " ";
    const outside = / (?:играем|играете|играют) /.test(spoken) && / (?:дома|в клубе|в дискорде|вживую) /.test(spoken);
    const skip = part.endsWith("?") || reference.test(spoken) || question.test(spoken) || notNow.test(spoken) || outside;
    if (i === 0 && skip) open = "";
    return !skip;
  });
  if (!lines.length) return {};
  const utterance = lines.join(" ");
  const base = tableSignal(utterance, open, context);
  if (base?.moment === "combat_end") return observe(base, undefined, context, prior);
  const plain = tableStatements(open + " " + utterance);
  if (!plain.trim()) return base ? observe(base, undefined, context, prior) : {};
  const statement = " " + (plain.match(/[а-яё\d]+/g) ?? []).slice(-32).join(" ") + " ";
  const current = statement.split(/ (?:сменяется|сменились|сменился|сменилось|уступает место) /).at(-1)!;
  const line = " " + tableDestination(current).trim() + " ";
  const { focus, site, time, weather } = identify(line, base, !!context.combat || prior?.scene === "combat", prior?.details);
  if (!focus) return {};
  const result = observe(focus, site, context, prior);
  if (time && result.details) result.details.time = time.key;
  if (weather && result.details && weather.key !== "clear_weather") result.details.weather = weather.key;
  return result;
}
