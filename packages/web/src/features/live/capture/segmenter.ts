export const sampleRate = 16_000;
export const blockMs = 20;
export const blockSize = sampleRate * blockMs / 1000;

type Block = { samples: Float32Array; at: number; level: number; voiced: boolean };
export type Phrase = { samples: Float32Array; startedAt: number; endedAt: number };

const preRoll = 300 / blockMs;
const pause = 460 / blockMs;
const minimum = 260 / blockMs;
const maximum = 3000 / blockMs;
const previewLimit = maximum - 400 / blockMs;
const previewInterval = 380;
const noiseWindow = 500 / blockMs;

export function rms(samples: Float32Array): number {
  let total = 0;
  for (const value of samples) total += value * value;
  return Math.sqrt(total / samples.length);
}

// Вентиляция может включиться уже после калибровки. У ровного шипения мало
// перепадов громкости и гораздо больше переходов через ноль, чем у гласных.
function steadyNoise(blocks: Block[]) {
  const levels = blocks.map((b) => b.level);
  if (Math.max(...levels) > Math.min(...levels) * 1.35) return false;
  let crossings = 0;
  for (const { samples } of blocks) {
    for (let i = 1; i < samples.length; i++) {
      if ((samples[i] < 0) !== (samples[i - 1] < 0)) crossings++;
    }
  }
  return crossings > blocks.length * blockSize * 0.3;
}

// Блоки одного источника имеют фиксированную длину и время начала по часам браузера.
export class Segmenter {
  private blocks: Block[] = [];
  private quiet = 0;
  private floor = 0;
  private last = -Infinity;
  private lastPreview = -Infinity;
  private calibrated = false;
  private continuation = false;
  speaking = false;

  // Снимок не расходует буфер обычного распознавания. Последние 400 мс
  // оставляем свободными для окончательного запроса при заполнении буфера.
  preview() {
    if (!this.speaking || this.quiet || this.blocks.length < 880 / blockMs ||
      this.blocks.length > previewLimit || this.last - this.lastPreview < previewInterval) return;
    this.lastPreview = this.last;
    const remaining = Math.floor((previewLimit - this.blocks.length) * blockMs / previewInterval);
    return { ...join(this.blocks), remaining };
  }

  // При обрыве потока завершающей паузы уже не будет.
  finish(): Phrase | undefined {
    const phrase = this.blocks.slice(0, this.blocks.length - this.quiet);
    if (this.speaking && phrase.filter((b) => b.voiced).length >= (this.continuation ? 1 : minimum)) return join(phrase);
  }

  push(samples: Float32Array, at: number, level = rms(samples)): Phrase | undefined {
    if (samples.length !== blockSize || !Number.isFinite(at) || at <= this.last || !Number.isFinite(level)) return;
    if (at - this.last > blockMs * 2) {
      this.blocks = [];
      this.speaking = this.calibrated = false;
      this.continuation = false;
    }
    this.last = at;
    const block = { samples, at, level, voiced: false };
    this.blocks.push(block);

    if (!this.calibrated) {
      if (this.blocks.length < preRoll) return;
      // Нижняя часть распределения мало зависит от щелчков при включении.
      this.floor = this.blocks.map((b) => b.level).sort((a, b) => a - b)[2];
      this.calibrated = true;
    }
    const threshold = Math.max(0.002, this.floor * (this.speaking ? 1.65 : 2.2));
    block.voiced = level > threshold;
    if (!block.voiced && !this.speaking) {
      this.floor += (level - this.floor) * (level < this.floor ? 0.12 : 0.035);
      if (this.blocks.length > preRoll) this.blocks.shift();
      return;
    }
    this.speaking = true;
    this.quiet = block.voiced ? 0 : this.quiet + 1;
    if (!this.continuation && this.blocks.length === preRoll + noiseWindow && steadyNoise(this.blocks.slice(preRoll))) {
      this.floor = level;
      this.speaking = false;
      this.blocks = this.blocks.slice(-preRoll);
      for (const b of this.blocks) b.voiced = false;
      return;
    }
    // У распознавателей пакетный вход. Длинные реплики отдаём по небольшой
    // паузе между словами, короткие — после обычной паузы.
    if (this.quiet >= pause || (this.blocks.length - this.quiet >= 1300 / blockMs && this.quiet >= 140 / blockMs)) {
      const phrase = this.finish();
      this.speaking = false;
      this.continuation = false;
      this.blocks = this.blocks.slice(-Math.min(preRoll, this.quiet));
      return phrase;
    }
    if (this.blocks.length >= maximum) {
      // Тихий участок длиной 140 мс лучше одиночного провала между звуками
      // одного слова. У продолжения оставляем хотя бы 200 мс без повторов.
      let cut = maximum - 1 - 200 / blockMs;
      const energy = (i: number) => {
        let total = 0;
        for (let n = i - 3; n <= i + 3; n++) total += this.blocks[n].level;
        return total;
      };
      let best = energy(cut);
      for (let i = cut - 1; i >= 1500 / blockMs; i--) {
        const sum = energy(i);
        if (sum < best) { cut = i; best = sum; }
      }
      this.continuation = true;
      return join(this.blocks.splice(0, cut + 1));
    }
  }
}

function join(blocks: Block[]): Phrase {
  const samples = new Float32Array(blocks.length * blockSize);
  blocks.forEach((b, i) => samples.set(b.samples, i * blockSize));
  return { samples, startedAt: blocks[0].at, endedAt: blocks[blocks.length - 1].at + blockMs };
}
