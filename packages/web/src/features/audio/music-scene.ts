import type { LiveMoment, LiveScene } from "@master-ai/shared";

export type MusicControl = {
  enabled: boolean;
  voiceActive: boolean;
  saving: boolean;
  toggle(): void;
};

// Голосовой режим передаёт сюда сцену после каждого анализа, а открытый плеер решает,
// менять ли трек: у него есть фонотека, связи кампании и история.
type Listener = (scene: LiveScene, moment?: LiveMoment | null) => void;
let listener: Listener | null = null;
let onSpeech: ((speaking: boolean) => void) | null = null;

export const musicScene = {
  // Анализ речи, начатый до ручного выбора или смены сессии, больше не управляет плеером.
  revision: 0,
  invalidate() { this.revision++; },
  connect(next: Listener) {
    listener = next;
    return () => { if (listener === next) listener = null; };
  },
  send: ((scene, moment) => listener?.(scene, moment)) as Listener,
  // Кто-то за столом говорит: плеер может приглушить музыку.
  connectSpeech(next: (speaking: boolean) => void) {
    onSpeech = next;
    return () => { if (onSpeech === next) onSpeech = null; };
  },
  speech: (speaking: boolean) => onSpeech?.(speaking),
};
