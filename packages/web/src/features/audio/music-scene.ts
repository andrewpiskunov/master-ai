import type { LiveMoment, LiveScene } from "@master-ai/shared";

// Голосовой режим передаёт сюда сцену после каждого анализа, а открытый плеер решает,
// менять ли трек: у него есть фонотека, связи кампании и история.
type Listener = (scene: LiveScene, moment?: LiveMoment | null) => void;
let listener: Listener | null = null;

export const musicScene = {
  connect(next: Listener) {
    listener = next;
    return () => { if (listener === next) listener = null; };
  },
  send: ((scene, moment) => listener?.(scene, moment)) as Listener,
};
