import { useEffect, useMemo, useRef, useState } from "react";
import { ListMusic, Pause, Play, Repeat, SkipForward, Sparkles, Volume2 } from "lucide-react";
import { autoMusic, pickAudio, type AudioLink, type AudioSuggestion, type AudioTrack, type AutoMusicState, type Document, type LiveMoment, type LiveScene } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { MusicPlayer } from "./music-player.js";
import { musicScene } from "./music-scene.js";
import { Sounds } from "./Sounds.js";
import { TrackPicker } from "./TrackPicker.js";
import { audioError, clockTime } from "./track-info.js";
import "./audio.css";

// manual — трек включил или остановил мастер, auto — голосовой режим или переход к следующему.
type StartedBy = "manual" | "auto" | null;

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
  const video = useRef<HTMLDivElement>(null);
  const player = useRef<MusicPlayer>();
  const failed = useRef(new Set<string>());
  const selected = useRef<AudioTrack>();
  const advance = useRef<(error?: string) => void>();
  const auto = useRef<AutoMusicState>();
  const onScene = useRef<(scene: LiveScene, moment?: LiveMoment | null) => void>();
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [links, setLinks] = useState<AudioLink[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [current, setCurrent] = useState<AudioTrack>();
  const [playing, setPlaying] = useState(false);
  const [startedBy, setStartedBy] = useState<StartedBy>(null);
  const [reason, setReason] = useState("");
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
    return tracks.filter((t) => t.kind === "music" && !excluded.has(t.id));
  }, [tracks, links]);

  useEffect(() => {
    let active = true;
    const mixer = new MusicPlayer(first.current!, second.current!, video.current!, savedVolume(), {
      state: setPlaying,
      time: (time, duration) => { setTime(time); setDuration(duration); },
      error: (message) => advance.current?.(message),
      ended: () => advance.current?.(),
      blocked: () => setError("Браузер запретил автозапуск. Нажмите «Воспроизвести»."),
    });
    player.current = mixer;
    Promise.all([audioApi.list(), audioApi.links(campaignId)]).then(([list, assigned]) => {
      if (!active) return;
      setTracks(list ?? []);
      setLinks(assigned ?? []);
    }).catch((e) => { if (active) setError(audioError(e)); });
    return () => {
      active = false;
      mixer.destroy();
      player.current = undefined;
    };
  }, [campaignId]);

  function stop() {
    player.current?.pause();
    setPlaying(false);
  }

  // Паузу мастера автоматика не снимает.
  function pause() {
    stop();
    setStartedBy("manual");
  }

  function play(track: AudioTrack, resume = false, recovering = false, by: StartedBy = "manual", why = "") {
    if (!player.current || track.kind !== "music") return;
    if (!recovering) {
      failed.current.clear();
      setError("");
    }
    if (!resume) {
      setTime(0);
      setDuration((track.durationMs ?? 0) / 1000);
      selected.current = track;
      setCurrent(track);
      setStartedBy(by);
      setReason(why);
      setHistory((prev) => [track.id, ...prev].slice(0, 5));
    }
    setPicker(false);
    setPlaying(true);
    player.current.play(track, resume);
  }

  // Следующим ставим трек с той же сценой или настроением: после боевой темы не должна
  // включиться таверна. Если похожих нет, идём по списку.
  function next(recovering = false, by: StartedBy = "manual") {
    const from = selected.current;
    const { scenes = [], moods = [], energy } = from?.tags ?? {};
    const index = available.findIndex((t) => t.id === from?.id);
    const ordered = [...available.slice(index + 1), ...available.slice(0, index + 1)];
    const candidates = recovering ? ordered.filter((t) => !failed.current.has(t.id)) : ordered;
    if (!candidates.length) return stop();
    const similar = candidates.filter((t) => t.id !== from?.id &&
      (t.tags.scenes.some((s) => scenes.includes(s)) || t.tags.moods.some((m) => moods.includes(m))));
    const track = similar.length ? pickAudio({ scene: scenes[0], moods, energy: energy ?? undefined }, similar, links, history)[0].track
      : candidates[0];
    play(track, false, recovering, by);
  }

  onScene.current = (scene, moment) => {
    const decision = autoMusic({
      state: auto.current, now: Date.now(), scene, moment, tracks, links, history,
      player: { trackId: current?.id ?? null, playing, startedBy },
    });
    auto.current = decision.state;
    if (decision.action === "keep") return;
    const track = tracks.find((t) => t.id === decision.trackId);
    const card = documents.find((d) => d.id === decision.documentId);
    if (track) play(track, false, false, "auto", card ? `тема «${card.title}»` : `по сцене: ${decision.reason}`);
  };
  useEffect(() => musicScene.connect((scene, moment) => onScene.current?.(scene, moment)), []);

  advance.current = (message) => {
    const track = selected.current;
    if (message && track) {
      failed.current.add(track.id);
      setError(message);
      next(true, "auto");
    } else if (repeat && track) {
      player.current?.seek(0);
      play(track, true);
    } else next(false, "auto");
  };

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
    if (!player.current?.isCurrent(element)) return;
    setTime(element.currentTime);
    if (Number.isFinite(element.duration)) setDuration(element.duration);
  }

  return <section className="audio-player" aria-label="Музыка">
    <div className="audio-video" ref={video} />
    <div className="audio-controls">
      {[first, second].map((ref, i) => <audio key={i} ref={ref} loop={repeat} preload="none"
        onTimeUpdate={(e) => sync(e.currentTarget)} onLoadedMetadata={(e) => sync(e.currentTarget)}
        onEnded={(e) => { if (player.current?.isCurrent(e.currentTarget)) advance.current?.(); }}
        onError={(e) => { if (player.current?.isCurrent(e.currentTarget)) player.current.fileError(); }} />)}
      <button className="btn-ghost" onClick={() => { setSuggestion(undefined); setPicker(true); }}><ListMusic size={16} /> Выбрать трек</button>
      <strong className="audio-name" title={current && [current.title, reason && `выбрано само, ${reason}`].filter(Boolean).join(" · ")}>{current?.title ?? (available.length ? "Музыка" : "Нет музыки")}</strong>
      <button aria-label={playing ? "Пауза" : "Воспроизвести"} disabled={!current && !available.length}
        onClick={() => playing ? pause() : current ? play(current, true) : next()}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
      <button aria-label="Следующий трек" disabled={!available.length} className="btn-ghost" onClick={() => next()}><SkipForward size={15} /></button>
      <button aria-label="Повтор" aria-pressed={repeat} className="btn-ghost" onClick={() => setRepeat(!repeat)}><Repeat size={15} /></button>
      <span className="muted">{clockTime(time)}</span>
      <input type="range" aria-label="Перемотка" disabled={!duration} min={0} max={duration} step="any" value={Math.min(time, duration)}
        onChange={(e) => {
          player.current?.seek(e.target.valueAsNumber);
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
      <Sounds tracks={tracks} />
      {error && <span role="alert">{error}</span>}
    </div>
    {picker && <TrackPicker {...{ tracks, links, documents, campaignId, history, suggestion, current }}
      onLinks={setLinks} onPlay={play} onClose={() => setPicker(false)} />}
  </section>;
}
