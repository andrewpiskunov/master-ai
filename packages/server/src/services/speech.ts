import { z } from "zod";
import { isLocalSpeechServer, type SpeechUpdate } from "@master-ai/shared";

export type SpeechConfig = SpeechUpdate | { recognize: (pcm: Buffer | undefined, signal: AbortSignal) => Promise<string> };
export class SpeechError extends Error {
  constructor(message: string, readonly permanent = false) { super(message); }
}

const transcription = z.union([
  z.object({ text: z.string() }),
  z.object({ segments: z.array(z.object({ text: z.string() })) }).transform(({ segments }) => ({
    text: segments.map((segment) => segment.text.trim()).join(" "),
  })),
]);

function parseResponse(body: string, json: boolean, key?: string | null): string {
  const invalid = new SpeechError("Не удалось прочитать ответ распознавания. Проверьте путь к API и модель.", true);
  let text = body.trim();
  if (json || /^[{[]/.test(text)) {
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw invalid; }
    const result = transcription.safeParse(value);
    if (!result.success) throw invalid;
    text = result.data.text.trim();
  }
  if (/^<(?:!doctype|html)/i.test(text) || (key && text.includes(key))) throw invalid;
  return text;
}

function statusError(status: number, body: string): SpeechError {
  if (status === 401 || status === 403) return new SpeechError("Сервер отклонил ключ API. Проверьте ключ распознавания.", true);
  if (status === 408 || status === 504) return timeoutError();
  if ([400, 404, 422].includes(status) && /model|модел/i.test(body)) {
    return new SpeechError("Неизвестная модель распознавания. Проверьте её название.", true);
  }
  if (status === 404) return new SpeechError("Не найден путь распознавания. Проверьте путь к API и название модели.", true);
  if (status === 429) return new SpeechError("Сервер распознавания перегружен. Повторите позже.");
  return new SpeechError("Сервер не распознал звук (HTTP " + status + "). Проверьте адрес, путь и модель.", status < 500);
}

function timeoutError() {
  return new SpeechError("Превышено время ожидания распознавания. Повторите попытку или выберите более быструю модель.");
}

// Браузер держит по одному запросу от входа. FIFO ставит его следующую
// фразу после всех остальных ожидающих входов.
class SpeechSlots {
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(private limit: number) {}

  get busy() { return this.active >= this.limit; }

  async acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    if (this.active + this.waiting.length >= 8) throw new SpeechError("Очередь распознавания заполнена. Выберите более быструю модель.");
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(signal.reason);
      };
      this.waiting.push(start);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
}

export class SpeechClient {
  private local = new SpeechSlots(1);
  private remote = new SpeechSlots(2);
  get localBusy() { return this.local.busy; }

  async transcribe(config: SpeechConfig, audio: Buffer | undefined, prompt: string, client: AbortSignal, timeoutMs = 60_000): Promise<string> {
    const signal = AbortSignal.any([client, AbortSignal.timeout(timeoutMs)]);
    const slots = "recognize" in config || isLocalSpeechServer(new URL(config.settings.baseUrl)) ? this.local : this.remote;
    try {
      await slots.acquire(signal);
      try {
        signal.throwIfAborted();
        if ("recognize" in config) return await config.recognize(audio, signal);
        if (!audio) throw new SpeechError("Выберите локальную модель.");
        return await this.send(config, audio, prompt, signal);
      } finally {
        slots.release();
      }
    } catch (error) {
      if (client.aborted) throw new SpeechError("Распознавание отменено.");
      if (signal.aborted) throw timeoutError();
      if (error instanceof SpeechError) throw error;
      throw new SpeechError("Сервис распознавания недоступен. Проверьте адрес и соединение.");
    }
  }

  private async send({ settings, apiKey }: SpeechUpdate, wav: Buffer, prompt: string, signal: AbortSignal) {
    const url = new URL(settings.baseUrl);
    url.pathname = url.pathname.replace(/\/+$/, "") + settings.path;
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav");
    form.set("model", settings.model);
    if (settings.language) form.set("language", settings.language);
    form.set("prompt", prompt);
    form.set("response_format", "json");

    for (let attempt = 0; ; attempt++) {
      let response: Response;
      let body: string;
      try {
        // Перенаправление может отправить звук на другой хост даже без заголовка авторизации.
        response = await fetch(url, {
          method: "POST", signal, body: form, redirect: "manual",
          headers: apiKey ? { Authorization: "Bearer " + apiKey } : {},
        });
        body = await response.text();
      } catch (error) {
        if (signal.aborted || attempt > 0) throw error;
        continue;
      }
      if (!response.ok) throw statusError(response.status, body);
      const json = response.headers.get("content-type")?.includes("json") ?? false;
      return parseResponse(body, json, apiKey);
    }
  }
}
