import type { AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { trackGain } from "./energy.js";

type Sound = {
  id: string;
  loop: boolean;
  gain: number;
  stopping?: boolean;
  timer?: ReturnType<typeof setInterval>;
  volume?: (value: number) => void;
  stop?: () => void;
};

export class SoundLayer {
  private duck = 1;
  private context?: AudioContext;
  private sounds = new Map<string, Sound>();

  constructor(private volume: number, private changed: (ids: string[]) => void, private error: (message: string) => void) {}

  private notify() {
    this.changed([...this.sounds.values()].filter((s) => !s.stopping).map((s) => s.id));
  }

  setVolume(volume: number) {
    this.volume = volume;
    for (const sound of this.sounds.values()) sound.volume?.(volume * sound.gain);
  }

  setDuck(value: number) {
    this.duck = value;
    this.setVolume(this.volume);
  }

  toggle(track: AudioTrack) {
    if (track.kind === "music" || track.source === "youtube") return;
    this.error("");
    const loop = track.kind === "ambient";
    const current = this.sounds.get(track.id);
    if (current) {
      if (loop && !current.stopping) return this.fadeOut(current);
      this.remove(current);
    }
    const backgrounds = [...this.sounds.values()].filter((s) => s.loop);
    if (loop && backgrounds.length >= 3) {
      const ending = backgrounds.find((s) => s.stopping);
      if (!ending) return this.error("Можно включить до трёх фонов. Выключите один из них.");
      this.remove(ending);
    }
    const sound: Sound = { id: track.id, loop, gain: 0 };
    this.sounds.set(track.id, sound);
    this.notify();
    void this.start(sound, track);
  }

  private async start(sound: Sound, track: AudioTrack) {
    const url = audioApi.file(track.id);
    const fail = () => {
      if (this.sounds.get(sound.id) !== sound) return;
      this.remove(sound);
      this.error(`Не удалось включить «${track.title}». Проверьте файл или выберите другой звук.`);
    };
    try {
      // Перемотка <audio loop> на границе короткого фона может быть слышна.
      if (sound.loop && track.size && track.size <= 10 * 1024 * 1024 && typeof AudioContext !== "undefined") {
        const context = this.context ??= new AudioContext();
        const abort = new AbortController();
        sound.stop = () => abort.abort();
        await context.resume();
        const response = await fetch(url, { signal: abort.signal });
        if (!response.ok) return fail();
        const buffer = await context.decodeAudioData(await response.arrayBuffer());
        if (abort.signal.aborted) return;
        const source = context.createBufferSource();
        const gain = context.createGain();
        gain.gain.value = 0;
        source.buffer = buffer;
        source.loop = true;
        source.connect(gain);
        gain.connect(context.destination);
        source.start();
        sound.volume = (value) => { gain.gain.value = value * trackGain(track) * this.duck; };
        sound.stop = () => { source.stop(); source.disconnect(); gain.disconnect(); };
      } else {
        const media = new Audio(url);
        media.loop = sound.loop;
        media.volume = 0;
        media.onended = () => this.remove(sound);
        media.onerror = fail;
        sound.volume = (value) => { media.volume = Math.min(1, value * trackGain(track)) * this.duck; };
        sound.stop = () => {
          media.onerror = media.onended = null;
          media.pause();
          media.removeAttribute("src");
        };
        await media.play();
      }
      if (this.sounds.get(sound.id) !== sound || sound.stopping) return;
      const duration = sound.loop ? 1000 : Math.min(1000, (track.durationMs ?? 1000) / 5);
      this.fade(sound, 1, duration);
    } catch {
      fail();
    }
  }

  private fade(sound: Sound, target: number, duration: number) {
    clearInterval(sound.timer);
    const start = Date.now();
    const from = sound.gain;
    sound.timer = setInterval(() => {
      const fraction = Math.min(1, (Date.now() - start) / Math.max(1, duration));
      sound.gain = from + (target - from) * fraction;
      sound.volume?.(this.volume * sound.gain);
      if (fraction === 1) {
        clearInterval(sound.timer);
        if (!target) this.remove(sound);
      }
    }, 25);
  }

  private fadeOut(sound: Sound) {
    if (sound.stopping) return;
    if (!sound.gain) return this.remove(sound);
    sound.stopping = true;
    this.notify();
    this.fade(sound, 0, 1000);
  }

  private remove(sound: Sound) {
    if (this.sounds.get(sound.id) !== sound) return;
    this.sounds.delete(sound.id);
    clearInterval(sound.timer);
    sound.stop?.();
    this.notify();
  }

  stopAll() {
    for (const sound of this.sounds.values()) this.fadeOut(sound);
  }

  destroy() {
    for (const sound of this.sounds.values()) this.remove(sound);
    void this.context?.close();
    this.context = undefined;
  }
}
