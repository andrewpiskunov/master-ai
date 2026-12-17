import { useState, type ReactNode } from "react";
import type { AppliedChange } from "../live/TablePlanPanel.js";
import { SuggestionCard, type Table } from "./SuggestionCard.js";
import { SuggestionTray, type Helper } from "./SuggestionTray.js";
import { combatState, visible } from "./suggestion-text.js";
import type { Suggestions } from "./useSuggestions.js";
import "./suggestions.css";

export type FeedItem = { id: string; at: string; node: ReactNode };

// Карточки встают в ленту игры на своё место по времени, а нерешённые
// дополнительно собираются над полем ввода.
export function useSuggestionFeed(suggestions: Suggestions, table: Table, helper: Helper | null | undefined, claimed: string[]) {
  const [undo, setUndo] = useState<Record<string, AppliedChange>>({});
  const items = suggestions.items.filter((item) => undo[item.id] || visible(item, suggestions.touched, table.combat) &&
    // Тот же итог боя мастер уже видел по своим словам за столом.
    !(item.data.kind === "combat" && item.status === "new" && combatState(item, table.combat) === "ready" &&
      item.data.actions.every((action) => claimed.includes(JSON.stringify(action)))));
  const feed: FeedItem[] = items.map((item) => ({ id: item.id, at: item.at, node: <SuggestionCard key={item.id} item={item}
    suggestions={suggestions} table={table} undo={undo[item.id]}
    applied={(change) => setUndo(({ [item.id]: _, ...rest }) => change ? { ...rest, [item.id]: change } : rest)} /> }));
  return { feed, tray: <SuggestionTray items={items} all={suggestions.items} combat={table.combat} helper={helper} /> };
}
