import { OpenAIProvider } from "../packages/server/src/llm/openai.js";

export function replayApi(args: string[], env: NodeJS.ProcessEnv) {
  if (!args.includes("--api")) return;
  if (args.some((arg) => /^--real(=|$)/.test(arg))) throw new Error("Выберите один режим, --api или --real.");
  const baseUrl = env.LIVE_API_BASE_URL?.trim();
  const apiKey = env.LIVE_API_KEY?.trim();
  const model = env.LIVE_API_MODEL?.trim();
  if (!baseUrl || !apiKey || !model) {
    throw new Error("Для --api задайте LIVE_API_BASE_URL, LIVE_API_KEY и LIVE_API_MODEL.");
  }
  const url = URL.parse(baseUrl);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Проверьте LIVE_API_BASE_URL. Нужен адрес HTTP или HTTPS без ключа и параметров.");
  }
  return new OpenAIProvider({ baseUrl, apiKey, model });
}

export function latencySummary(durations: number[]) {
  if (!durations.length) return "Нет успешных запросов для замера задержки.";
  const sorted = [...durations].sort((a, b) => a - b);
  const n = sorted.length;
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  const p90 = sorted[Math.ceil(n * 0.9) - 1];
  return `Задержка анализа · медиана ${Math.round(median)} мс · P90 ${Math.round(p90)} мс (успешных запросов ${n})`;
}
