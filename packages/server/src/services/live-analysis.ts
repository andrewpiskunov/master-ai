import { parseCombat, tableScene, type Document, type LiveAnalysis, type LiveEvent } from "@master-ai/shared";
import { readSituation } from "./situations.js";
import type { RouteDependencies } from "../routes/dependencies.js";
import { buildLiveContext } from "./live-context.js";
import { parseLiveResponse, sameEvent } from "./live-response.js";
import { sceneKey } from "./table-context.js";

type Dependencies = Pick<RouteDependencies,
  "liveSvc" | "campaignsSvc" | "documentsSvc" | "conversationsSvc" | "systemsSvc" | "llmFor" | "trackUsage">;

async function collect(stream: AsyncIterable<string>, signal: AbortSignal) {
  let text = "";
  for await (const chunk of stream) {
    signal.throwIfAborted();
    text += chunk;
    if (text.length > 64_000) throw new Error("Слишком длинный ответ");
  }
  return text;
}

export class LiveAnalysisService {
  private running = new Set<string>();
  private started = new Map<string, number>();

  constructor(private deps: Dependencies) {}

  private newEvents(session: Document, candidates: Omit<LiveEvent, "id">[]) {
    const { liveSvc, conversationsSvc } = this.deps;
    const result: Omit<LiveEvent, "id">[] = [];
    if (!candidates.length) return result;
    const conv = conversationsSvc.getOrCreateForDocument(session.campaignId, session.id);
    const recent = liveSvc.recentEventTitles(session.id, conv.id, 12);
    for (const event of candidates) {
      if (recent.some((title) => sameEvent(title, event.title))) continue;
      result.push(event);
      recent.push(event.title);
      if (result.length === 2) break;
    }
    return result;
  }

