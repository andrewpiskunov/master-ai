import type { LiveMoment, LiveScene } from "@master-ai/shared";

export type MusicControl = {
  enabled: boolean;
  voiceActive: boolean;
  saving: boolean;
  resume?: LiveScene;
  // Недавняя сцена: после перезагрузки страницы музыка продолжается с неё.
  last?: LiveScene;
  heard?: { id: string; text: string; details?: LiveScene["details"] };
  arrival?: { id: string; documents: string[] };
  toggle(): void;
};

// Мастерская сессии передаёт распознанную сцену. Плеер сверяет её с
// фонотекой, связями кампании и историей воспроизведения.
type Listener = (scene: LiveScene, moment?: LiveMoment | null, source?: "table" | "manual") => void;
type Preview = (scene: LiveScene, moment: LiveMoment) => (() => void) | undefined;
let listener: Listener | null = null;
let predict: Preview | undefined;
let onSpeech: ((speaking: boolean) => void) | null = null;

export const musicScene = {
  // Анализ речи, начатый до ручного выбора или смены сессии, больше не управляет плеером.
  revision: 0,
  invalidate() { this.revision++; },
  connect(next: Listener, preview?: Preview) {
    listener = next;
    predict = preview;
    return () => { if (listener === next) { listener = null; predict = undefined; } };
  },
  preview: ((...args) => predict?.(...args)) as Preview,
  send: ((...args) => listener?.(...args)) as Listener,
  // Кто-то за столом говорит: плеер может приглушить музыку.
  connectSpeech(next: (speaking: boolean) => void) {
    onSpeech = next;
    return () => { if (onSpeech === next) onSpeech = null; };
  },
  speech: (speaking: boolean) => onSpeech?.(speaking),
};
