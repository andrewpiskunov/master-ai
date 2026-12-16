import { useRef, useState } from "react";
import { atLimit, clampTrack, type SystemTrack } from "@master-ai/shared";
import "./sheet.css";

type Values = { value: number | null; max: number | null };

export function TrackControl({ track, value, max, onChange, combat = false, editableMax = false }: Values & {
  track: SystemTrack;
  onChange: (next: Values) => void;
  combat?: boolean;
  editableMax?: boolean;
}) {
  const [empty, setEmpty] = useState(false);
  const beforeMaxEdit = useRef<number | null>(null);
  const change = (n: number | null) => onChange({ value: n === null ? null : clampTrack(n, max), max });
  const segmented = track.kind !== "number" && max !== null && max <= 999;
  const pct = max ? (value ?? 0) * 100 / max : 0;
  // Запас (хиты) по мере расхода желтеет и краснеет, заполняемая шкала цвета не меняет.
  const fill = track.direction === "up" ? "var(--accent)" : pct > 50 ? "#4ade80" : pct > 25 ? "#fbbf24" : "#f87171";
  const limit = value !== null && atLimit(track, { value, max });
  return (
    <div className="track-control" role="group" aria-label={track.name}>
      <div className="track-line" data-empty={!combat && value === null && max === null || undefined}>
        <span className="track-name">{track.name}</span>
        {!segmented ? (
          <input type="number" className="track-input" placeholder={combat ? undefined : "—"} aria-label={track.name} min={0} max={max ?? undefined}
            value={empty && !value ? "" : value ?? ""}
            onBlur={() => setEmpty(false)}
            onChange={(e) => {
              setEmpty(!e.target.value);
              change(e.target.value === "" && !combat ? null : Number(e.target.value));
            }} />
        ) : <span>{value ?? "—"}</span>}
        {editableMax ? <>
          <span className="track-divider">/</span>
          <input type="number" className="track-input" aria-label={`Максимум · ${track.name}`} min={1} placeholder="—"
            value={max ?? ""} onFocus={() => { beforeMaxEdit.current = value; }}
            onChange={(e) => {
              const next = Math.trunc(Number(e.target.value)) || null;
              if (next !== null && next < 1) return;
              // При наборе 20 промежуточная двойка не должна навсегда срезать 12 хитов.
              const original = beforeMaxEdit.current ?? value;
              onChange({ max: next, value: original === null ? null : clampTrack(original, next) });
            }} />
        </> : max !== null && <span>/ {max}</span>}
        {combat && !segmented && [-5, -1, 1].map((delta) => {
          const label = delta > 0 ? "+1" : "−" + Math.abs(delta);
          return <button type="button" className={delta > 0 ? "combat-heal" : "combat-dmg"} key={delta}
            aria-label={`${track.name} ${label}`} onClick={() => change((value ?? 0) + delta)}>{label}</button>;
        })}
        {!combat && segmented && value !== null && <button type="button" className="track-clear" aria-label={`Очистить · ${track.name}`} onClick={() => change(null)}>×</button>}
      </div>
      {segmented && <div className={`track-cells track-${track.kind}`}>
        {Array.from({ length: max }, (_, i) => <button key={i} type="button"
          aria-label={`${track.name} · ${track.kind === "clock" ? "деление" : "клетка"} ${i + 1}`}
          aria-pressed={i < (value ?? 0)} onClick={() => change(i + 1 === value ? i : i + 1)} />)}
      </div>}
      {combat && !segmented && max !== null && <span className="combat-hpbar">
        <span className="combat-hpbar-fill" style={{ width: `${pct}%`, background: fill }} />
      </span>}
      {limit && track.atLimit && <span className="track-limit">{track.atLimit}</span>}
    </div>
  );
}
