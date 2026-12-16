import { forwardRef, useImperativeHandle, useState } from "react";
import { clockTime } from "./track-info.js";

export type PlaybackClock = { update(seconds: number, duration: number): void };

// Частые обновления времени не должны перерисовывать фонотеку и кнопки звуков.
export const PlaybackTime = forwardRef<PlaybackClock, { seek(seconds: number): void }>(({ seek }, ref) => {
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  useImperativeHandle(ref, () => ({
    update(seconds, length) {
      setTime(seconds);
      if (Number.isFinite(length)) setDuration(length);
    },
  }), []);
  return <>
    <span className="muted">{clockTime(time)}</span>
    <input type="range" aria-label="Перемотка" disabled={!duration} min={0} max={duration} step="any" value={Math.min(time, duration)}
      onChange={(e) => {
        seek(e.target.valueAsNumber);
        setTime(e.target.valueAsNumber);
      }} />
    <span className="muted">{clockTime(duration)}</span>
  </>;
});
