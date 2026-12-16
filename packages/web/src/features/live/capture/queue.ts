import type { UtteranceResult } from "@master-ai/shared";
import { ApiError } from "../../../api/client.js";
import type { Fragment } from "./microphones.js";
import { wav } from "./wav.js";
import { isPlayer } from "./devices.js";
import { rms } from "./segmenter.js";

type Packet = Omit<Fragment, "samples"> & { body: ArrayBuffer; fragmentId: string; level?: number };
export type QueueStatus = "idle" | "sending" | "retry";
const maxAge = 180_000;

// По одной очереди на источник. Срок отсчитывается от речи, включая ожидание ответа сервера.
export class SpeechQueue {
  private pending: Packet[] = [];
  private request?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private timeout?: ReturnType<typeof setTimeout>;
  private delay = 1000;
  private stopped = false;
  private drained?: () => void;
  get count() { return this.pending.length; }

  drain() {
    if (!this.count) return Promise.resolve();
    return new Promise<void>((resolve) => { this.drained = resolve; });
  }

  constructor(
    private send: (packet: Packet, signal: AbortSignal) => Promise<UtteranceResult>,
    private receive: (result: UtteranceResult) => void,
    private notify: (status: QueueStatus, lost: number, error?: unknown, lostAt?: number) => void,
    private invalidated?: (reason: "cleared" | "recipient") => void,
  ) {}

  enqueue({ samples, ...fragment }: Fragment) {
    if (this.stopped) return;
    const level = isPlayer(fragment.source) ? Math.min(1, rms(samples)) : undefined;
    this.pending.push({ ...fragment, body: wav(samples), fragmentId: crypto.randomUUID(), level });
    if (!this.request && !this.timer) void this.next();
  }

  private async next() {
    this.timer = undefined;
    let lost = 0;
    let lostAt: number | undefined;
    while (this.pending.length && this.pending[0].endedAt + maxAge <= Date.now()) {
      lostAt = this.pending.shift()!.endedAt;
      this.delay = 1000;
      lost++;
    }
    const packet = this.pending[0];
    this.notify(packet ? "sending" : "idle", lost, undefined, lostAt);
    if (!packet) { this.drained?.(); return; }
    const controller = this.request = new AbortController();
    const remaining = () => packet.endedAt + maxAge - Date.now();
    this.timeout = setTimeout(() => controller.abort(), Math.min(65_000, remaining()));
    let result: UtteranceResult;
    try {
      result = await this.send(packet, controller.signal);
    } catch (error) {
      if (this.stopped) return;
      if (error instanceof ApiError && error.status === 409) {
        this.stop();
        this.invalidated?.("recipient");
        return;
      }
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
        this.pending.shift();
        this.delay = 1000;
        this.notify("idle", 1, error, packet.endedAt);
        this.timer = setTimeout(() => void this.next(), 0);
        return;
      }
      this.notify("retry", 0, error);
      this.timer = setTimeout(() => void this.next(), Math.min(remaining(), this.delay));
      this.delay = Math.min(8000, this.delay * 2);
      return;
    } finally {
      clearTimeout(this.timeout);
      this.request = undefined;
    }
    if (this.stopped) return;
    if (result.skipped === "cleared") {
      this.stop();
      this.invalidated?.("cleared");
      return;
    }
    this.pending.shift();
    this.delay = 1000;
    if (result.utterance) this.receive(result);
    void this.next();
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.timeout);
    this.request?.abort();
    this.notify("idle", this.pending.length, undefined, this.pending.at(-1)?.endedAt);
    this.pending = [];
    this.drained?.();
  }
}
