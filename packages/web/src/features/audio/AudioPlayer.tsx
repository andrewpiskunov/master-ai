import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { MusicActions } from "./MusicActions.js";
import { AppWindow, ListMusic, Pause, PictureInPicture2, Play, SkipForward, Sparkles, Volume2 } from "lucide-react";
import { AUDIO_SCENES, automaticTracks, musicStarted, pickAudio, type AudioScene, type AudioSuggestion,
  type AudioTrack, type AutoMusicState, type Document } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { MusicPlayer } from "./music-player.js";
import { YouTubeDeck } from "./youtube.js";
import { youtubeWindow } from "./youtube-window.js";
import { useAutoMusic, type SceneSources } from "./useAutoMusic.js";
import { useAudioLibrary } from "./useAudioLibrary.js";
import { PlaybackTime, usePlaybackClock } from "./PlaybackTime.js";
import { Button, Disclosure, IconButton, Segments, Slider, Switch, Wave } from "../../ui/Controls.js";
import { Popover } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { useQuietControls } from "./QuietControls.js";
import { SessionButtons } from "./SessionSounds.js";
import { Sounds, useSounds } from "./Sounds.js";
import { TrackPicker } from "./TrackPicker.js";
import { audioError } from "./track-info.js";
import "./audio.css";
import "./AudioPlayer.css";

const volumeKey = "master-ai.music.volume";
const localKey = "master-ai.music.autoLocal";
function savedVolume() {
  const value = Number(localStorage.getItem(volumeKey) ?? "0.5");
  return value >= 0 && value <= 1 ? value : 0.5;
}

type Props = SceneSources & {
  panel?: HTMLElement | null;
  campaignId: string; sessionId: string; documents?: (Pick<Document, "id" | "title"> & { type?: string })[]; playerView?: boolean;
};

export function AudioPlayer(props: Props) {
  const library = useAudioLibrary(props.campaignId);
  return <SessionPlayer key={props.sessionId} library={library} {...props} />;
}

