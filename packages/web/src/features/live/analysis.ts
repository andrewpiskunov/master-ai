import type { LiveAnalysis, SpeechSource } from "@master-ai/shared";

// Новые реплики во время запроса остаются на следующий цикл. Пауза нужна на обоих входах.
export class Analysis {
  private speaking = new Set<SpeechSource>();
  private fresh = false;
  private lastStart = -Infinity;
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

  speech(source: SpeechSource, active: boolean) {
    if (active) this.speaking.add(source);
    else this.speaking.delete(source);
    this.schedule();
  }

  received() {
    this.fresh = true;
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.fresh || this.request || this.speaking.size) return;
    const wait = this.lastStart + this.intervalSec * 1000 - Date.now();
    this.timer = setTimeout(() => void this.run(false), Math.max(0, wait));
  }

  async run(force: boolean) {
    if (this.request || (!force && (!this.fresh || this.speaking.size))) return;
    clearTimeout(this.timer);
    const controller = this.request = new AbortController();
    const hadSpeech = this.fresh;
    this.fresh = false;
    this.lastStart = Date.now();
    this.status(true, "");
    let error = "";
    try {
      const result = await this.analyze(force, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "done") this.onResult(result);
      if (result.status === "busy") {
        this.fresh ||= hadSpeech;
        error = "Анализ ещё идёт. Дождитесь ответа.";
      }
      if (result.status === "failed") error = result.message || "Анализ не удался. Повторите запрос.";
    } catch {
      error = "Нет ответа от ИИ. Проверьте подключение и повторите запрос.";
    } finally {
      if (!controller.signal.aborted) {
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
    this.status(false, "");
  }
}
