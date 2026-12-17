import type { LiveSettings, SuggestionGroup } from "../schemas/live.js";
import type { Suggestion, SuggestionKind } from "../schemas/suggestions.js";

export const suggestionGroups: Record<SuggestionGroup, string> = {
  combat: "Бой", check: "Проверки", card: "Карточки", idea: "Варианты развития",
  music: "Музыка", image: "Иллюстрации", note: "Записи в журнал",
};

const groups: Record<SuggestionKind, SuggestionGroup> = {
  combat: "combat", encounter: "combat", check: "check", idea: "idea", entity: "card", card: "card", pin: "card",
  music: "music", image: "image", note: "note",
};
export const suggestionGroup = (kind: SuggestionKind) => groups[kind];

export type SuggestionMode = "auto" | "ask" | "off";

// «Делать сразу» есть только там, где действие легко отменить или оно ограничено по частоте.
const autoKeys = { music: "music", image: "autoImages", card: "autoCards", note: "journal" } as const;
export const canAutomate = (group: SuggestionGroup): group is keyof typeof autoKeys => group in autoKeys;

export function suggestionMode(settings: LiveSettings, group: SuggestionGroup): SuggestionMode {
  if (canAutomate(group) && settings[autoKeys[group]]) return "auto";
  return settings.mute?.includes(group) ? "off" : "ask";
}

// Без подсказок остаётся только то, что выполняется само.
export function activeMode(settings: LiveSettings, group: SuggestionGroup): SuggestionMode {
  const mode = suggestionMode(settings, group);
  return mode === "ask" && !settings.hints ? "off" : mode;
}

export function withSuggestionMode(settings: LiveSettings, group: SuggestionGroup, mode: SuggestionMode): LiveSettings {
  const mute = (settings.mute ?? []).filter((g) => g !== group);
  if (mode === "off") mute.push(group);
  return { ...settings, mute, ...(canAutomate(group) && { [autoKeys[group]]: mode === "auto" }) };
}

// Какую долю предложений мастер принимает. Выполненное без вопроса сюда не входит.
export function suggestionStats(items: Suggestion[]) {
  const stats = new Map<SuggestionGroup, { accepted: number; dismissed: number; waiting: number }>();
  for (const { data, status, result } of items) {
    if (status === "expired" || result.auto) continue;
    const group = groups[data.kind];
    const row = stats.get(group) ?? { accepted: 0, dismissed: 0, waiting: 0 };
    if (status === "accepted") row.accepted++;
    else if (status === "dismissed") row.dismissed++;
    else row.waiting++;
    stats.set(group, row);
  }
  return stats;
}