  async analyze(session: Document, force = false, signal?: AbortSignal, now = Date.now()): Promise<LiveAnalysis> {
    const { liveSvc, campaignsSvc, documentsSvc, systemsSvc, llmFor, trackUsage } = this.deps;
    const { id, campaignId } = session;
    const scene = liveSvc.scene(id);
    const settings = liveSvc.settings(id);
    const interval = settings.intervalSec * 1000;
    const start = Date.now();
    const since = new Date(now - Math.max(180_000, 2 * interval)).toISOString();
    const busy = this.running.has(id);
    const epoch = liveSvc.epoch(id);
    const expired = busy ? [] : liveSvc.expireUtterances(id, since);
    const result = (status: LiveAnalysis["status"], message = ""): LiveAnalysis => {
      const pending = liveSvc.pendingCount(id);
      const currentTime = now + (Date.now() - start);
      const delay = (this.started.get(id) ?? -Infinity) + interval - currentTime;
      return {
        status, message, moment: null, scene: liveSvc.scene(id), hints: [], events: [],
        utterances: expired.length && liveSvc.epoch(id) !== epoch ? [] : expired,
        pending, retryAfterMs: pending || status === "busy" ? Math.max(status === "busy" ? 1000 : 0, delay) : null,
        sceneChecked: false,
      };
    };
    if (busy) return result("busy");
    // Итог завершённой встречи уже собран. Ответ всё равно не применится, поэтому модель не вызываем.
    if (session.status === "played") {
      return result("failed", "Встреча уже завершена. Откройте следующую сессию или верните этой статус «Запланировано».");
    }
    const last = this.started.get(id);
    if (!force && last !== undefined && now - last < interval) return result("idle");
    const recent = liveSvc.recentUtterances(id, since);
    const pending = recent.filter((u) => u.relevant === null);
    if (!force && !pending.length) return result("idle");
    const history = recent.filter((u) => u.relevant && Date.parse(u.startedAt) >= now - 180_000);

    this.running.add(id);
    const timeout = new AbortController();
    const stop = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      stop.throwIfAborted();
      const campaign = campaignsSvc.get(campaignId);
      if (!campaign) return result("failed", "Кампания не найдена. Обновите страницу.");
      const conversation = this.deps.conversationsSvc.getOrCreateForDocument(campaignId, id);
      const journal = liveSvc.recentEventTitles(id, conversation.id, 8);
      const context = buildLiveContext(systemsSvc, campaign, session, documentsSvc.listByCampaign(campaignId),
        scene, settings, pending, history, force, journal);
      this.started.set(id, now);
      timer = setTimeout(() => timeout.abort(), 60_000);
      const stream = llmFor(campaignId, "fast").complete(context.input, { ...trackUsage(campaignId, "live"), signal: stop });
      // Освобождаем очередь и при зависшем провайдере, который не завершил поток по сигналу.
      const cancelled = new Promise<never>((_, reject) => {
        stop.addEventListener("abort", () => reject(stop.reason), { once: true });
      });
      const text = await Promise.race([collect(stream, stop), cancelled]);
      stop.throwIfAborted();

      const currentSession = documentsSvc.get(id);
      const combatEnded = !!session.fields.combat && (!currentSession?.fields.combat ||
        (parseCombat(session.fields.combat).combatants.length > 0 && !parseCombat(currentSession.fields.combat).combatants.length));
      if (currentSession?.type !== "session" || currentSession.status === "played" || combatEnded) {
        return result("failed", "Бой или сессия завершены. Ответ нейросети не применён.");
      }
      if (liveSvc.epoch(id) !== epoch) return result("failed", "Расшифровка удалена. Ответ нейросети не применён.");

      // Новые реплики ждут следующей порции, правки мастера не затираем.
      const current = new Map(liveSvc.recentUtterances(id, since).map((u) => [u.id, u]));
      for (const u of [...context.included, ...context.history]) {
        const saved = current.get(u.id);
        if (!saved || saved.text !== u.text || saved.relevant !== u.relevant) {
          return result("failed", "Расшифровка изменилась. Повторите анализ.");
        }
        u.speaker = saved.speaker;
        u.speakerEdited = saved.speakerEdited;
      }
      const latest = liveSvc.settings(id);
      const parsed = parseLiveResponse(text, context, scene, {
        ...settings, journal: latest.journal && settings.journal, hints: latest.hints && settings.hints,
      }, new Date(now).toISOString());
      if (context.included.length && !parsed.changes.length) {
        return result("failed", "Нейросеть не распознала номера реплик. Повторите анализ.");
      }
      // Пока ждали модель, за столом могла уже начаться другая сцена.
      // Сохраняем разбор реплик, но не проигрываем тот же переход повторно.
      const currentScene = liveSvc.scene(id);
      const signal = currentScene.lastSignal;
      const stale = currentSession.updatedAt !== session.updatedAt || sceneKey(currentScene) !== sceneKey(scene);
      const covered = signal && context.included.some((line) => line.id === signal.id || line.endedAt <= signal.at);
      const classify = (title: string) => readSituation(title, "", { previous: scene.scene, journal }, currentScene);
      const events = this.newEvents(session, parsed.events.filter((event) => {
        const { cue } = classify(event.title);
        if (!cue) return true;
        if (stale) return false;
        if (!signal) return true;
        if (event.at <= signal.at) return false;
        return cue.key !== signal.key || Date.parse(event.at) - Date.parse(signal.at) >= 30_000;
      }));
      const transition = events.map((event, index) => ({ index, at: event.at, ...classify(event.title) }))
        .filter((entry) => entry.cue).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
      const cue = transition?.cue;
      // Позднее по времени событие может относиться к той же порции речи.
      // Если переход уже был, принимаем уточнения по этой же сцене без повтора.
      // Нейтральная реплика в следующей порции не отменяет последний
      // переход. Для новой обстановки нужен факт с новым сигналом.
      const anchored = !!signal && (covered || signal.key !== "dismissed");
      const local = stale || (anchored && !cue);
      const checked = !local && (!!cue || parsed.sceneChecked);
      const sameScene = !stale && anchored && parsed.sceneChecked && parsed.scene.scene === currentScene.scene;
      const present = [...new Set([...parsed.scene.documents, ...currentScene.documents])].slice(0, 20);
      const next = cue ? {
        ...tableScene(cue, transition?.details?.site !== currentScene.details?.site ? parsed.scene.documents : present),
        details: transition?.details,
        summary: parsed.scene.summary && parsed.scene.summary !== scene.summary && parsed.scene.scene === cue.scene
          ? parsed.scene.summary : cue.title,
      } : parsed.scene;
      const update = checked ? { ...next, lastSignal: signal } : sameScene ?
        { ...currentScene, summary: parsed.scene.summary, documents: present } : undefined;
      const saved = liveSvc.saveAnalysis(id, update, parsed.changes, events,
        transition && cue ? { index: transition.index, key: cue.key } : undefined);
      return {
        ...result("done"), sceneChecked: checked, moment: local ? null : cue?.moment ?? parsed.moment, hints: stale ? [] : parsed.hints,
        ...(!stale && parsed.actions.length && { plan: { version: session.updatedAt, actions: parsed.actions } }),
        events: saved.events, utterances: [...expired, ...saved.utterances],
      };
    } catch {
      // Ошибки провайдера и JSON могут содержать речь. Не передаём их в ответ или журнал сервера.
      if (timeout.signal.aborted) return result("failed", "Нейросеть не ответила за 60 секунд. Повторите анализ или выберите быструю модель.");
      return result("failed", signal?.aborted ? "Анализ отменён." : "Не удалось разобрать сцену. Повторите анализ или проверьте настройки нейросети.");
    } finally {
      clearTimeout(timer);
      this.running.delete(id);
    }
  }
}
