import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Volume2 } from "lucide-react";
import type { AudioTrack } from "@master-ai/shared";
import { Button, Slider } from "../../ui/Controls.js";
import { SoundLayer } from "./sound-layer.js";
import { AudioSearch, useAudioSearch } from "./AudioSearch.js";
import { TrackRow } from "../../ui/TrackRow.js";
import { duration, trackArtist, TrackList } from "./TrackList.js";

const volumeKey = "master-ai.sounds.volume";

export function useSounds() {
  const layer = useRef<SoundLayer>();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [volume, setVolume] = useState(() => {
    const value = Number(localStorage.getItem(volumeKey) ?? "0.5");
    return value >= 0 && value <= 1 ? value : 0.5;
  });

  useEffect(() => {
    const sounds = new SoundLayer(volume, setActive, setError);
    layer.current = sounds;
    return () => sounds.destroy();
  }, []);

  return { layer, active, volume, setVolume, error, setError, open, setOpen };
}

export function Sounds({ tracks, sounds, campaignId, onMusic }: {
  tracks: AudioTrack[]; sounds: ReturnType<typeof useSounds>; campaignId: string; onMusic: (track: AudioTrack) => void;
}) {
  const { layer, active, volume, setVolume, error, setError, open, setOpen } = sounds;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) section.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);

  const available = useMemo(() => tracks.filter((t) => t.kind !== "music" && t.source !== "youtube"), [tracks]);
  const search = useAudioSearch(tracks, { campaignId, active: open });
  const quick = available.filter((track) => track.kind === "ambient")
    .sort((a, b) => Number(active.includes(b.id)) - Number(active.includes(a.id))).slice(0, 3);

  function soundTitle(title: string) {
    return title.split("(", 1)[0].trim() || title;
  }

  function soundRow(track: AudioTrack) {
    const on = active.includes(track.id);
    const toggle = () => track.kind === "music" ? onMusic(track) : layer.current?.toggle(track);
    return <TrackRow key={track.id} title={track.title} shortTitle={soundTitle(track.title)}
      artist={trackArtist(track, true)} duration={duration(track)} reason={search.reasons.get(track.id)}
      playing={track.kind === "ambient" && on} stop pressed={track.kind === "ambient" ? on : undefined}
      onPlay={toggle} onChoose={toggle} actions={null} />;
  }

  function soundButton(track: AudioTrack) {
    const on = active.includes(track.id);
    return <Button key={track.id} variant="link" title={track.title} aria-label={track.title} aria-pressed={track.kind === "ambient" ? on : undefined}
      onClick={() => layer.current?.toggle(track)}>
      {on ? <Check size={14} /> : <Plus size={14} />}<span className="audio-sound-title">{soundTitle(track.title)}</span>
    </Button>;
  }
  return <section className="ui-stack" ref={section}>
    <div className="ui-between"><strong>Звуки окружения</strong>
      <Button variant="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Свернуть" : "Все звуки"}</Button>
    </div>
    {!open && <div className="audio-sounds">{quick.map(soundButton)}</div>}
    {open && <>
      <AudioSearch search={search} label="Поиск звука" autoFocus />
      <div className="ui-stack sound-list">
        {search.text.trim() ? <TrackList tracks={search.items} search={search}>{soundRow}</TrackList>
          : (["ambient", "effect"] as const).map((kind) => {
            const items = available.filter((t) => t.kind === kind);
            return items.length > 0 && <TrackList key={kind} tracks={items}
              heading={kind === "ambient" ? "Фон · до трёх одновременно" : "Эффекты · один раз"}>{soundRow}</TrackList>;
          })}
      </div>
    </>}
    {error && <span role="alert">{error}</span>}
    {!available.length && !search.text.trim() && <small>Добавьте фон или эффект на странице «Музыка».</small>}
    {(active.length > 0 || open) && <>
      <div className="ui-line"><Volume2 size={16} /><Slider label="Громкость звуков" value={volume} onChange={(value) => {
        layer.current?.setVolume(value);
        setVolume(value);
        localStorage.setItem(volumeKey, String(value));
      }} /><time>{Math.round(volume * 100)}%</time></div>
      <Button variant="link" disabled={!active.length} onClick={() => { layer.current?.stopAll(); setError(""); }}>Выключить все звуки</Button>
    </>}
  </section>;
}
