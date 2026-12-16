import type { LiveAnalysis, SpeechSource } from "@master-ai/shared";

// Новые реплики во время запроса остаются на следующий цикл. Пауза нужна на обоих входах.
export class Analysis {
  private speaking = new Set<SpeechSource>();
  private fresh = false;
  private freshUntil = 0;
  private lastStart = -Infinity;
  private retryAt = 0;
  private backoff = 30_000;
  private timer?: ReturnType<typeof setTimeout>;
  private request?: AbortController;

  constructor(
    private intervalSec: number,
    private analyze: (force: boolean, signal: AbortSignal) => Promise<LiveAnalysis>,
    private onResult: (result: LiveAnalysis) => void,
    private status: (busy: boolean, error: string) => void,
  ) {}

  interval(seconds: number) {
    this.intervalSec = seconds;
    this.schedule();
  }

  get isSpeaking() { return this.speaking.size > 0; }

  speech(source: SpeechSource, active: boolean) {
    if (active) this.speaking.add(source);
    else this.speaking.delete(source);
    this.schedule();
  }

  received(endedAt = Date.now()) {
    this.fresh = true;
    this.freshUntil = Math.max(this.freshUntil, endedAt + 180_000);
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.fresh || this.request || this.speaking.size) return;
    const next = Math.max(this.lastStart + Math.max(20, this.intervalSec) * 1000, this.retryAt);
    this.timer = setTimeout(() => void this.run(false), Math.max(0, next - Date.now()));
  }

  async run(force: boolean) {
    if (this.request || (!force && (!this.fresh || this.speaking.size))) return;
    clearTimeout(this.timer);
    const controller = this.request = new AbortController();
    const hadSpeech = this.fresh;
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
        this.retryAt = Date.now() + (result.retryAfterMs || 2000);
        this.fresh ||= hadSpeech;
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
    } catch {
      failed = true;
      error = "Нет ответа от ИИ. Проверьте подключение и повторите запрос.";
    } finally {
      clearTimeout(timeout);
      if (this.request === controller) {
        if (failed) {
          this.lastStart = start;
          if (hadSpeech || this.fresh) {
            this.retryAt = Math.max(this.retryAt, Date.now() + this.backoff);
            this.backoff = Math.min(120_000, this.backoff * 2);
            this.fresh = this.retryAt < this.freshUntil;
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
    this.request?.abort();
    this.request = undefined;
    this.speaking.clear();
    this.fresh = false;
    this.freshUntil = this.retryAt = 0;
    this.backoff = 30_000;
    this.status(false, "");
  }
}
