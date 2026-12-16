type Deck = Pick<HTMLAudioElement, "volume" | "play" | "pause" | "src" | "paused" | "currentTime">;

export class Crossfade {
  private timer?: ReturnType<typeof setInterval>;
  private revision = 0;
  private fraction = 1;
  private level = 1;
  // Поправка громкости записи у текущего и уходящего трека.
  private gain = 1;
  private otherGain = 1;

  constructor(public current: Deck, private other: Deck, private volume: number) {
    this.setVolume(volume);
  }

  setVolume(volume: number, level = this.level) {
    this.volume = volume;
    this.level = level;
    this.current.volume = Math.min(1, volume * this.gain) * this.fraction * level;
    this.other.volume = Math.min(1, volume * this.otherGain) * (1 - this.fraction) * level;
  }

  pause() {
    this.revision++;
    clearInterval(this.timer);
    this.current.pause();
    this.other.pause();
    this.fraction = 1;
    this.setVolume(this.volume);
  }

  async play(src?: string, gain = 1, duration = 3000) {
    const revision = ++this.revision;
    clearInterval(this.timer);
    if (src) {
      // При повторном переключении сохраняем более громкий из двух треков.
      if (this.fraction >= 0.5 || this.other.paused) {
        [this.current, this.other] = [this.other, this.current];
        this.otherGain = this.gain;
      }
      this.gain = gain;
      this.current.pause();
      this.current.src = src;
      this.fraction = this.other.paused ? 1 : 0;
      this.setVolume(this.volume);
    }
    try {
      await this.current.play();
    } catch (error) {
      if (revision !== this.revision) return;
      this.pause();
      throw error;
    }
    if (revision !== this.revision || this.fraction === 1) return;
    const start = Date.now();
    this.timer = setInterval(() => {
      this.fraction = Math.min(1, Math.max(0, (Date.now() - start) / duration));
      this.setVolume(this.volume);
      if (this.fraction === 1) {
        clearInterval(this.timer);
        this.other.pause();
      }
    }, 25);
  }
}
