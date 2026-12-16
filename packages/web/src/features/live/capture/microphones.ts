import type { SpeechSource } from "@master-ai/shared";
import { blockMs, blockSize, rms, sampleRate, Segmenter, type Phrase } from "./segmenter.js";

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

type Input = {
  context: AudioContext;
  stream?: MediaStream;
  node?: AudioWorkletNode;
  identity?: string;
  lastFrame?: number;
  stalled?: boolean;
  segmenter: Segmenter;
};
export type InputStatus = { state: "connecting" | "ready" | "lost"; message?: string };

export class Microphones implements AudioSource {
  private inputs = new Map<SpeechSource, Input>();
  private stopped = false;
  private watchdog?: ReturnType<typeof setInterval>;
  private emit!: (fragment: Fragment) => void;

  constructor(
    private devices: Devices,
    private onLevel: (source: SpeechSource, level: number) => void,
    private onSpeaking: (source: SpeechSource, active: boolean) => void,
    private onStatus: (source: SpeechSource, status: InputStatus) => void,
    private preview = false,
  ) {}

  async start(emit: (fragment: Fragment) => void) {
    this.emit = emit;
    navigator.mediaDevices?.addEventListener?.("devicechange", this.reconnectMissing);
    this.watchdog = setInterval(() => {
      for (const [source, input] of this.inputs) {
        if (input.lastFrame !== undefined && Date.now() - input.lastFrame >= 5000) {
          // После сна таймер может сработать раньше первого кадра. Даём потоку один такт.
          if (!input.stalled) { input.stalled = true; continue; }
          this.disconnect(source);
          void this.reconnect(source, true);
        }
      }
    }, 2000);
    await Promise.all(sources.map((source) => this.reconnect(source)));
  }

  private reconnectMissing = () => {
    for (const source of sources) void this.reconnect(source);
  };

  async reconnect(source: SpeechSource, recovering = false) {
    const device = this.devices[source];
    if (this.stopped || !device || this.inputs.has(source)) return;
    this.onStatus(source, { state: "connecting", message: recovering ? "Нет кадров. Переподключаем микрофон…" : undefined });
    let input: Input | undefined;
    try {
      // У каждого входа свои часы: зависший контекст можно заменить, не прерывая второй поток.
      const context = new AudioContext({ sampleRate });
      input = { context, segmenter: new Segmenter() };
      this.inputs.set(source, input);
      const current = input;
      const active = () => this.inputs.get(source) === current;
      const failed = () => {
        if (active()) this.disconnect(source, "Захват звука прерван. Подключите микрофон снова.");
      };
      context.onstatechange = () => {
        if (!active()) return;
        if (context.state === "closed") failed();
        else if (context.state !== "running") void context.resume().catch(failed);
      };
      void context.resume().catch(failed);
      const url = URL.createObjectURL(new Blob([processor], { type: "text/javascript" }));
      try { await context.audioWorklet.addModule(url); }
      finally { URL.revokeObjectURL(url); }
      if (!active()) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(device !== "default" && { deviceId: { exact: device } }),
        echoCancellation: true, noiseSuppression: true,
      } });
      if (!active()) { release(stream); return; }
      input.stream = stream;
      const track = stream.getAudioTracks()[0];
      const settings = track.getSettings();
      const identity = settings.groupId || settings.deviceId || device;
      if ([...this.inputs.values()].some((other) => other.identity === identity)) {
        this.disconnect(source, "Для обеих ролей выбран один микрофон. Выберите другой или оставьте один.");
        return;
      }
      input.identity = identity;
      track.onended = () => {
        if (active()) this.disconnect(source, "Микрофон отключён. Подключите его или выберите другой.");
      };
      if (track.readyState === "ended") { this.disconnect(source, microphoneError({ name: "NotFoundError" })); return; }

      const node = input.node = new AudioWorkletNode(context, "voice-blocks", { channelCount: 1, channelCountMode: "explicit" });
      let origin = Date.now() - context.currentTime * 1000;
      let lastMeter = -Infinity;
      let lastAt = -Infinity;
      input.lastFrame = Date.now();
      node.onprocessorerror = failed;
      node.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; frame: number }>) => {
        if (!active()) return;
        if (recovering) {
          recovering = false;
          this.onStatus(source, { state: "ready" });
        }
        current.stalled = false;
        current.lastFrame = Date.now();
        // Во время сна системные часы идут, а аудиочасы могут стоять.
        const wallOrigin = current.lastFrame - context.currentTime * 1000;
        const drift = Math.abs(wallOrigin - origin) > 1000;
        if (drift) origin = wallOrigin;
        const at = origin + data.frame * 1000 / sampleRate;
        if (drift || at - lastAt > blockMs * 2) {
          this.finish(source, current);
          current.segmenter = new Segmenter();
          lastMeter = -Infinity;
        }
        lastAt = at;
        const level = rms(data.samples);
        if (at - lastMeter >= 100) {
          lastMeter = at;
          this.onLevel(source, level);
        }
        if (this.preview) return;
        const { segmenter } = current;
        const before = segmenter.speaking;
        const phrase = segmenter.push(data.samples, at, level);
        if (before !== segmenter.speaking) this.onSpeaking(source, segmenter.speaking);
        if (phrase) this.emit({ ...phrase, source });
      };
      context.createMediaStreamSource(stream).connect(node);
      // Выход обработчика всегда нулевой, звук микрофона не дублируется в колонки.
      node.connect(context.destination);
      if (!recovering) this.onStatus(source, { state: "ready" });
    } catch (error) {
      if (!this.stopped && this.inputs.get(source) === input) this.disconnect(source, microphoneError(error));
    }
  }

  private finish(source: SpeechSource, input: Input) {
    if (!input.segmenter.speaking) return;
    this.onSpeaking(source, false);
    const phrase = input.segmenter.finish();
    if (phrase) this.emit({ ...phrase, source });
  }

  private disconnect(source: SpeechSource, message?: string) {
    const input = this.inputs.get(source);
    if (input) {
      this.inputs.delete(source);
      if (!this.stopped) this.finish(source, input);
      const { stream, node, context } = input;
      if (stream) release(stream);
      if (node) {
        node.onprocessorerror = null;
        node.port.onmessage = null;
        node.port.close();
        node.disconnect();
      }
      context.onstatechange = null;
      if (context.state !== "closed") void context.close();
      this.onLevel(source, 0);
    }
    if (message) this.onStatus(source, { state: "lost", message });
  }

  stop() {
    this.stopped = true;
    clearInterval(this.watchdog);
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.reconnectMissing);
    for (const source of sources) this.disconnect(source);
  }
}
