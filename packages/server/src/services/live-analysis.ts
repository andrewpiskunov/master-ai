import {
  activeMode, parseCombat, stripChoicePrompts, stripLogFence, tableReply, tableScene,
  type Document, type LiveAnalysis, type LiveEvent, type Utterance,
} from "@master-ai/shared";
import { readSituation } from "./situations.js";
import type { RouteDependencies } from "../routes/dependencies.js";
import { buildLiveContext } from "./live-context.js";
import { parseLiveResponse, sameEvent } from "./live-response.js";
import { sceneKey } from "./table-context.js";

type Dependencies = Pick<RouteDependencies,
  "liveSvc" | "campaignsSvc" | "documentsSvc" | "conversationsSvc" | "systemsSvc" | "directorSvc" | "suggestionActions" | "llmFor" | "trackUsage">;

async function collect(stream: AsyncIterable<string>, signal: AbortSignal) {
  let text = "";
  for await (const chunk of stream) {
    signal.throwIfAborted();
    text += chunk;
    if (text.length > 64_000) throw new Error("Слишком длинный ответ");
  }
  return text;
}

// Запись журнала и реплика проходят один и тот же разбор.
function noteLine(sessionId: string, { id, at, text }: { id: string; at: string; text: string }): Utterance {
  return { id, sessionId, source: "gm", speaker: "запись в журнале", startedAt: at, endedAt: at, text, relevant: null };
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
    const recent = [...liveSvc.recentEventTitles(session.id, conv.id, 12), ...this.deps.directorSvc.pendingFacts(session.id)];
    for (const event of candidates) {
      if (recent.some((title) => sameEvent(title, event.title))) continue;
      result.push(event);
      recent.push(event.title);
      if (result.length === 2) break;
    }
    return result;
  }

  async analyze(session: Document, force = false, signal?: AbortSignal, now = Date.now(), lull = false): Promise<LiveAnalysis> {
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
        status, message, moment: null, scene: liveSvc.scene(id), suggested: 0, events: [],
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
    const speech = recent.filter((u) => u.relevant === null);
    const notes = liveSvc.newNotes(id, since).map((note) => noteLine(id, note));
    const noteIds = new Set(notes.map((note) => note.id));
    const pending = notes.length ? [...speech, ...notes].sort((a, b) => a.startedAt.localeCompare(b.startedAt)) : speech;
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
      const journal = [...this.deps.directorSvc.pendingFacts(id).slice(-4).reverse(), ...liveSvc.recentEventTitles(id, conversation.id, 8)].slice(0, 8);
      // Без микрофона происходящее видно только по переписке мастера с ИИ.
      const chat = recent.length ? [] : liveSvc.lastMessages(conversation.id, 6).flatMap(({ role, content }) => {
        const text = tableReply(stripChoicePrompts(stripLogFence(content))).text.replace(/\s+/g, " ").trim().slice(0, 300);
        return text ? [(role === "user" ? "Мастер: " : "ИИ: ") + text] : [];
      });
      const context = buildLiveContext(systemsSvc, campaign, session, documentsSvc.listByCampaign(campaignId),
        scene, settings, pending, history, force, journal, { lull, chat, mentioned: this.deps.directorSvc.mentioned(id) });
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
        if (noteIds.has(u.id)) continue;
        const saved = current.get(u.id);
        if (!saved || saved.text !== u.text || saved.relevant !== u.relevant) {
          return result("failed", "Расшифровка изменилась. Повторите анализ.");
        }
        u.speaker = saved.speaker;
        u.speakerEdited = saved.speakerEdited;
      }
      const latest = liveSvc.settings(id);
      const noted = activeMode(latest, "note");
      const parsed = parseLiveResponse(text, { ...context, notes: noteIds }, scene, {
        ...settings, journal: noted !== "off" && activeMode(settings, "note") !== "off", hints: latest.hints && settings.hints,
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
      const saved = liveSvc.saveAnalysis(id, update, parsed.changes.filter((u) => !noteIds.has(u.id)), events,
        transition && cue ? { index: transition.index, key: cue.key } : undefined, noted === "auto");
      const lastNote = context.included.filter((u) => noteIds.has(u.id)).at(-1);
      if (lastNote) liveSvc.markNotes(id, lastNote.startedAt);
      const { directorSvc, suggestionActions } = this.deps;
      // Сцена сменилась, пока модель думала: музыка, бой и кадр уже не к месту,
      // а новый персонаж, правка карточки и факт прежней сцены ещё пригодятся.
      const actions = sceneKey(currentScene) === sceneKey(scene) ? parsed.actions
        : parsed.actions.filter(({ kind }) => kind === "create" || kind === "update" || kind === "record");
      const { fresh } = directorSvc.admit(currentSession, directorSvc.fromActions(currentSession, actions, {
        asked: session, at: new Date(now).toISOString(),
        facts: noted === "auto" ? [] : saved.events,
        hints: sceneKey(currentScene) === sceneKey(scene) ? parsed.hints.map((hint) => ({ hint, reason: parsed.reasons.get(hint.id) })) : [],
      }), { source: context.included.some((u) => !noteIds.has(u.id)) || !notes.length ? "speech" : "journal", direct: force, now });
      suggestionActions.automate(currentSession, fresh);
      return {
        ...result("done"), sceneChecked: checked, moment: local ? null : cue?.moment ?? parsed.moment, suggested: fresh.length,
        ...(transition && { turn: saved.events[transition.index] }),
        events: noted === "auto" ? saved.events : [], utterances: [...expired, ...saved.utterances],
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
