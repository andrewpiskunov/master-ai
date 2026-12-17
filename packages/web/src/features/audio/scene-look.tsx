import { Beer, Building2, Castle, Compass, Crown, EyeOff, Flame, Footprints, MessagesSquare, Moon, Swords, Wind,
  type LucideIcon } from "lucide-react";
import { AUDIO_SCENES, type AudioScene } from "@master-ai/shared";

// Цвет и значок повторяются у кнопки сцены, заголовка группы и трека.
const looks: Record<AudioScene, [LucideIcon, string]> = {
  combat: [Swords, "#ff8f8f"], chase: [Wind, "#ffb070"], travel: [Footprints, "#9ad47a"], tavern: [Beer, "#f4c15d"],
  city: [Building2, "#8fb8ff"], exploration: [Compass, "#6fd6c8"], dungeon: [Castle, "#b6a9d6"], stealth: [EyeOff, "#93a3bd"],
  ritual: [Flame, "#d69bff"], dialogue: [MessagesSquare, "#7fd0ff"], rest: [Moon, "#a9b7ff"], finale: [Crown, "#ffd76e"],
};

export const sceneNames = Object.keys(AUDIO_SCENES) as AudioScene[];

export function SceneIcon({ scene, size = 16 }: { scene: AudioScene; size?: number }) {
  const [Icon, color] = looks[scene];
  return <Icon size={size} color={color} aria-hidden />;
}
