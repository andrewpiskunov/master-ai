import type { LiveAnalysis } from "@master-ai/shared";
import type { InputId } from "./capture/devices.js";

// Новые реплики во время запроса остаются на следующий цикл. Пауза нужна на всех входах.
export class Analysis {
  private speaking = new Set<InputId>();
  private recognizing = new Set<InputId>();
  private waiting = false;
  private urgent = false;
  private lastUrgent = -Infinity;
  // Остаток обычного интервала срочный вопрос не ждёт, а паузу после сбоя и занятости соблюдает.
  private urgentAt = 0;
  private fresh = false;
  private freshUntil = 0;
  private lastStart = -Infinity;
  private retryAt = 0;
  private backoff = 30_000;
  private timer?: ReturnType<typeof setTimeout>;
  private request?: AbortController;
  private running?: Promise<LiveAnalysis | undefined>;
  private finishing = false;
  private wake?: () => void;

  constructor(
    private intervalSec: number,
    private analyze: (force: boolean, signal: AbortSignal) => Promise<LiveAnalysis>,
    private onResult: (result: LiveAnalysis) => void,
    private status: (busy: boolean, error: string) => void,
    private onWait?: (waiting: boolean) => void,
  ) {}

  interval(seconds: number) {
    this.intervalSec = seconds;
    this.schedule();
  }

  get isSpeaking() { return this.speaking.size > 0; }

  speech(source: InputId, active: boolean) {
    if (active) this.speaking.add(source);
    else this.speaking.delete(source);
    this.schedule();
  }

  recognition(source: InputId, active: boolean) {
    if (active) this.recognizing.add(source);
    else this.recognizing.delete(source);
    if (this.waiting && !this.recognizing.size && !this.isSpeaking && !this.request) this.finishWait();
    else if (this.waiting) this.schedule();
  }

  ask(previous = false) {
    if (this.finishing) return;
    if (!previous && (this.isSpeaking || this.recognizing.size)) {
      this.waiting = true;
      this.onWait?.(true);
      this.schedule();
    } else if (!this.request) {
      this.cancelWait();
      return this.run(true);
    }
  }

  private cancelWait() {
    if (this.waiting) this.onWait?.(false);
    this.waiting = false;
  }

  private finishWait() {
    this.cancelWait();
    if (this.fresh) void this.run(true);
    else this.status(false, "Фразу не удалось распознать. Повторите её или запросите подсказку ещё раз.");
  }

  received(endedAt = Date.now(), urgent = false) {
    this.fresh = true;
    this.urgent ||= urgent;
    this.freshUntil = Math.max(this.freshUntil, endedAt + 180_000);
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.finishing || this.request || this.speaking.size) return;
    if (this.waiting) {
      // Захват сообщает о паузе перед постановкой фрагмента в очередь распознавания.
      if (!this.recognizing.size) this.timer = setTimeout(() => this.finishWait(), 0);
      return;
    }
    if (!this.fresh) return;
    if (this.urgent) {
      this.timer = setTimeout(() => {
        this.lastUrgent = Date.now();
        void this.run(true);
      }, Math.max(0, this.lastUrgent + 8000 - Date.now(), this.urgentAt - Date.now()));
      return;
    }
    const next = Math.max(this.lastStart + Math.max(20, this.intervalSec) * 1000, this.retryAt);
    this.timer = setTimeout(() => void this.run(false), Math.max(0, next - Date.now()));
  }

  async run(force: boolean) {
    if (this.finishing || this.request || (!force && (!this.fresh || this.speaking.size))) return;
    this.running = this.execute(force);
    await this.running;
  }

  hold() {
    this.finishing = true;
    this.cancelWait();
    clearTimeout(this.timer);
  }

  async finish(pending = false) {
    // Активный запрос уже взял свою порцию. После него разбираем только остаток.
    if (this.request) await this.running;
    else this.fresh ||= pending;
    while (this.finishing && this.fresh) {
      const result = await this.execute(true);
      if (!result || result.status === "failed") return false;
      if (this.finishing && (result.status === "busy" || result.status === "idle") && this.fresh) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          this.timer = setTimeout(resolve, 1000);
        });
      }
    }
    return this.finishing;
  }

  private async execute(force: boolean) {
    clearTimeout(this.timer);
    const controller = this.request = new AbortController();
    const hadSpeech = this.fresh;
    const wasUrgent = this.urgent;
    this.urgent = false;
    this.fresh = false;
    const start = Date.now();
    this.status(true, "");
    let error = "";
    let failed = false;
    // Прерываем ожидание и при зависшем чтении тела ответа. Сервер ограничивает запрос минутой.
    const timeout = setTimeout(() => controller.abort(), 65_000);
    try {
      const result = await Promise.race([
        this.analyze(force, controller.signal),
        new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })),
      ]);
      if (this.request !== controller) return;
      this.onResult(result);
      this.retryAt = Date.now() + (result.retryAfterMs ?? 0);
      if (result.status === "busy") {
        this.urgentAt = this.retryAt = Date.now() + (result.retryAfterMs || 2000);
        this.fresh ||= hadSpeech;
        this.urgent ||= wasUrgent && hadSpeech;
        error = "Анализ ещё идёт. Дождитесь ответа.";
      }
      if (result.pending > 0) {
        this.fresh = true;
        if (result.status === "idle" && !result.retryAfterMs) this.retryAt = Date.now() + 2000;
      }
      if (result.status === "failed") {
        failed = true;
        error = result.message || "Анализ не удался. Повторите запрос.";
      } else if (result.status === "done") {
        this.lastStart = start;
        this.backoff = 30_000;
      }
      return result;
    } catch {
      failed = true;
      error = "Нет ответа от ИИ. Проверьте подключение и повторите запрос.";
    } finally {
      clearTimeout(timeout);
      if (this.request === controller) {
        if (failed) {
          this.lastStart = start;
          if (hadSpeech || this.fresh) {
            this.urgentAt = this.retryAt = Math.max(this.retryAt, Date.now() + this.backoff);
            this.backoff = Math.min(120_000, this.backoff * 2);
            this.fresh = this.finishing || this.retryAt < this.freshUntil;
          }
        }
        this.request = undefined;
        this.status(false, error);
        this.schedule();
      }
    }
  }

  stop() {
    clearTimeout(this.timer);
    this.finishing = false;
    this.wake?.();
    this.wake = undefined;
    this.running = undefined;
    this.request?.abort();
    this.request = undefined;
    this.speaking.clear();
    this.recognizing.clear();
    this.cancelWait();
    this.urgent = false;
    this.fresh = false;
    this.freshUntil = this.retryAt = this.urgentAt = 0;
    this.backoff = 30_000;
    this.status(false, "");
  }
}
