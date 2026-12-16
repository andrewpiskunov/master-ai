import {
  describesEncounter, tableStatements, tableSystem, type CombatCard, type CombatState, type TableAction, type Utterance,
} from "@master-ai/shared";

const words = (text: string): string[] => text.toLowerCase().replaceAll("ё", "е").match(/-?\d+|[\p{L}]+/gu) ?? [];
const numbers = ("ноль один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать " +
  "четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать двадцать").split(" ");
function number(token: string) {
  if (/^-?\d{1,2}$/.test(token)) return Number(token);
  if (token === "две" || token === "двое") return 2;
  if (token === "трое") return 3;
  if (token === "тридцать") return 30;
  const n = numbers.indexOf(token);
  return n === -1 ? undefined : n;
}

function readNumber(tokens: string[]) {
  const offset = tokens[0] === "минус" ? 1 : 0;
  let value = number(tokens[offset]);
  if (value == null) return;
  if (value === 20 || tokens[offset] === "тридцать") {
    const unit = number(tokens[offset + 1]);
    value += unit && unit < 10 ? unit : 0;
  }
  return offset ? -value : value;
}

function mentions(name: string, token: string) {
  if (name && name === token) return true;
  const root = name.length >= 4 ? name.replace(/[аяьй]$/, "") : name.replace(/й$/, "");
  return token?.startsWith(root) && /^(а|у|е|ы|и|ю|я|ой|ом|ей|ем|ов|ев)$/.test(token.slice(root.length));
}

export type InitiativeReply = Pick<Utterance, "text"> &
  Partial<Pick<Utterance, "id" | "relevant" | "missed" | "characterId" | "source" | "startedAt" | "endedAt">>;

// Принимаем только названный итог одной шкалы. Например, потеря семи
// хитов требует расчёта, а фраза об оставшихся семи — уже его результат.
type TrackAction = Extract<TableAction, { kind: "track" }>;
export type TrackQuestion = { title: string; choices: TrackAction[] };
type Reading = { action: TrackAction; question?: never } | { question: TrackQuestion; action?: never };

export function statedTrack(combat: CombatState, line: InitiativeReply): Reading | undefined {
  const tracks = tableSystem(combat.systemId).spokenTracks;
  if (!tracks.length || !combat.combatants.length || line.missed || line.relevant === false ||
    /[?+\-/]|\d[.,]\d/.test(line.text)) return;
  const tokens = words(tableStatements(line.text));
  const unit = tokens.pop();
  const track = unit && tracks.find((t) => t.units.includes(unit));
  if (!track) return;
  const input = tokens.filter((t) => !/^(?:у|сейчас|теперь|итого|всего|осталось|остался|остались|стало|запиши|выстави)$/.test(t));
  const pair = /^(двадцать|тридцать)$/.test(input.at(-2) ?? "") && numbers.slice(1, 10).includes(input.at(-1) ?? "");
  const total = input.splice(pair ? -2 : -1);
  const value = /^\d{1,5}$/.test(total[0]) ? Number(total[0]) : readNumber(total);
  if (value == null) return;
  const personal = input.length === 1 && input[0] === "меня";
  const matches = combat.combatants.filter((c) => {
    if (personal) return !!line.characterId && c.documentId === line.characterId;
    const name = words(c.name);
    return name.length === input.length && name.every((part, i) => mentions(part, input[i]));
  });
  const action = (target: string): TrackAction => ({ kind: "track", target, track: track.id, value });
  const possible = combat.combatants.filter((c) => {
    const old = c.tracks[track.id];
    return old && old.value !== value && (old.max === null || old.max >= value);
  });
  if (matches.length === 1) {
    const actor = matches[0];
    if (!possible.includes(actor) || (line.characterId && actor.documentId !== line.characterId)) return;
    return { action: action(actor.name) };
  }
  // Общий микрофон или оборванное имя. Не подставляем текущего бойца
  // даже когда по пределу шкалы подходит единственный участник.
  if (line.characterId || !possible.length || input.length > 1 || (!personal && input[0]?.length > 3)) return;
  const label = combat.trackDefinitions.find((t) => t.id === track.id)?.name;
  const choices = possible.filter((c) => combat.combatants.filter((p) => p.name === c.name).length === 1).map((c) => action(c.name));
  if (choices.length && label) return { question: { title: label + " · " + value + ". У кого?", choices } };
}

