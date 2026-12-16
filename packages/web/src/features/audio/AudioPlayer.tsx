import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ListMusic, Pause, Play, Repeat, SkipForward, Sparkles, Volume2 } from "lucide-react";
import { AUDIO_SCENES, automaticTracks, musicStarted, pickAudio, type AudioScene, type AudioSuggestion,
  type AudioTrack, type AutoMusicState, type Document } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { MusicPlayer } from "./music-player.js";
import { useAutoMusic, type SceneSources } from "./useAutoMusic.js";
import { useAudioLibrary } from "./useAudioLibrary.js";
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

type Props = SceneSources & {
  campaignId: string; sessionId: string; documents?: (Pick<Document, "id" | "title"> & { type?: string })[]; playerView?: boolean;
};

export function AudioPlayer(props: Props) {
  const library = useAudioLibrary(props.campaignId);
  return <SessionPlayer key={props.sessionId} library={library} {...props} />;
}

function SessionPlayer({ campaignId, sessionId, documents = [], playerView = false, library, ...sources }:
  Props & { library: ReturnType<typeof useAudioLibrary> }) {
  const { music } = sources;
  const { tracks, links, visible, ready, error: loadError } = library;
  const first = useRef<HTMLAudioElement>(null);
  const second = useRef<HTMLAudioElement>(null);
  const video = useRef<HTMLDivElement>(null);
  const player = useRef<MusicPlayer>();
  const failed = useRef(new Set<string>());
  const selected = useRef<AudioTrack>();
  const advance = useRef<(error?: string) => void>();
  const auto = useRef<AutoMusicState>();
  const [blocked, setBlocked] = useState(false);
  const [change, setChange] = useState<{ previous?: string; title: string }>();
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
  const available = useMemo(() => visible.filter((t) => t.kind === "music"), [visible]);
  const musicLinks = useMemo(() => {
    const sessions = new Set([sessionId, ...documents.filter((d) => d.type === "session").map((d) => d.id)]);
    return links.filter((l) => !l.documentId || !sessions.has(l.documentId));
  }, [links, documents, sessionId]);

  const previous = available.find((t) => t.id === change?.previous);
  const control = useAutoMusic({
    ...sources, campaignId, sessionId, ready: ready && !!available.length, auto, tracks, links: musicLinks, history,
    locations: documents.filter((d) => d.type === "location").map((d) => d.id),
    player: () => ({ trackId: selected.current?.id ?? null, playing, paused: paused.current }),
    switchTrack(track, reason, documentId) {
      const card = documents.find((d) => d.id === documentId);
      const scene = auto.current?.scene;
      const title = card ? `Тема «${card.title}»` : scene === "combat" ? "Бой начался" : scene ? AUDIO_SCENES[scene] : "Смена сцены";
      play(track, { source: "scene", why: card ? `тема «${card.title}»` : `по сцене: ${reason}` });
      setChange({ previous: current?.id, title: `${title} → ${track.title}` });
    },
    stop() {
      player.current?.destroy();
      selected.current = undefined;
      setCurrent(undefined);
      clock.current?.update(0, 0);
      setReason("");
      setPlaying(false);
      setChange(undefined);
    },
  });

  useLayoutEffect(() => {
    const mixer = new MusicPlayer(first.current!, second.current!, video.current!, savedVolume(), {
      state: (active) => {
        if (!active) control.cancel();
        else setBlocked(false);
        paused.current = !active;
        setPlaying(active);
      },
      time: (time, duration) => clock.current?.update(time, duration),
      error: (message) => advance.current?.(message),
      ended: () => advance.current?.(),
      blocked: () => setBlocked(true),
    });
    player.current = mixer;
    return () => {
      mixer.destroy();
      player.current = undefined;
    };
  }, [campaignId]);

  function pause() {
    control.cancel();
    paused.current = true;
    player.current?.pause();
    setPlaying(false);
  }

  function play(track: AudioTrack, { resume = false, recovering = false, source = "manual", why = "" }: {
    resume?: boolean; recovering?: boolean; source?: "manual" | "auto" | "scene"; why?: string;
  } = {}) {
    if (!player.current || track.kind !== "music" || (source !== "manual" && paused.current)) return;
    if (source === "manual") control.cancel();
    setBlocked(false);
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
      setChange(undefined);
      setHistory((prev) => [track.id, ...prev].slice(0, 5));
    }
    if (source === "manual") setPicker(false);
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
      setSuggestion(await audioApi.suggest(campaignId, sessionId, history, auto.current?.scene, sources.combat));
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
      <strong className="audio-name" title={!playerView && current ? [current.title, reason && `выбрано само, ${reason}`].filter(Boolean).join(" · ") : undefined}>
        {playerView ? "Музыка" : current?.title ?? (available.length ? "Музыка" : "Нет музыки")}
      </strong>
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
      {!playerView && <Sounds tracks={visible} sounds={sounds} campaignId={campaignId} onMusic={play} />}
      {!playerView && (error || loadError) && <span role="alert">{error || loadError}</span>}
      {blocked && <small className="muted">Нажмите ▶, чтобы музыка заиграла</small>}
    </div>
    {!playerView && <div className="audio-tools audio-auto">
      <button type="button" className="btn-ghost" role="switch" aria-checked={!!music?.enabled}
        disabled={!music || music.saving} onClick={control.toggle}>Подбирать самой</button>
      <label>Сейчас: <select aria-label="Сейчас" value={control.scene ?? ""} disabled={!ready || !available.length}
        onChange={(e) => control.choose(e.target.value as AudioScene)}>
        {!control.scene && <option value="" disabled hidden>Выберите сцену</option>}
        {!!available.length && Object.entries(AUDIO_SCENES).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select></label>
      {control.delayed
        ? <small role="status" className="muted">Сцена сменилась, музыка — чуть позже</small>
        : change && <span>{change.title}</span>}
      {previous && <button className="btn-ghost" onClick={() => play(previous)}>Вернуть прежний</button>}
      {control.message && <small className="muted">{control.message}</small>}
    </div>}
    {picker && <TrackPicker key={String(playerView)} {...{ tracks, links, documents, campaignId, history, suggestion, current, playerView }}
      onPlay={play} onClose={() => setPicker(false)} />}
  </section>;
}
