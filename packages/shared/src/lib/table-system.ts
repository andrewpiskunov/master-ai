import { readSheet } from "./sheet.js";
import type { Combatant, CombatCard } from "./combat.js";
import type { TableAction } from "../schemas/table-actions.js";

// Механика из встроенной редакции D&D. Функция только рассчитывает изменения.
// Решение о смерти и запись в лист остаются за мастером.
function deathSave(actor: Combatant) {
  const { hp, death_failures: failures, death_successes: successes } = actor.tracks;
  if (actor.systemId !== "dnd5e" || hp?.value !== 0 || !failures || !successes ||
      failures.value >= 3 || successes.value >= 3 || /(?:^|[,;\n])\s*(?:стабил|м[её]ртв|погиб|умер)/i.test(actor.conditions)) return;
  const target = actor.name;
  const track = (track: string, value: number): TableAction => ({ kind: "track", target, track, value });
  return {
    id: "death", sides: 20,
    resolve(roll: number): { outcome: string; actions: TableAction[] } {
      if (!Number.isInteger(roll) || roll < 1 || roll > 20) return { outcome: "", actions: [] };
      if (roll < 10) {
        const total = Math.min(3, failures.value + (roll === 1 ? 2 : 1));
        return { outcome: total === 3 ? "Три провала. Проверьте исход с игроком." : roll === 1 ? "Два провала" : "Провал",
          actions: [track("death_failures", total)] };
      }
      const clear = [track("death_successes", 0), track("death_failures", 0)];
      if (roll === 20) return { outcome: "Герой восстанавливает 1 хит. Проверьте состояния.", actions: [...clear, track("hp", 1)] };
      if (successes.value === 2) return { outcome: "Стабилизация", actions: [...clear,
        { kind: "condition", target, text: [actor.conditions, "Стабилен"].filter(Boolean).join(", ") }] };
      return { outcome: "Успех", actions: [track("death_successes", successes.value + 1)] };
    },
  };
}

// Автоматизация привязана к ключу встроенной системы. Пользовательская копия
// сохраняет её данные, но может менять смысл полей и порядок ходов.
const checks: Record<string, string> = {
  accusation: "Мудрость (Проницательность)", interrogation: "Мудрость (Проницательность)",
  blackmail: "Мудрость (Проницательность)", intrigue: "Мудрость (Проницательность)",
  trade: "Харизма (Убеждение)", audience: "Харизма (Убеждение)", tense_talk: "Харизма (Убеждение)",
  lie: "Харизма (Обман)", stealth: "Ловкость (Скрытность)", heist: "Ловкость (Скрытность)",
  stalking: "Мудрость (Восприятие)", surround: "Мудрость (Восприятие)", ambush: "Мудрость (Восприятие)",
  investigation: "Интеллект (Анализ)", clue: "Интеллект (Анализ)", puzzle: "Интеллект (Анализ)",
  secret_door: "Мудрость (Восприятие)", corpse: "Мудрость (Медицина)", wounded: "Мудрость (Медицина)",
  portal: "Интеллект (Магия)", magic: "Интеллект (Магия)", item: "Интеллект (Магия)",
  ritual: "Интеллект (Магия)", curse: "Интеллект (Магия)", summon: "Интеллект (Магия)",
  temple: "Интеллект (Религия)", cult: "Интеллект (Религия)", lore: "Интеллект (История)",
  hunt: "Мудрость (Выживание)", forest: "Мудрость (Выживание)", desert: "Мудрость (Выживание)",
};
const dnd5e = {
  suggestedCheck: (key: string) => checks[key],
  description: "Помощник собирает инициативу из речи, бросает её за NPC, распознаёт итог хитов и предлагает спасброски от смерти.",
  spokenTracks: [{ id: "hp", units: ["хит", "хита", "хитов", "хп", "hp"] }],
  turnCheck: deathSave,
  instructions: "D&D 5e. Инициатива собирается в чате. При начале боя назови только присутствующих участников и отметь внезапность. Не выдумывай результаты бросков. Ноль хитов у героя сам по себе не означает смерть. Для проверки уточни характеристику, навык и СЛ, если они известны.",
  initiative(card: CombatCard) {
    const sheet = readSheet(card.fields ?? {}, "dnd5e");
    if (typeof sheet.initiative === "number") return { bonus: Math.trunc(sheet.initiative), source: "лист" };
    if (typeof sheet.dex === "number") return { bonus: Math.floor((sheet.dex - 10) / 2), source: "Ловкость" };
    return { bonus: 0, source: "нет данных" };
  },
};
const universal = {
  suggestedCheck: undefined,
  spokenTracks: [],
  description: "Помощник предложит последствия действий и поможет вести журнал. Правила проверок задаёт мастер.",
  turnCheck: undefined,
  instructions: "Помогай с намерением, ценой риска и последствиями. Не вводи правила других систем, кубы или сложности без указания мастера.",
  initiative: undefined,
};
const custom = {
  suggestedCheck: undefined,
  spokenTracks: [],
  description: "Помощник использует выжимку, книги, проверки, шкалы и порядок ходов этой системы. Особые механики мастер ведёт вручную.",
  turnCheck: undefined,
  instructions: "Опирайся на выжимку, проверки и разделы правил этой системы. Не заимствуй механики из других игр.",
  initiative: undefined,
};

export function tableSystem(id?: string | null) {
  if (id === "dnd5e") return dnd5e;
  if (id === "universal" || !id) return universal;
  return custom;
}