function SessionPlayer({ campaignId, sessionId, documents = [], playerView = false, library, panel, ...sources }:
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
  const [dismissedSound, setDismissedSound] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);
  const [plays, setPlays] = useState(new Map<string, number>());
  const [current, setCurrent] = useState<AudioTrack>();
  const [playing, setPlaying] = useState(false);
  const paused = useRef(false);
  const clock = usePlaybackClock();
  const sounds = useSounds();
  const quiet = useQuietControls({ player, layer: sounds.layer });
  const [reason, setReason] = useState("");
  const [volume, setVolume] = useState(savedVolume);
  const [localOnly, setLocalOnly] = useState(() => localStorage.getItem(localKey) === "true");
  const [repeat, setRepeat] = useState(false);
  const [picker, setPicker] = useState(false);
  const [suggestion, setSuggestion] = useState<AudioSuggestion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unavailableVideo, setUnavailableVideo] = useState<AudioTrack>();
  const available = useMemo(() => visible.filter((t) => t.kind === "music"), [visible]);
  // Не запускаем по кругу недоступные видео. Мастер может повторить
  // попытку вручную, даже когда в автоматике разрешены только файлы.
  const canAutoPlay = (t: AudioTrack) => !(localOnly && t.source === "youtube") && !failed.current.has(t.id);
  const forScene = localOnly || failed.current.size ? tracks.filter(canAutoPlay) : tracks;
  const musicLinks = useMemo(() => {
    const sessions = new Set([sessionId, ...documents.filter((d) => d.type === "session").map((d) => d.id)]);
    return links.filter((l) => !l.documentId || !sessions.has(l.documentId));
  }, [links, documents, sessionId]);

  const previous = available.find((t) => t.id === change?.previous);
  const control = useAutoMusic({
    ...sources, campaignId, sessionId, ready: ready && !!available.length, auto, tracks: forScene, links: musicLinks, history,
    locations: documents.filter((d) => d.type === "location").map((d) => d.id),
    player: () => ({ trackId: selected.current?.id ?? null, playing, paused: paused.current }),
    switchTrack(track, why, documentId, fast) {
      const card = documents.find((d) => d.id === documentId);
      const scene = auto.current?.scene;
      const title = card ? `Тема «${card.title}»` : scene === "combat" ? "Бой начался" : scene ? AUDIO_SCENES[scene] : "Смена сцены";
      const elapsed = player.current?.fileTime;
      play(track, { source: "scene", fast, why: card ? `тема «${card.title}»` : `по сцене: ${why}` });
      setChange({ previous: current?.id, title: `${title} → ${track.title}` });
      return () => {
        if (!current || selected.current?.id !== track.id || paused.current) return;
        play(current, { source: "scene", fast: true, why: reason });
        if (elapsed) player.current?.seek(elapsed);
        setHistory(history);
        setPlays(plays);
        setChange(change);
      };
    },
    stop() {
      player.current?.destroy();
      selected.current = undefined;
      setCurrent(undefined);
      clock.update(0, 0);
      setReason("");
      setPlaying(false);
      setChange({ previous: current?.id, title: "Музыка остановлена" });
    },
  });

  const detached = useSyncExternalStore(youtubeWindow.subscribe, youtubeWindow.snapshot);
  useLayoutEffect(() => {
    const mixer = new MusicPlayer(first.current!, second.current!, (events) => youtubeWindow.isOpen
      ? youtubeWindow.createDeck(events) : new YouTubeDeck(video.current!, events), savedVolume(), {
      state: (active) => {
        if (!active) control.cancel();
        else setBlocked(false);
        paused.current = !active;
        setPlaying(active);
      },
      time: (time, duration) => clock.update(time, duration),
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

  // Закрытое окно останавливает музыку: видео не должно внезапно заиграть в углу.
  const wasDetached = useRef(detached);
  useEffect(() => {
    if (wasDetached.current === detached) return;
    wasDetached.current = detached;
    if (selected.current?.source !== "youtube") return;
    if (!detached && !paused.current) pause();
    player.current?.moveVideo(!detached);
  }, [detached]);

  function detach() {
    setError(youtubeWindow.show() ? "" : "Браузер заблокировал окно. Разрешите всплывающие окна для этого сайта.");
  }

  // Прослушивание в списке не смешиваем с музыкой за столом.
  const interrupted = useRef(false);
  function listen(active: boolean) {
    if (active && playing) {
      interrupted.current = true;
      pause();
    } else if (!active && interrupted.current) {
      interrupted.current = false;
      const track = selected.current;
      if (!track || !paused.current) return;
      paused.current = false;
      setPlaying(true);
      player.current?.play(track, true);
    }
  }

  function pause() {
    control.cancel();
    paused.current = true;
    player.current?.pause();
    setPlaying(false);
  }

  function play(track: AudioTrack, { resume = false, recovering = false, source = "manual", why = "", fast = false }: {
    resume?: boolean; recovering?: boolean; source?: "manual" | "auto" | "scene"; why?: string; fast?: boolean;
  } = {}) {
    if (!player.current || track.kind !== "music" || (source !== "manual" && paused.current)) return;
    if (source === "manual") { control.cancel(); interrupted.current = false; }
    setBlocked(false);
    paused.current = false;
    if (source === "manual") failed.current.delete(track.id);
    if (!recovering) {
      setError("");
      setUnavailableVideo(undefined);
    }
    if (!resume) {
      if (source !== "scene") {
        const same = source === "auto" && track.id === selected.current?.id;
        auto.current = musicStarted(auto.current, Date.now(), track.id, musicLinks, same ? "repeat" : source);
      }
      clock.update(0, (track.durationMs ?? 0) / 1000);
      selected.current = track;
      setCurrent(track);
      setReason(why);
      if (recovering) {
        setChange((prior) => prior && { previous: prior.previous, title: "Замена → " + track.title });
      } else setChange(undefined);
      setHistory((prev) => [track.id, ...prev].slice(0, 5));
      setPlays((prev) => new Map(prev).set(track.id, (prev.get(track.id) ?? 0) + 1));
    }
    if (source === "manual") setPicker(false);
    setPlaying(true);
    player.current.play(track, resume, fast);
  }

  function next(automatic = false, recovering = false) {
    const from = selected.current;
    const { scenes = [], moods: originalMoods = [], energy } = from?.tags ?? {};
    const state = automatic ? auto.current : undefined;
    const scene = state?.scene ?? scenes[0];
    const moods = state?.moods?.length ? state.moods : originalMoods;
    const index = available.findIndex((t) => t.id === from?.id);
    const ordered = [...available.slice(index + 1), ...available.slice(0, index + 1)];
    const candidates = automatic ? automaticTracks(ordered.filter(canAutoPlay), musicLinks, auto.current, Date.now()) : ordered;
    if (!candidates.length) {
      player.current?.destroy();
      setPlaying(false);
      return;
    }
    const similar = candidates.filter((t) => t.id !== from?.id &&
      (t.tags.scenes.some((s) => s === scene || scenes.includes(s)) || t.tags.moods.some((m) => moods.includes(m))));
    const local = recovering && from?.source === "youtube" ? similar.filter((t) => t.source !== "youtube") : [];
    const track = similar.length ? pickAudio({ scene, moods, energy: energy ?? undefined,
      documents: auto.current?.documents, situation: state?.situation },
    local.length ? local : similar, musicLinks, history)[0].track : candidates[0];
    play(track, { source: automatic ? "auto" : "manual", recovering, fast: recovering });
  }

  advance.current = (message) => {
    const track = selected.current;
    if (message) setError(message);
    if (paused.current) return;
    if (message && track) {
      failed.current.add(track.id);
      setUnavailableVideo(track.source === "youtube" ? track : undefined);
      next(true, true);
    } else if (repeat && track && canAutoPlay(track) && automaticTracks([track], musicLinks, auto.current, Date.now()).length) {
      player.current?.seek(0);
      auto.current = musicStarted(auto.current, Date.now(), track.id, musicLinks, "repeat");
      play(track, { resume: true, source: "auto" });
    } else next(true);
  };

  async function suggest() {
    setBusy(true);
    setError("");
    try {
      setSuggestion(await audioApi.suggest(campaignId, sessionId, history, auto.current?.scene, sources.combat, "assistant"));
      setPicker(true);
    } catch (e) {
      setError(audioError(e));
    } finally {
      setBusy(false);
    }
  }

  function sync(element: HTMLAudioElement) {
    if (!player.current?.isCurrent(element)) return;
    clock.update(element.currentTime, element.duration);
  }

  const transport = (inside = false) => <>
    <IconButton label={(playing ? "Пауза" : "Воспроизвести") + (inside ? " · музыка" : "")} disabled={!current && !available.length}
      onClick={() => playing ? pause() : current ? play(current, { resume: paused.current }) : next()}>
      {playing ? <Pause size={16} /> : <Play size={16} />}
    </IconButton>
    <IconButton label={inside ? "Следующий трек · музыка" : "Следующий трек"} disabled={!available.length} onClick={() => next()}><SkipForward size={16} /></IconButton>
  </>;
  const title = current?.title ?? (!ready || available.length ? "Музыка" : "Нет музыки");
  const caption = blocked ? detached && current?.source === "youtube" ? "Нажмите «Включить звук» в окне YouTube" : "Нажмите ▶, чтобы музыка заиграла" : error || loadError || sounds.error ||
    (control.delayed ? "Скоро сменится" : control.message) ||
    (current && !playing ? "На паузе" : (quiet.manual ? "Тише · " : "") + (change?.title.split(" → ")[0] || reason || (current ? "Выбрано вручную" : "Выбрать трек")));
  return <section className="audio-player" aria-label="Музыка">
    {panel && !playerView && createPortal(<MusicActions
      surroundings={control.surroundings}
      scene={change ? control.context : undefined} tracks={visible} links={links} sessionId={sessionId} current={current} previous={previous}
      text={dismissedSound !== music?.heard?.id ? music?.heard?.text : undefined}
      details={dismissedSound !== music?.heard?.id ? music?.heard?.details : undefined}
      active={sounds.active} plays={plays} playing={playing} blocked={blocked} error={sounds.error || error} reason={reason || control.message}
      unavailableVideo={error ? unavailableVideo : undefined}
      undo={() => { if (previous) play(previous, { fast: true }); }}
      close={() => { setChange(undefined); setDismissedSound(music?.heard?.id); }}
      play={(track) => {
        if (track.kind !== "music") return sounds.layer.current?.toggle(track);
        play(track, { fast: true });
        setChange({ ...change, title: "Выбрано вручную → " + track.title });
      }} />, panel)}
    <div className="audio-dock" data-paused={!playing && !blocked}>
      <div className="ui-between audio-dock-bar">
        <small>{playing || blocked ? "YouTube" : "YouTube · на паузе"}</small>
        <Button variant="link" onClick={detach}><AppWindow size={14} />В отдельное окно</Button>
      </div>
      <div className="audio-video" ref={video} />
    </div>
    {[first, second].map((ref, i) => <audio key={i} ref={ref} preload="none"
        onTimeUpdate={(e) => sync(e.currentTarget)} onLoadedMetadata={(e) => sync(e.currentTarget)}
        onEnded={(e) => { if (player.current?.isCurrent(e.currentTarget)) advance.current?.(); }}
        onError={(e) => { if (player.current?.isCurrent(e.currentTarget)) player.current.fileError(); }} />)}
    {/* Название вроде «Тема предателя» выдало бы игрокам сюжет. */}
    <div className="ui-line audio-controls">
      {playerView ? <span className="ui-line muted"><Wave />Музыка</span> : <>
        <div className={playing ? "play-song playing" : "play-song"}>
          <Popover label="Управление музыкой" trigger={<>
            <Wave />
            <span aria-live="polite">
              <b className="audio-name" title={reason ? title + " · " + reason : title}>{title}</b>
              <small title={caption} role={error || loadError ? "alert" : undefined}>{caption}</small>
            </span>
          </>}>
            {(close) => <div className="ui-stack player-tools">
              <div className="ui-between">
                <div className="ui-col"><strong>{title}</strong>{current?.artist && <small>{current.artist}</small>}</div>
                <div className="ui-line">{transport(true)}</div>
              </div>
              <PlaybackTime clock={clock} seek={(seconds) => player.current?.seek(seconds)} />
              <div className="ui-line">
                <Volume2 size={16} />
                <Slider label="Громкость" value={volume} onChange={(value) => {
                  player.current?.setVolume(value);
                  setVolume(value);
                  localStorage.setItem(volumeKey, String(value));
                }} />
                <time>{Math.round(volume * 100)}%</time>
                <Button variant="link" aria-keyshortcuts="Alt+M" title="Alt+M" aria-pressed={quiet.manual} onClick={quiet.toggle}>Тише</Button>
              </div>
              {quiet.quiet && <small role="status">{"Тише · " + (quiet.manual && quiet.automatic ? "вручную и из-за речи" : quiet.manual ? "вручную" : "из-за речи")}</small>}
              <div className="ui-line player-choose">
                <Button variant="primary" aria-label="Выбрать трек" onClick={() => { close(); setSuggestion(undefined); setPicker(true); }}>
                  <ListMusic size={16} />Выбрать трек</Button>
                <Button disabled={busy || !available.length} onClick={() => { close(); void suggest(); }}>
                  <Sparkles size={14} />{busy ? "Подбираю…" : "Подобрать под сцену"}
                </Button>
              </div>
              {(error || loadError) && <span className="ui-error">{error || loadError}</span>}
              <section className="ui-stack">
                <div className="ui-between"><strong>Кто выбирает музыку</strong>
                  <Segments label="Кто выбирает музыку" options={{ auto: "Авто", manual: "Вручную" }} value={music?.enabled ? "auto" : "manual"}
                    onChange={(value) => { if (music && !music.saving && music.enabled !== (value === "auto")) control.toggle(); }} />
                </div>
                <small>{music?.enabled ? "Трек меняется сам при начале боя, смене сцены или появлении персонажа."
                  : "Трек меняете вы. Помощник только предложит подходящую сцену."}</small>
                <div className="ui-between">Сцена сейчас
                  <Select ariaLabel="Сейчас" placeholder="Выберите сцену" value={control.scene ?? ""} disabled={!ready || !available.length}
                    options={Object.entries(AUDIO_SCENES).map(([value, label]) => ({ value, label }))}
                    onChange={(value) => control.choose(value as AudioScene)} />
                </div>
                <div aria-live="polite" className="audio-decision">
                  {control.delayed ? "Сцена сменилась, музыка — чуть позже" : change && <span title={reason}>{change.title}</span>}
                  {previous && <Button variant="link" onClick={() => play(previous)}>Вернуть прежний</Button>}
                  {control.message && <small>{control.message}</small>}
                </div>
              </section>
              {current?.source === "youtube" && <div className="ui-between">
                <span>{detached ? "YouTube играет в отдельном окне" : "YouTube играет в углу экрана"}</span>
                {detached ? <Button variant="link" onClick={() => youtubeWindow.close()}><PictureInPicture2 size={14} />Вернуть в угол</Button>
                  : <Button variant="link" onClick={detach}><AppWindow size={14} />В отдельное окно</Button>}
              </div>}
              <Disclosure title="Настройки плеера">
                <div className="ui-col">
                  <div className="ui-between">Тише, когда говорят<Switch label="Тише, когда говорят" checked={quiet.enabled} onChange={quiet.setAutomatic} /></div>
                  <div className="ui-between">Повторять трек<Switch label="Повторять трек" checked={repeat} onChange={setRepeat} /></div>
                  {available.some((t) => t.source === "youtube") && <>
                    <div className="ui-between">Автоподбор без YouTube
                      <Switch label="Автоподбор без YouTube" checked={localOnly} onChange={(value) => {
                        setLocalOnly(value);
                        localStorage.setItem(localKey, String(value));
                      }} />
                    </div>
                    {localOnly && <small>{available.some(canAutoPlay) ? "Видео можно включить вручную." : "Нет доступной локальной музыки."}</small>}
                  </>}
                </div>
              </Disclosure>
              <Sounds tracks={visible} sounds={sounds} campaignId={campaignId} onMusic={(track) => { close(); play(track); }} />
              <SessionButtons tracks={visible} links={links} sessionId={sessionId} active={sounds.active}
                onPlay={(track) => track.kind === "music" ? play(track) : sounds.layer.current?.toggle(track)} />
            </div>}
          </Popover>
        </div>
        {transport()}
      </>}
    </div>
    {picker && !playerView && <TrackPicker {...{ tracks, links, documents, campaignId, history, suggestion, current, playerView }}
      now={{ scene: control.scene, moods: control.context?.moods, documents: control.context?.documents, situation: control.context?.lastSignal?.key }}
      onPlay={play} onListen={listen} onClose={() => setPicker(false)} />}
  </section>;
}
