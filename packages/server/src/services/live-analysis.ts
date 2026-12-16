import { mergeGameLog, type Document, type LiveAnalysis, type LiveEvent } from "@master-ai/shared";
import type { RouteDependencies } from "../routes/dependencies.js";
import { buildLiveContext } from "./live-context.js";
import { parseLiveResponse, sameEvent } from "./live-response.js";

type Dependencies = Pick<RouteDependencies,
  "liveSvc" | "campaignsSvc" | "documentsSvc" | "conversationsSvc" | "systemsSvc" | "llmFor" | "trackUsage">;

export class LiveAnalysisService {
  private running = new Set<string>();
  private started = new Map<string, number>();

  constructor(private deps: Dependencies) {}

  private newEvents(session: Document, candidates: Omit<LiveEvent, "id">[]) {
    const { liveSvc, conversationsSvc } = this.deps;
    const result: Omit<LiveEvent, "id">[] = [];
    if (!candidates.length) return result;
    const conv = conversationsSvc.getOrCreateForDocument(session.campaignId, session.id);
    const recent = mergeGameLog(conversationsSvc.listMessages(conv.id), liveSvc.events(session.id)).slice(-12);
    for (const event of candidates) {
      if ([...recent, ...result].some((e) => sameEvent(e.title, event.title))) continue;
      result.push(event);
      if (result.length === 2) break;
    }
    return result;
  }

  async analyze(session: Document, force = false, signal?: AbortSignal, now = Date.now()): Promise<LiveAnalysis> {
    const { liveSvc, campaignsSvc, documentsSvc, systemsSvc, llmFor, trackUsage } = this.deps;
    const { id, campaignId } = session;
    const scene = liveSvc.scene(id);
    const result: LiveAnalysis = {
      status: "idle", message: "", moment: null, scene, hints: [], events: [], utterances: [],
      pending: 0, retryAfterMs: null, sceneChecked: false,
    };
    if (this.running.has(id)) return { ...result, status: "busy" };
    const settings = liveSvc.settings(id);
    const since = new Date(now - 180_000).toISOString();
    result.utterances = liveSvc.expireUtterances(id, since);
    const last = this.started.get(id);
    // Браузер отсчитывает тот же интервал сам. Секунда запаса нужна, чтобы запрос, пришедший
    // чуть раньше из-за сети, не потерял свежую речь.
    if (!force && last !== undefined && now - last < settings.intervalSec * 1000 - 1000) return result;
    const recent = liveSvc.recentUtterances(id, since);
    const pending = recent.filter((u) => u.relevant === null);
    if (!force && !pending.length) return result;

    this.running.add(id);
    try {
      signal?.throwIfAborted();
      const campaign = campaignsSvc.get(campaignId);
      if (!campaign) return { ...result, status: "failed", message: "Кампания не найдена. Обновите страницу." };
      const context = buildLiveContext(systemsSvc, campaign, session, documentsSvc.listByCampaign(campaignId),
        scene, settings, pending.length ? pending : recent.filter((u) => u.relevant).slice(-3));
      this.started.set(id, now);
      const stream = llmFor(campaignId, "fast").complete(context.input, { ...trackUsage(campaignId, "live"), signal });
      let text = "";
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        text += chunk;
        if (text.length > 64_000) throw new Error("Слишком длинный ответ");
      }
      signal?.throwIfAborted();

      // Во время запроса мастер мог исправить или удалить расшифровку.
      // Новые реплики в ответ не подмешиваем, правки мастера не затираем.
      const current = new Map(liveSvc.recentUtterances(id, since).map((u) => [u.id, u]));
      for (const u of context.included) {
        const saved = current.get(u.id);
        if (!saved || saved.text !== u.text || saved.relevant !== u.relevant) {
          return { ...result, status: "failed", message: "Расшифровка изменилась. Повторите анализ." };
        }
        u.speaker = saved.speaker;
      }
      const latest = liveSvc.settings(id);
      const parsed = parseLiveResponse(text, context, scene, {
        ...settings, journal: latest.journal && settings.journal, hints: latest.hints && settings.hints,
      }, new Date(now).toISOString());
      const events = this.newEvents(session, parsed.events);
      const saved = liveSvc.saveAnalysis(id, parsed.scene, parsed.changes, events);
      return {
        ...result, status: "done", sceneChecked: parsed.changes.some((u) => u.relevant), moment: parsed.moment, scene: parsed.scene, hints: parsed.hints,
        events: saved.events, utterances: [...result.utterances, ...saved.utterances],
      };
    } catch {
      // Ошибки провайдера и JSON могут содержать речь. Не передаём их в ответ или журнал сервера.
      const message = signal?.aborted ? "Анализ отменён." : "Не удалось разобрать сцену. Повторите анализ или проверьте настройки нейросети.";
      return { ...result, status: "failed", message };
    } finally {
      this.running.delete(id);
    }
  }
}
