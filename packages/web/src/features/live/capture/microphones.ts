import type { SpeechSource } from "@master-ai/shared";
import { blockSize, rms, sampleRate, Segmenter, type Phrase } from "./segmenter.js";

export type Fragment = Phrase & { source: SpeechSource };
export interface AudioSource {
  start(emit: (fragment: Fragment) => void): Promise<void>;
  stop(): void;
}

export type Devices = Record<SpeechSource, string>;
export const roles = { gm: "Мастер", table: "Игроки" };
export const sources = Object.keys(roles) as SpeechSource[];

// У worklet отдельная область видимости. Blob не зависит от путей к файлам сборки Vite.
const processor = `
class Blocks extends AudioWorkletProcessor {
  block = new Float32Array(${blockSize});
  offset = 0;
  process(inputs) {
    const mono = inputs[0][0];
    if (mono) {
      for (let i = 0; i < mono.length; i++) {
        this.block[this.offset++] = mono[i];
        if (this.offset === this.block.length) {
          const frame = currentFrame + i + 1 - this.offset;
          this.port.postMessage({ samples: this.block, frame }, [this.block.buffer]);
          this.block = new Float32Array(${blockSize});
          this.offset = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("voice-blocks", Blocks);
`;

export function microphoneError(error: unknown): string {
  switch ((error as Error)?.name) {
    case "NotAllowedError":
    case "SecurityError": return "Разрешите сайту доступ к микрофону в браузере и повторите попытку.";
    case "NotReadableError":
    case "AbortError": return "Микрофон занят. Закройте другие приложения и попробуйте снова.";
    case "NotFoundError":
    case "OverconstrainedError": return "Микрофон не найден. Подключите устройство или выберите другое.";
    default: return "Не удалось включить микрофон. Откройте игру на localhost в современном браузере и попробуйте снова.";
  }
}

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
}

export class Microphones implements AudioSource {
  private context?: AudioContext;
  private streams: MediaStream[] = [];
  private nodes: AudioWorkletNode[] = [];
  private stopped = false;

  constructor(
    private devices: Devices,
    private onLevel: (source: SpeechSource, level: number) => void,
    private onSpeaking: (source: SpeechSource, active: boolean) => void,
    private onDisconnect: (message: string) => void,
    private preview = false,
  ) {}

  async start(emit: (fragment: Fragment) => void) {
    try {
      // Контекст пересчитывает частоту входа, а явный канал сводит стерео в моно.
      const context = this.context = new AudioContext({ sampleRate });
      await context.resume();
      if (this.stopped) return;
      const url = URL.createObjectURL(new Blob([processor], { type: "text/javascript" }));
      try { await context.audioWorklet.addModule(url); }
      finally { URL.revokeObjectURL(url); }
      const identities = new Set<string>();
      for (const source of sources) {
        const device = this.devices[source];
        if (this.stopped || !device) continue;
        const stream = await navigator.mediaDevices.getUserMedia({ audio: {
          ...(device !== "default" && { deviceId: { exact: device } }),
          echoCancellation: true, noiseSuppression: true,
        } });
        // Браузер может вернуть поток уже после выхода из игры или отмены запроса.
        if (this.stopped) { release(stream); return; }
        this.streams.push(stream);
        const track = stream.getAudioTracks()[0];
        const settings = track.getSettings();
        const identity = settings.groupId || settings.deviceId || device;
        if (identities.has(identity)) {
          this.disconnect("Для обеих ролей выбран один микрофон. Выберите другой или оставьте один.");
          return;
        }
        identities.add(identity);
        track.onended = () => this.disconnect(`Микрофон «${roles[source]}» отключён. Подключите его или выберите другой.`);
        if (track.readyState === "ended") { this.disconnect(microphoneError({ name: "NotFoundError" })); return; }
      }
      if (this.stopped) return;
      const origin = Date.now() - context.currentTime * 1000;
      sources.filter((s) => this.devices[s]).forEach((source, i) => {
        const segmenter = new Segmenter();
        const node = new AudioWorkletNode(context, "voice-blocks", { channelCount: 1, channelCountMode: "explicit" });
        this.nodes.push(node);
        let lastMeter = -Infinity;
        node.onprocessorerror = () => this.disconnect("Захват звука прерван. Включите микрофоны снова.");
        node.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; frame: number }>) => {
          if (this.stopped) return;
          const at = origin + data.frame * 1000 / sampleRate;
          const level = rms(data.samples);
          if (at - lastMeter >= 100) {
            lastMeter = at;
            this.onLevel(source, level);
          }
          if (this.preview) return;
          const before = segmenter.speaking;
          const phrase = segmenter.push(data.samples, at, level);
          if (before !== segmenter.speaking) this.onSpeaking(source, segmenter.speaking);
          if (phrase) emit({ ...phrase, source });
        };
        context.createMediaStreamSource(this.streams[i]).connect(node);
        // Выход обработчика всегда нулевой, звук микрофона не дублируется в колонки.
        node.connect(context.destination);
      });
    } catch (error) {
      if (this.stopped) return;
      this.stop();
      throw error;
    }
  }

  private disconnect(message: string) {
    if (this.stopped) return;
    this.stop();
    this.onDisconnect(message);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.streams.forEach(release);
    for (const node of this.nodes) {
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    void this.context?.close();
    this.nodes = [];
    this.streams = [];
  }
}
