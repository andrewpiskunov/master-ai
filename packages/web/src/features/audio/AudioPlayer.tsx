import { useEffect, useMemo, useRef, useState } from "react";
import { ListMusic, Pause, Play, Repeat, SkipForward, Sparkles, Volume2 } from "lucide-react";
import { automaticTracks, autoMusic, musicStarted, pickAudio, type AudioLink, type AudioSuggestion, type AudioTrack, type AutoMusicState, type Document, type LiveMoment, type LiveScene } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { MusicPlayer } from "./music-player.js";
import { musicScene } from "./music-scene.js";
import { PlaybackTime, type PlaybackClock } from "./PlaybackTime.js";
import { QuietControls } from "./QuietControls.js";
import { SessionButtons } from "./SessionSounds.js";
import { Sounds, useSounds } from "./Sounds.js";
import { TrackPicker } from "./TrackPicker.js";
import { audioError } from "./track-info.js";
import "./audio.css";

const volumeKey = "master-ai.music.volume";
function savedVolume() {
  const value = Number(localStorage.getItem(volumeKey) ?? "0.5");
  return value >= 0 && value <= 1 ? value : 0.5;
}

export function AudioPlayer({ campaignId, sessionId, documents = [], playerView = false }: {
  campaignId: string; sessionId: string; documents?: (Pick<Document, "id" | "title"> & { type?: string })[]; playerView?: boolean;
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
  const paused = useRef(false);
  const clock = useRef<PlaybackClock>(null);
  const sounds = useSounds();
  const [reason, setReason] = useState("");
  const [volume, setVolume] = useState(savedVolume);
  const [repeat, setRepeat] = useState(false);
  const [picker, setPicker] = useState(false);
  const [suggestion, setSuggestion] = useState<AudioSuggestion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const visible = useMemo(() => {
    const excluded = new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId));
    return tracks.filter((t) => !excluded.has(t.id));
  }, [tracks, links]);
  const available = useMemo(() => visible.filter((t) => t.kind === "music"), [visible]);
  const musicLinks = useMemo(() => {
    const sessions = new Set([sessionId, ...documents.filter((d) => d.type === "session").map((d) => d.id)]);
    return links.filter((l) => !l.documentId || !sessions.has(l.documentId));
  }, [links, documents, sessionId]);

  useEffect(() => {
    auto.current = undefined;
    setSuggestion(undefined);
    setPicker(false);
  }, [sessionId]);

  useEffect(() => {
    let active = true;
    const mixer = new MusicPlayer(first.current!, second.current!, video.current!, savedVolume(), {
      state: (active) => {
        paused.current = !active;
        setPlaying(active);
      },
      time: (time, duration) => clock.current?.update(time, duration),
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

  function pause() {
    paused.current = true;
    player.current?.pause();
    setPlaying(false);
  }

  function play(track: AudioTrack, { resume = false, recovering = false, source = "manual", why = "" }: {
    resume?: boolean; recovering?: boolean; source?: "manual" | "auto" | "scene"; why?: string;
  } = {}) {
    if (!player.current || track.kind !== "music" || (source !== "manual" && paused.current)) return;
    paused.current = false;
    if (!recovering) {
      failed.current.clear();
      setError("");
    }
    if (!resume) {
      if (source !== "scene") {
        const same = source === "auto" && track.id === selected.current?.id;
        auto.current = musicStarted(auto.current, Date.now(), track.id, musicLinks, same ? "repeat" : source);
      }
      clock.current?.update(0, (track.durationMs ?? 0) / 1000);
      selected.current = track;
      setCurrent(track);
      setReason(why);
      setHistory((prev) => [track.id, ...prev].slice(0, 5));
    }
    setPicker(false);
    setPlaying(true);
    player.current.play(track, resume);
  }

  function next(automatic = false, recovering = false) {
    const from = selected.current;
    const { scenes = [], moods = [], energy } = from?.tags ?? {};
    const index = available.findIndex((t) => t.id === from?.id);
    const ordered = [...available.slice(index + 1), ...available.slice(0, index + 1)];
    const candidates = automatic ? automaticTracks(ordered, musicLinks, auto.current, Date.now())
      .filter((t) => !recovering || !failed.current.has(t.id)) : ordered;
    if (!candidates.length) {
      player.current?.destroy();
      setPlaying(false);
      return;
    }
    const similar = candidates.filter((t) => t.id !== from?.id &&
      (t.tags.scenes.some((s) => scenes.includes(s)) || t.tags.moods.some((m) => moods.includes(m))));
    const track = similar.length ? pickAudio({ scene: scenes[0], moods, energy: energy ?? undefined,
      documents: auto.current?.documents }, similar, musicLinks, history)[0].track : candidates[0];
    play(track, { source: automatic ? "auto" : "manual", recovering });
  }

  onScene.current = (scene, moment) => {
    const decision = autoMusic({
      state: auto.current, now: Date.now(), scene, moment, tracks, links: musicLinks, history,
      locations: documents.filter((d) => d.type === "location").map((d) => d.id),
      player: { trackId: selected.current?.id ?? null, playing, paused: paused.current },
    });
    auto.current = decision.state;
    if (decision.action === "stop") {
      player.current?.destroy();
      setPlaying(false);
    }
    if (decision.action !== "switch") return;
    const track = tracks.find((t) => t.id === decision.trackId);
    const card = documents.find((d) => d.id === decision.documentId);
    if (track) play(track, { source: "scene", why: card ? `тема «${card.title}»` : `по сцене: ${decision.reason}` });
  };
  useEffect(() => musicScene.connect((scene, moment) => onScene.current?.(scene, moment)), []);

  advance.current = (message) => {
    const track = selected.current;
    if (message) setError(message);
    if (paused.current) return;
    if (message && track) {
      failed.current.add(track.id);
      next(true, true);
    } else if (repeat && track && automaticTracks([track], musicLinks, auto.current, Date.now()).length) {
      player.current?.seek(0);
      auto.current = musicStarted(auto.current, Date.now(), track.id, musicLinks, "repeat");
      play(track, { resume: true, source: "auto" });
    } else next(true);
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
    clock.current?.update(element.currentTime, element.duration);
  }

  return <section className="audio-player" aria-label="Музыка">
    {/* Название вроде «Тема предателя» выдало бы игрокам сюжет. */}
    {!playerView && <SessionButtons tracks={visible} links={links} sessionId={sessionId} active={sounds.active}
      onPlay={(track) => track.kind === "music" ? play(track) : sounds.layer.current?.toggle(track)} />}
    <div className="audio-video" ref={video} />
    <div className="audio-controls">
      {[first, second].map((ref, i) => <audio key={i} ref={ref} preload="none"
        onTimeUpdate={(e) => sync(e.currentTarget)} onLoadedMetadata={(e) => sync(e.currentTarget)}
        onEnded={(e) => { if (player.current?.isCurrent(e.currentTarget)) advance.current?.(); }}
        onError={(e) => { if (player.current?.isCurrent(e.currentTarget)) player.current.fileError(); }} />)}
      <button className="btn-ghost" onClick={() => { setSuggestion(undefined); setPicker(true); }}><ListMusic size={16} /> Выбрать трек</button>
      <strong className="audio-name" title={current && [current.title, !playerView && reason && `выбрано само, ${reason}`].filter(Boolean).join(" · ")}>{current?.title ?? (available.length ? "Музыка" : "Нет музыки")}</strong>
      <button aria-label={playing ? "Пауза" : "Воспроизвести"} disabled={!current && !available.length}
        onClick={() => playing ? pause() : current ? play(current, { resume: paused.current }) : next()}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
      <QuietControls player={player} layer={sounds.layer} />
      <button aria-label="Следующий трек" disabled={!available.length} className="btn-ghost" onClick={() => next()}><SkipForward size={15} /></button>
      <button aria-label="Повтор" aria-pressed={repeat} className="btn-ghost" onClick={() => setRepeat(!repeat)}><Repeat size={15} /></button>
      <PlaybackTime ref={clock} seek={(seconds) => player.current?.seek(seconds)} />
      <Volume2 size={16} />
      <input type="range" aria-label="Громкость" min={0} max={1} step={0.01} value={volume} onChange={(e) => {
        const value = e.target.valueAsNumber;
        player.current?.setVolume(value);
        setVolume(value);
        localStorage.setItem(volumeKey, String(value));
      }} />
      <button className="btn-ghost" disabled={busy || !available.length} onClick={suggest}><Sparkles size={14} /> {busy ? "Подбираю…" : "Подобрать под сцену"}</button>
      <Sounds tracks={visible} sounds={sounds} />
      {error && <span role="alert">{error}</span>}
    </div>
    {picker && <TrackPicker key={String(playerView)} {...{ tracks, links, documents, campaignId, history, suggestion, current, playerView }}
      onLinks={setLinks} onPlay={play} onClose={() => setPicker(false)} />}
  </section>;
}
