import { BookOpen, Dices, Image, Lightbulb, MapPin, Music2, Package, Pin, Shield, Swords, Users, UserPlus, Film, type LucideIcon } from "lucide-react";
import { AUDIO_SCENES, combatChanges, type CombatState, type NewEntityType, type Suggestion } from "@master-ai/shared";
import { isOpen } from "./useSuggestions.js";

const entities: Record<NewEntityType, { title: string; picture: string; icon: LucideIcon }> = {
  npc: { title: "Новый персонаж", picture: "портретом", icon: UserPlus },
  location: { title: "Новое место", picture: "картинкой", icon: MapPin },
  item: { title: "Новый предмет", picture: "картинкой", icon: Package },
  faction: { title: "Новая группа", picture: "символом", icon: Shield },
  scene: { title: "Новая сцена", picture: "картинкой", icon: Film },
};
export const entityLook = (type: NewEntityType) => entities[type];

export function describe({ data }: Suggestion): { icon: LucideIcon; kind: string; title: string } {
  switch (data.kind) {
    case "combat": return { icon: Swords, kind: "Изменения боя", title: data.changes[0] };
    case "encounter": return { icon: Users, kind: "Состав встречи", title: data.names.join(", ") };
    case "entity": return { icon: entities[data.type].icon, kind: entities[data.type].title, title: data.title };
    case "card": return { icon: BookOpen, kind: "Дополнить карточку", title: data.title };
    case "pin": return { icon: Pin, kind: "Закрепить", title: data.title };
    case "check": return { icon: Dices, kind: "Проверка", title: data.hint.title };
    case "music": return { icon: Music2, kind: "Музыка", title: AUDIO_SCENES[data.scene] };
    case "image": return { icon: Image, kind: "Иллюстрация", title: data.text };
    case "idea": return { icon: Lightbulb, kind: "Ход игры", title: data.title };
    case "note": return { icon: BookOpen, kind: "В журнал", title: data.items.map((item) => item.title).join(" · ") };
  }
}

// Бой — единственное, что устаревает. Сравниваем обещанное мастеру с тем, что получится сейчас.
export function combatState(item: Suggestion, combat?: CombatState): "ready" | "done" | "stale" {
  if (item.data.kind !== "combat") return "ready";
  if (!combat?.combatants.length) return "stale";
  const { changes } = combatChanges(combat, item.data.actions);
  if (!changes.length) return "done";
  return changes.slice(0, 12).join("\n") === item.data.changes.join("\n") ? "ready" : "stale";
}

const minute = 60_000;
const lifetime: Partial<Record<Suggestion["data"]["kind"], number>> = { check: 5 * minute, idea: 15 * minute };

// Панель над вводом напоминает о том, что ещё уместно. В ленте предложение остаётся в любом случае.
export function awaits(item: Suggestion, now: number, combat?: CombatState) {
  return item.status === "new" && now - Date.parse(item.at) < (lifetime[item.data.kind] ?? Infinity) && combatState(item, combat) === "ready";
}

// Что показывать в ленте после решения. Факты и автоматическую музыку видно и без карточки.
export function visible(item: Suggestion, touched: string[], combat?: CombatState) {
  if (isOpen(item)) return combatState(item, combat) !== "done";
  if (item.status === "accepted") return item.data.kind !== "note" && !(item.data.kind === "music" && item.result.auto);
  return item.status === "dismissed" && touched.includes(item.id);
}
