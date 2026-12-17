import type { ReactNode } from "react";
import { Pause, Play, Square } from "lucide-react";
import { IconButton, Row } from "./Controls.js";
import "./TrackRow.css";

export function TrackRow({ title, shortTitle, pressed, artist, duration, reason, meta, actions, selection, playing, onPlay, onChoose, current, stop, note, chooseTitle }: {
  title: string; shortTitle?: string; pressed?: boolean; artist?: string | null; duration?: string; reason?: string; meta?: ReactNode; actions: ReactNode;
  selection?: ReactNode; playing?: boolean; onPlay: () => void; onChoose?: () => void; current?: boolean; stop?: boolean;
  note?: ReactNode; chooseTitle?: string;
}) {
  const name = <>
    <strong title={title}>{shortTitle ?? title}</strong>
    {artist && <small title={artist}>{artist}</small>}
    {reason && <small className="tune-reason" title={reason}>{reason}</small>}
    {note && <small className="tune-note">{note}</small>}
  </>;
  const label = playing ? stop ? "Остановить " : "Пауза · " : "Слушать ";
  return <Row role="listitem" className={`tune ${meta ? "tune-library" : "tune-picker"}${selection ? " tune-select" : ""}${current ? " current" : ""}`}>
    {selection}
    <IconButton className={"tune-play" + (playing ? " playing" : "")} label={label + title} onClick={onPlay}>
      {playing ? stop ? <Square size={14} /> : <Pause size={16} /> : <Play size={16} />}
    </IconButton>
    {onChoose ? <button className="ui-col tune-name" type="button" title={chooseTitle} aria-label={shortTitle ? title : undefined} aria-pressed={pressed} onClick={onChoose}>{name}</button>
      : <div className="ui-col tune-name">{name}</div>}
    {meta && <div className="ui-col tune-meta">{meta}</div>}
    {duration !== undefined && <time>{duration}</time>}
    {actions && <div className="ui-line tune-actions">{actions}</div>}
  </Row>;
}
