import type { UtteranceResult } from "@master-ai/shared";
import type { Fragment } from "./microphones.js";
import { wav } from "./wav.js";

type Packet = Omit<Fragment, "samples"> & { body: ArrayBuffer };
export type QueueStatus = "idle" | "sending" | "retry";
const maxAge = 60_000;

// По одной очереди на источник. Срок отсчитывается от речи, включая ожидание ответа сервера.
export class SpeechQueue {
  private pending: Packet[] = [];
  private request?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private timeout?: ReturnType<typeof setTimeout>;
  private delay = 1000;
  private stopped = false;

  constructor(
    private send: (packet: Packet, signal: AbortSignal) => Promise<UtteranceResult>,
    private receive: (result: UtteranceResult) => void,
    private notify: (status: QueueStatus, lost: number, error?: unknown) => void,
  ) {}

  enqueue({ samples, ...fragment }: Fragment) {
    if (this.stopped) return;
    this.pending.push({ ...fragment, body: wav(samples) });
    if (!this.request && !this.timer) void this.next();
  }

  private async next() {
    this.timer = undefined;
    let lost = 0;
    while (this.pending.length && this.pending[0].endedAt + maxAge <= Date.now()) {
      this.pending.shift();
      this.delay = 1000;
      lost++;
    }
    const packet = this.pending[0];
    this.notify(packet ? "sending" : "idle", lost);
    if (!packet) return;
    const controller = this.request = new AbortController();
    const remaining = () => packet.endedAt + maxAge - Date.now();
    this.timeout = setTimeout(() => controller.abort(), remaining());
    let result: UtteranceResult;
    try {
      result = await this.send(packet, controller.signal);
    } catch (error) {
      if (this.stopped) return;
      this.notify("retry", 0, error);
      this.timer = setTimeout(() => void this.next(), Math.min(remaining(), this.delay));
      this.delay = Math.min(8000, this.delay * 2);
      return;
    } finally {
      clearTimeout(this.timeout);
      this.request = undefined;
    }
    if (this.stopped) return;
    this.pending.shift();
    this.delay = 1000;
    if (result.utterance) this.receive(result);
    void this.next();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.timeout);
    this.request?.abort();
    this.notify("idle", this.pending.length);
    this.pending = [];
  }
}
