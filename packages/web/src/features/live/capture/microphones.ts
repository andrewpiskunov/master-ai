import { CallCapture, CallError, callEnded, release } from "./call.js";
import { sources, type Devices, type InputId } from "./devices.js";
import { blockMs, blockSize, rms, sampleRate, Segmenter, type Phrase } from "./segmenter.js";

export type Fragment = Phrase & { source: InputId };
export interface AudioSource {
  start(emit: (fragment: Fragment) => void): Promise<void>;
  stop(): void;
}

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

type Input = {
  context: AudioContext;
  stream?: MediaStream;
  node?: AudioWorkletNode;
  identity?: { deviceId: string; groupId?: string; implicit: boolean };
  lastFrame?: number;
  stalled?: boolean;
  segmenter: Segmenter;
};
export type InputStatus = { state: "waiting" | "connecting" | "ready" | "lost"; message?: string };

export class Microphones implements AudioSource {
  private inputs = new Map<InputId, Input>();
  private stopped = false;
  private closing?: () => void;
  private watchdog?: ReturnType<typeof setInterval>;
  private emit!: (fragment: Fragment) => void;

  constructor(
    private devices: Devices,
    private onLevel: (source: InputId, level: number) => void,
    private onSpeaking: (source: InputId, active: boolean) => void,
    private onStatus: (source: InputId, status: InputStatus) => void,
    private preview = false,
    private call = new CallCapture(),
  ) {}

  private predict?: (segmenter: Segmenter) => void;

  async start(emit: (fragment: Fragment) => void, predict?: (segmenter: Segmenter) => void) {
    this.emit = emit;
    this.predict = predict;
    navigator.mediaDevices?.addEventListener?.("devicechange", this.reconnectMissing);
    this.watchdog = setInterval(() => {
      for (const [source, input] of this.inputs) {
        if (input.lastFrame !== undefined && Date.now() - input.lastFrame >= 5000) {
          // После сна таймер может сработать раньше первого кадра. Даём потоку один такт.
          if (!input.stalled) { input.stalled = true; continue; }
          if (source === "call") this.disconnect(source, callEnded);
          else {
            this.disconnect(source);
            void this.reconnect(source, true);
          }
        }
      }
    }, 2000);
    if (this.devices.call) this.onStatus("call", { state: "waiting" });
    await Promise.all(sources.filter((id) => id !== "call").map((source) => this.reconnect(source)));
  }

  private reconnectMissing = () => {
    for (const source of sources) if (source !== "call") void this.reconnect(source);
  };

  async reconnect(source: InputId, recovering = false) {
    const device = this.devices[source];
    if (this.stopped || this.closing || !device || this.inputs.has(source)) return;
    this.onStatus(source, { state: "connecting", message: recovering ? "Нет кадров. Переподключаем микрофон…" : undefined });
    let input: Input | undefined;
    try {
      // У каждого входа свои часы, зависший контекст можно заменить независимо.
      const context = new AudioContext({ sampleRate });
      input = { context, segmenter: new Segmenter() };
      this.inputs.set(source, input);
      const current = input;
      const active = () => this.inputs.get(source) === current;
      const failed = () => {
        if (active()) this.disconnect(source, source === "call" ? callEnded : "Захват звука прерван. Подключите микрофон снова.");
      };
      context.onstatechange = () => {
        if (!active()) return;
        if (context.state === "closed") failed();
        else if (context.state !== "running") void context.resume().catch(failed);
      };
      void context.resume().catch(failed);
      if (source === "call") {
        // До первого await для getDisplayMedia нужно действующее нажатие.
        const { stream, ended, retained } = await this.call.open();
        if (!active()) { release(stream); return; }
        input.stream = stream;
        const audio = stream.getAudioTracks()[0];
        audio.onended = () => { if (active()) this.disconnect(source, ended()); };
        if (retained) retained.onended = () => { if (active()) this.disconnect(source, callEnded); };
        if (audio.readyState === "ended") { this.disconnect(source, ended()); return; }
      }
      const url = URL.createObjectURL(new Blob([processor], { type: "text/javascript" }));
      try { await context.audioWorklet.addModule(url); }
      finally { URL.revokeObjectURL(url); }
      if (!active()) return;
      if (!input.stream) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: {
          ...(device !== "default" && { deviceId: { exact: device } }),
          echoCancellation: true, noiseSuppression: true,
        } });
        if (!active()) { release(stream); return; }
        input.stream = stream;
        const track = stream.getAudioTracks()[0];
        const settings = track.getSettings();
        const deviceId = settings.deviceId || device;
        const { groupId } = settings;
        const implicit = device === "default";
        // У пульта несколько разных входов в одной группе. Только выбор по
        // умолчанию может скрывать тот же микрофон за другим идентификатором.
        for (const { identity } of this.inputs.values()) {
          if (identity && (identity.deviceId === deviceId ||
            ((implicit || identity.implicit) && groupId && groupId === identity.groupId))) {
            this.disconnect(source, "Выбран один микрофон для двух ролей. Выберите другой или оставьте один.");
            return;
          }
        }
        input.identity = { deviceId, groupId, implicit };
        track.onended = () => {
          if (active()) this.disconnect(source, "Микрофон отключён. Подключите его или выберите другой.");
        };
        if (track.readyState === "ended") { this.disconnect(source, microphoneError({ name: "NotFoundError" })); return; }
      }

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
          if (this.closing) { this.disconnect(source); return; }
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
        else if (source === "gm" && !this.closing && segmenter.speaking) this.predict?.(segmenter);
        if (this.closing && !segmenter.speaking) this.disconnect(source);
      };
      context.createMediaStreamSource(input.stream).connect(node);
      // Выход обработчика всегда нулевой, звук микрофона не дублируется в колонки.
      node.connect(context.destination);
      if (!recovering) this.onStatus(source, { state: "ready" });
    } catch (error) {
      if (this.stopped || this.inputs.get(source) !== input) return;
      if (source !== "call") this.disconnect(source, microphoneError(error));
      else this.disconnect(source, error instanceof CallError ? error.message :
        "Звонок не подключён. Разрешите показ вкладки со звуком и повторите.");
    }
  }

  private finish(source: InputId, input: Input) {
    if (!input.segmenter.speaking) return;
    this.onSpeaking(source, false);
    const phrase = input.segmenter.finish();
    if (phrase) this.emit({ ...phrase, source });
  }

  private disconnect(source: InputId, message?: string) {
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
    if (!this.inputs.size) this.closing?.();
  }

  get speakingCount() {
    return [...this.inputs.values()].filter((input) => input.segmenter.speaking).length;
  }

  finishAfterPhrase() {
    clearInterval(this.watchdog);
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        for (const id of this.inputs.keys()) this.disconnect(id);
      }, 5000);
      this.closing = () => { clearTimeout(timer); resolve(); };
      for (const [id, input] of this.inputs) {
        if (!input.segmenter.speaking) this.disconnect(id);
      }
      if (!this.inputs.size) this.closing();
    });
  }

  stop() {
    this.stopped = true;
    clearInterval(this.watchdog);
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.reconnectMissing);
    for (const source of sources) this.disconnect(source);
  }
}
