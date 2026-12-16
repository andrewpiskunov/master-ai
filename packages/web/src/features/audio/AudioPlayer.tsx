import { useEffect, useMemo, useRef, useState } from "react";
import { ListMusic, Pause, Play, Repeat, SkipForward, Sparkles, Volume2 } from "lucide-react";
import { pickAudio, type AudioLink, type AudioSuggestion, type AudioTrack, type Document } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { Crossfade } from "./crossfade.js";
import { TrackPicker } from "./TrackPicker.js";
import { audioError, clockTime } from "./track-info.js";
import "./audio.css";

const volumeKey = "master-ai.music.volume";
function savedVolume() {
  const value = Number(localStorage.getItem(volumeKey) ?? "0.5");
  return value >= 0 && value <= 1 ? value : 0.5;
}

export function AudioPlayer({ campaignId, sessionId, documents = [] }: {
  campaignId: string; sessionId: string; documents?: Pick<Document, "id" | "title">[];
}) {
  const first = useRef<HTMLAudioElement>(null);
  const second = useRef<HTMLAudioElement>(null);
  const player = useRef<Crossfade>();
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [links, setLinks] = useState<AudioLink[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [current, setCurrent] = useState<AudioTrack>();
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(savedVolume);
  const [repeat, setRepeat] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [picker, setPicker] = useState(false);
  const [suggestion, setSuggestion] = useState<AudioSuggestion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const available = useMemo(() => {
    const excluded = new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId));
    return tracks.filter((t) => !excluded.has(t.id));
  }, [tracks, links]);

  useEffect(() => {
    let active = true;
    const mixer = new Crossfade(first.current!, second.current!, savedVolume());
    player.current = mixer;
    Promise.all([audioApi.list(), audioApi.links(campaignId)]).then(([list, assigned]) => {
      if (!active) return;
      setTracks(list ?? []);
      setLinks(assigned ?? []);
    }).catch((e) => { if (active) setError(audioError(e)); });
    return () => {
      active = false;
      if (mixer.current.src) mixer.pause();
      player.current = undefined;
    };
  }, [campaignId]);

  function stop() {
    player.current?.pause();
    setPlaying(false);
  }

  function failed() {
    stop();
    setError("Не удалось воспроизвести трек. Проверьте файл или выберите другой.");
  }

  function play(track?: AudioTrack) {
    if (!player.current) return;
    if (track) {
      setTime(0);
      setDuration((track.durationMs ?? 0) / 1000);
      setCurrent(track);
      setHistory((prev) => [track.id, ...prev].slice(0, 5));
    }
    setPicker(false);
    setPlaying(true);
    setError("");
    void player.current.play(track ? audioApi.file(track.id) : undefined).catch(failed);
  }

  // Следующим ставим трек с той же сценой или настроением: после боевой темы не должна
  // включиться таверна. Если похожих нет, идём по списку.
  function next() {
    const { scenes = [], moods = [], energy } = current?.tags ?? {};
    const similar = available.filter((t) => t.id !== current?.id &&
      (t.tags.scenes.some((s) => scenes.includes(s)) || t.tags.moods.some((m) => moods.includes(m))));
    if (similar.length) return play(pickAudio({ scene: scenes[0], moods, energy: energy ?? undefined }, similar, links, history)[0].track);
    const index = available.findIndex((t) => t.id === current?.id);
    if (available.length) play(available[(index + 1) % available.length]);
  }

  async function suggest() {
    setBusy(true);
    setError("");
    try {
      setSuggestion(await audioApi.suggest(campaignId, sessionId, history));
      setPicker(true);
    } catch (e) {
      setError(audioError(e));
    } finally {
      setBusy(false);
    }
  }

  function sync(element: HTMLAudioElement) {
    if (element !== player.current?.current) return;
    setTime(element.currentTime);
    if (Number.isFinite(element.duration)) setDuration(element.duration);
  }

  return <section className="audio-player" aria-label="Музыка">
    {[first, second].map((ref, i) => <audio key={i} ref={ref} loop={repeat} preload="none"
      onTimeUpdate={(e) => sync(e.currentTarget)} onLoadedMetadata={(e) => sync(e.currentTarget)}
      onEnded={(e) => { if (player.current?.current === e.currentTarget) next(); }}
      onError={(e) => { if (player.current?.current === e.currentTarget) failed(); }} />)}
    <button className="btn-ghost" onClick={() => { setSuggestion(undefined); setPicker(true); }}><ListMusic size={16} /> Выбрать трек</button>
    <strong className="audio-name" title={current?.title}>{current?.title ?? (tracks.length ? "Музыка" : "Фонотека пуста")}</strong>
    <button aria-label={playing ? "Пауза" : "Воспроизвести"} disabled={!current && !available.length}
      onClick={() => playing ? stop() : current ? play() : next()}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
    <button aria-label="Следующий трек" disabled={!available.length} className="btn-ghost" onClick={next}><SkipForward size={15} /></button>
    <button aria-label="Повтор" aria-pressed={repeat} className="btn-ghost" onClick={() => setRepeat(!repeat)}><Repeat size={15} /></button>
    <span className="muted">{clockTime(time)}</span>
    <input type="range" aria-label="Перемотка" disabled={!duration} min={0} max={duration} step="any" value={Math.min(time, duration)}
      onChange={(e) => {
        const element = player.current?.current;
        if (element) element.currentTime = e.target.valueAsNumber;
        setTime(e.target.valueAsNumber);
      }} />
    <span className="muted">{clockTime(duration)}</span>
    <Volume2 size={16} />
    <input type="range" aria-label="Громкость" min={0} max={1} step={0.01} value={volume} onChange={(e) => {
      const value = e.target.valueAsNumber;
      player.current?.setVolume(value);
      setVolume(value);
      localStorage.setItem(volumeKey, String(value));
    }} />
    <button className="btn-ghost" disabled={busy || !available.length} onClick={suggest}><Sparkles size={14} /> {busy ? "Подбираю…" : "Подобрать под сцену"}</button>
    {error && <span role="alert">{error}</span>}
    {picker && <TrackPicker {...{ tracks, links, documents, campaignId, history, suggestion, current }}
      onLinks={setLinks} onPlay={play} onClose={() => setPicker(false)} />}
  </section>;
}
