import type { AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { Crossfade } from "./crossfade.js";
import { trackGain } from "./energy.js";
import type { VideoDeck, VideoEvents } from "./youtube.js";

type Events = {
  error(message: string): void;
  state(playing: boolean): void;
  time(seconds: number, duration: number): void;
  ended(): void;
  blocked(): void;
};

export class MusicPlayer {
  private files: Crossfade;
  private video?: VideoDeck;
  private videoTrack?: AudioTrack;
  private videoTime = 0;
  private loaded?: string;
  private transition?: ReturnType<typeof setInterval>;
  private gain = 1;
  private duck = 1;
  private videoGain = 1;

  constructor(first: HTMLAudioElement, second: HTMLAudioElement, private createVideo: (events: VideoEvents) => VideoDeck,
    private volume: number, private events: Events) {
    this.files = new Crossfade(first, second, volume);
  }

  isCurrent(element: HTMLAudioElement) {
    return !!this.loaded && !this.transition && !this.video && this.files.current === element;
  }

  setVolume(volume: number) {
    this.volume = volume;
    const level = this.gain * this.duck;
    this.files.setVolume(volume, level);
    this.video?.setVolume(Math.min(1, volume * this.videoGain) * level);
  }

  setDuck(value: number) {
    this.duck = value;
    this.setVolume(this.volume);
  }

  seek(seconds: number) {
    if (this.transition) return;
    if (this.video) this.video.seek(seconds);
    else this.files.current.currentTime = seconds;
  }

  get fileTime() { return this.files.current.currentTime; }

  private cancelTransition() {
    clearInterval(this.transition);
    this.transition = undefined;
    this.gain = 1;
  }

  pause() {
    this.cancelTransition();
    this.video?.pause();
    this.files.pause();
    this.setVolume(this.volume);
  }

  destroy() {
    this.cancelTransition();
    this.video?.destroy();
    this.video = undefined;
    this.loaded = undefined;
    if (this.files.current.src) this.files.pause();
  }

  play(track: AudioTrack, resume = false, fast = false) {
    const duration = fast ? 400 : 3000;
    if (resume && this.loaded === track.id) {
      if (this.video) this.video.play();
      else this.playFile();
      return;
    }
    const paused = this.video ? !this.video.playing : this.files.current.paused;
    // Только локальные файлы могут перекрываться. Пока идёт затухание, старые события игнорируем.
    if (!paused && (this.video || track.source === "youtube")) {
      const start = Date.now();
      const gain = this.gain;
      clearInterval(this.transition);
      this.transition = setInterval(() => {
        this.gain = Math.max(0, gain - (Date.now() - start) / duration);
        this.setVolume(this.volume);
        if (!this.gain) this.start(track, duration);
      }, 25);
    } else this.start(track, duration);
  }

  private start(track: AudioTrack, duration: number) {
    this.cancelTransition();
    this.video?.destroy();
    this.video = undefined;
    this.loaded = track.id;
    if (track.source !== "youtube") {
      this.setVolume(this.volume);
      this.playFile(audioApi.file(track.id), trackGain(track), duration);
      return;
    }
    this.files.pause();
    this.startVideo(track);
  }

  // Видео перешло в отдельное окно или вернулось в угол. Продолжаем с того же места.
  moveVideo(pause = false) {
    const track = this.videoTrack;
    if (!this.video || !track) return;
    this.cancelTransition();
    const paused = pause || this.video.paused;
    this.video.destroy();
    this.startVideo(track, this.videoTime, paused);
  }

  private startVideo(track: AudioTrack, at = 0, paused = false) {
    this.videoTrack = track;
    this.videoTime = at;
    this.video = this.createVideo({
      state: (playing) => {
        if (!playing) this.cancelTransition();
        if (!this.transition) this.events.state(playing);
      },
      time: (time, duration) => {
        this.videoTime = time;
        if (!this.transition) this.events.time(time, duration);
      },
      ended: () => { if (!this.transition) this.events.ended(); },
      error: (message) => { if (!this.transition) this.fail(message); },
      blocked: () => { if (!this.transition) this.events.blocked(); },
    });
    this.videoGain = trackGain(track);
    this.setVolume(this.volume);
    void this.video.start(track.externalId!, at, paused);
  }

  private playFile(src?: string, gain?: number, duration?: number) {
    void this.files.play(src, gain, duration).catch((error) => {
      if (error?.name === "NotAllowedError") {
        this.events.state(false);
        this.events.blocked();
      } else this.fileError();
    });
  }

  fileError() {
    if (this.loaded && !this.transition && !this.video) {
      this.fail("Не удалось воспроизвести трек. Проверьте файл или выберите другой.");
    }
  }

  private fail(message: string) {
    this.destroy();
    this.events.error(message);
  }
}
