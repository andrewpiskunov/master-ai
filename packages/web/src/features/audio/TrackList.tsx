import { useCallback, useRef, useState, type ReactNode } from "react";
import { Pause, Play, Volume2, X } from "lucide-react";
import type { AudioTrack } from "@master-ai/shared";
import { Button, EmptyState, ErrorMessage, IconButton } from "../../ui/Controls.js";
import { TrackRow } from "../../ui/TrackRow.js";
import { audioApi } from "../../api/audio.js";
import { PlaybackTime, usePlaybackClock } from "./PlaybackTime.js";
import { YouTubePreview } from "./YouTubePreview.js";
import { clockTime, kindNames } from "./track-info.js";
import type { Search } from "./AudioSearch.js";
import "./library.css";

export function trackArtist(track: AudioTrack, showKind = track.kind !== "music") {
  return [track.artist, track.album, track.source === "youtube" && "YouTube", showKind && kindNames[track.kind]]
    .filter(Boolean).join(" · ");
}

export function duration(track: AudioTrack) {
  return track.durationMs ? clockTime(track.durationMs / 1000) : "—";
}

export function TrackList({ tracks, search, heading, tools, top, children, more, empty, offset = 0 }: {
  tracks: AudioTrack[]; search?: Search; heading?: ReactNode; tools?: ReactNode; top?: { title: string; count: number };
  children: (track: AudioTrack, index: number) => ReactNode; more?: () => void; empty?: ReactNode; offset?: number;
}) {
  const header = (title: ReactNode) => <div className="ui-between track-heading"><h2>{title}</h2>{tools}</div>;
  if (!tracks.length) return <div className="ui-stack">
    {tools && header(heading)}
    <div className="ui-panel">{empty ?? <EmptyState>Добавьте треки в фонотеку.</EmptyState>}</div>
  </div>;
  const similar = search?.text.trim() && search.headingId ? search.items.findIndex((t) => t.id === search.headingId) : -1;
  const split = similar >= 0 ? Math.max(0, similar - offset) : top?.count || tracks.length;
  const group = (title: ReactNode, list: AudioTrack[], start: number, hint?: string) => !!list.length && <section className="ui-stack">
    {hint && <small>{hint}</small>}
    {tools && !start ? header(title) : title && <h2>{title}</h2>}
    <div className="ui-panel" role="list">{list.map((track, i) => children(track, i + start))}</div>
  </section>;
  return <div className="ui-stack audio-groups">
    {group(top?.count ? top.title : heading, tracks.slice(0, split), 0)}
    {group(similar >= 0 ? "Самые похожие" : "Остальные треки", tracks.slice(split), split,
      similar === 0 && !offset ? "Точных совпадений нет." : undefined)}
    {more && <Button onClick={more}>Показать ещё</Button>}
  </div>;
}

export function usePreview() {
  const [track, setTrack] = useState<AudioTrack>();
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const clock = usePlaybackClock();
  const close = useCallback(() => { setTrack(undefined); setError(""); }, []);
  const fail = useCallback((message: string) => { setTrack(undefined); setError(message); }, []);

  const start = useCallback((next: AudioTrack) => {
    setError("");
    clock.update(0, 0);
    setTrack(next);
    setPaused(false);
  }, [clock]);

  function listen(next: AudioTrack) {
    if (track?.id !== next.id) start(next);
    else if (next.source === "youtube") close();
    else if (paused || audio.current?.paused) void audio.current?.play().catch(() => fail("Не удалось продолжить. Откройте трек заново."));
    else audio.current?.pause();
  }

  function updateTime() {
    const file = audio.current;
    if (file) clock.update(file.currentTime, file.duration);
  }

  const bar = error ? <div className="audio-preview">
    <div className="ui-line preview-inner">
      <ErrorMessage>{error}</ErrorMessage>
      <IconButton label="Закрыть ошибку прослушивания" onClick={close}><X size={16} /></IconButton>
    </div>
  </div> : track && (
    <div className="audio-preview" key={track.id} role="group" aria-label="Прослушивание трека">
      <div className="ui-line preview-inner">
        {track.source === "youtube"
          ? <YouTubePreview id={track.externalId!} onError={fail} onEnded={close} />
          : <>
            <audio ref={audio} aria-label="Прослушивание" autoPlay src={audioApi.file(track.id)}
              onCanPlay={(e) => setPaused(e.currentTarget.paused)}
              onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onEnded={close}
              onTimeUpdate={updateTime} onLoadedMetadata={updateTime}
              onError={() => fail("Не удалось воспроизвести трек. Проверьте файл и поддержку формата в браузере.")} />
            <IconButton label={paused ? "Продолжить" : "Приостановить"} onClick={() => listen(track)}>
              {paused ? <Play size={16} /> : <Pause size={16} />}
            </IconButton>
          </>}
        <strong title={track.title}>{track.title}</strong>
        {track.source !== "youtube" && <>
          <div className="ui-line preview-time">
            <PlaybackTime clock={clock} seek={(seconds) => { if (audio.current) audio.current.currentTime = seconds; }} />
          </div>
          <div className="ui-line preview-volume">
            <Volume2 size={16} />
            <input aria-label="Громкость прослушивания" type="range" min={0} max={1} step={0.01} defaultValue={1}
              onChange={(e) => { if (audio.current) audio.current.volume = e.target.valueAsNumber; }} />
          </div>
        </>}
        <IconButton label="Закрыть прослушивание" onClick={close}><X size={16} /></IconButton>
      </div>
    </div>
  );
  return { track, close, start, listen, bar, playing: paused ? undefined : track?.id };
}

export function PreviewRow({ track, preview, reason, children }: {
  track: AudioTrack; preview: ReturnType<typeof usePreview>; reason?: string; children: ReactNode;
}) {
  return <TrackRow title={track.title} artist={trackArtist(track)} duration={duration(track)} reason={reason}
    playing={preview.playing === track.id} stop={track.source === "youtube"}
    onPlay={() => preview.listen(track)} actions={children} />;
}