export function spokenInitiative(cards: CombatCard[], lines: InitiativeReply[]) {
  const scores = new Map<string, number>();
  let unassigned: { id: string; value: number } | undefined;
  let pending: { token: string; line: InitiativeReply } | undefined;
  for (const line of lines) {
    const previous = pending;
    pending = undefined;
    unassigned = undefined;
    if (line.missed || line.relevant === false || /[?]|урон|хит|здоров|спасброс|сложност|класс доспех|атак|не выпал|если/iu.test(line.text)) continue;
    const tokens = words(line.text).filter((t) => !/^(?:я|у|меня|выпало|выпал|выбросил[а]?|итого|получилось|инициатив[а-я]*|инит|моя|на|по)$/.test(t));
    const own = cards.find((c) => c.type === "pc" && c.id === line.characterId);
    if (line.characterId && !own) continue;
    if (tokens.length === 1 && cards.some((c) => mentions(words(c.title)[0] ?? "", tokens[0]))) {
      pending = { token: tokens[0], line };
    }
    if (previous && !own && previous.line.source === line.source && previous.line.characterId === line.characterId &&
      readNumber(tokens) != null && (!line.startedAt || !previous.line.endedAt ||
        Date.parse(line.startedAt) - Date.parse(previous.line.endedAt) <= 1500)) tokens.unshift(previous.token);
    if (tokens.length === 1 || (tokens.length === 2 && /^(?:минус|двадцать|тридцать)$/.test(tokens[0]) &&
      number(tokens[1]) !== undefined)) {
      const value = readNumber(tokens);
      if (value != null) {
        if (own) scores.set(own.id, value);
        else unassigned = { id: line.id ?? line.startedAt + line.text, value };
      }
    }
    for (let i = 0; i < tokens.length; i++) {
      const value = readNumber(tokens.slice(i + 1, i + 4));
      if (value == null) continue;
      const named = cards.filter((c) => mentions(words(c.title)[0] ?? "", tokens[i]));
      if (named.length === 1 && (!own || own.id === named[0].id)) scores.set(named[0].id, value);
    }
  }
  return { scores, unassigned };
}

// Для неизвестного существа предлагаем временного участника, не создавая карточку
// в кампании. Непонятные количества и совпадения остаются на проверку мастеру.
const creatures = ("гоблин орк тролль кобольд скелет зомби волк разбойник стражник бандит дракон гном эльф огр культист " +
  "крыса паук призрак демон голем солдат рыцарь вампир медведь гнолл болотник шаман маг").split(" ");

// Хозяин приёма не обязательно участвует в столкновении. Из приказа
// оставляем исполнителей, из недавних реплик — описание встречи и атаки.
export function encounterDescription(lines: string[], current: string) {
  const previous = lines.filter((line) => describesEncounter(line) ||
    /(?:^|\s)(?:напад|атаку|обнаж|угрож|преград|засад)/i.test(tableStatements(line)));
  return tableStatements([...previous, current].join("\n")).split(/[.!?;\n]/)
    .map((clause) => clause.replace(/^.*?(?:приказ(?:ал[аи]?|ывает|ывают)?|скомандовал[аи]?|велел[аи]?|велит)\s+/, ""))
    .join("\n");
}

export function encounterCards(cards: CombatCard[], description: string, names: string[] = []) {
  const counts = new Map<string, number>();
  const extra: CombatCard[] = [];
  const tokens = tableStatements(description).split(/[\n.?!]/).flatMap((s) => [...words(s), ""]);
  const known = cards.filter((card) => card.type === "npc")
    .map((card) => ({ id: card.id, parts: words(card.title) }))
    .filter(({ parts }) => parts.length).sort((a, b) => b.parts.length - a.parts.length);
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i]) continue;
    const amount = number(tokens[i - 1]);
    const count = amount && amount >= 1 && amount <= 20 ? amount : 1;
    const named = known.filter(({ parts }) => parts.every((name, n) => mentions(name, tokens[i + n])));
    if (named.length) {
      const { id, parts } = named[0];
      if (parts.length !== named[1]?.parts.length && (amount || !counts.has(id))) counts.set(id, count);
      i += parts.length - 1;
      continue;
    }
    const nearby = tokens.slice(Math.max(0, i - 4), i);
    if (!amount && !nearby.slice(nearby.lastIndexOf("") + 1)
      .some((t) => /^(?:комнат|видит|появ|напад|врыва|стоит|перед|окруж|атаку)/.test(t)) &&
      !/^(?:напад|атаку|окруж)/.test(tokens[i + 1] ?? "")) continue;
    const creature = creatures.find((name) => mentions(name, tokens[i]));
    if (!creature) continue;
    const id = "temporary-" + creature;
    if (!counts.has(id)) extra.push({ id, title: creature[0].toUpperCase() + creature.slice(1), type: "npc" });
    if (amount || !counts.has(id)) counts.set(id, count);
  }
  // Имена незнакомых существ из предложения ИИ остаются только в этом бою.
  for (const title of names) {
    const key = title.toLowerCase();
    if (cards.some((card) => card.title.toLowerCase() === key)) continue;
    if (extra.some((card) => card.title.toLowerCase() === key)) continue;
    extra.push({ id: "temporary-" + key, title, type: "npc" });
  }
  return { counts, extra };
}

export function nearbyCreatures(cards: CombatCard[], text: string, ids?: string[]) {
  if (!describesEncounter(text)) return [];
  const { counts, extra } = encounterCards(cards, text);
  return [...cards.filter((card) => card.type === "npc" &&
    (counts.size ? counts.has(card.id) : ids?.includes(card.id))), ...extra]
    .map((card) => ({ id: card.id, title: card.title, count: counts.get(card.id) ?? 1 }));
}
