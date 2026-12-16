import { useState, useSyncExternalStore } from "react";
import { Slider } from "../../ui/Controls.js";
import { clockTime } from "./track-info.js";

// Часы хранят позицию и при закрытом плеере. На тики подписана только перемотка.
export function usePlaybackClock() {
  const [clock] = useState(() => {
    let position = { time: 0, duration: 0 };
    const listeners = new Set<() => void>();
    return {
      get: () => position,
      subscribe(fn: () => void) {
        listeners.add(fn);
        return () => { listeners.delete(fn); };
      },
      update(time: number, duration: number) {
        position = { time, duration: Number.isFinite(duration) ? duration : position.duration };
        listeners.forEach((fn) => fn());
      },
    };
  });
  return clock;
}

export function PlaybackTime({ clock, seek }: { clock: ReturnType<typeof usePlaybackClock>; seek(seconds: number): void }) {
  const { time, duration } = useSyncExternalStore(clock.subscribe, clock.get);
  return <div className="ui-line">
    <time>{clockTime(time)}</time>
    <Slider label="Перемотка" value={time} max={duration} step="any" onChange={(v) => { seek(v); clock.update(v, duration); }} />
    <time>{clockTime(duration)}</time>
  </div>;
}
