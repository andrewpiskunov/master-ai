import type { Document, ImageAttachment, Suggestion, SuggestionAccept, SuggestionStatus } from "@master-ai/shared";
import type { RouteDependencies } from "../routes/dependencies.js";
import type { ImageGenerator } from "../llm/image-generation.js";
import type { ImageGenerationJobService } from "./image-generation-jobs.js";
import { cardContent, textToDoc } from "./proposals.js";

type Dependencies = Pick<RouteDependencies, "documentsSvc" | "linksSvc" | "liveSvc" | "mediaSvc" | "workshopImagesSvc" | "directorSvc"> & {
  imageGenerator: ImageGenerator; imageJobs: ImageGenerationJobService;
};

export class SuggestionError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const autoImagePause = 300_000;
const open = ({ status }: Suggestion) => status === "new" || status === "later";
const gone = "Это предложение уже обработано. Обновите страницу.";

const portraits: Partial<Record<string, string>> = {
  npc: "Портрет персонажа", location: "Вид места", item: "Изображение предмета", faction: "Символ фракции", scene: "Иллюстрация сцены",
};

// Выполняет решения мастера: создаёт и дополняет карточки, рисует, пишет в журнал.
// Бой, музыка, закрепление и варианты выполняет страница игры, сервер хранит только решение.
export class SuggestionActions {
  private running = new Map<string, AbortController>();

  constructor(private deps: Dependencies) {}

  list(sessionId: string): Suggestion[] {
    return this.deps.directorSvc.list(sessionId).map((item) => this.recover(item));
  }

  // После перезапуска сервера никто уже не рисует. Даём повторить, а не ждать вечно.
  private recover(item: Suggestion): Suggestion {
    if (item.result.image?.state !== "running" || this.running.has(item.id)) return item;
    return this.imageFailed(item, "Генерация прервалась. Запустите её ещё раз.");
  }

  private imageFailed(item: Suggestion, error: string): Suggestion {
    const next = { ...item, result: { ...item.result, image: { state: "failed" as const, error } } };
    return item.data.kind === "image" ? this.deps.directorSvc.save({ ...next, status: "new", decidedAt: null }) : this.deps.directorSvc.save(next);
  }

  private find(session: Document, id: string): Suggestion {
    const item = this.deps.directorSvc.get(session.id, id);
    if (!item) throw new SuggestionError(404, "Предложение не найдено. Обновите страницу.");
    return this.recover(item);
  }

  mark(session: Document, id: string, status: SuggestionStatus): Suggestion {
    const item = this.find(session, id);
    if (item.status === status) return item;
    // Отклонённое можно вернуть. Выполненное отменяется там, где оно выполнено: бой меняет и возвращает
    // страница игры, здесь остаётся записать, что изменение не пригодилось.
    const undone = item.data.kind === "combat" && item.status === "accepted" && status === "dismissed";
    if (!open(item) && !undone && !(item.status === "dismissed" && status === "new")) throw new SuggestionError(409, gone);
    if (item.result.image?.state === "running") throw new SuggestionError(409, "Сначала остановите генерацию.");
    return this.deps.directorSvc.decide(item, status);
  }

  accept(session: Document, id: string, input: SuggestionAccept, auto = false): Suggestion {
    if (session.status === "played") throw new SuggestionError(409, "Встреча уже завершена.");
    const item = this.find(session, id);
    const { data } = item;
    const { directorSvc, documentsSvc } = this.deps;
    if (data.kind === "entity" && item.status === "accepted" && input.portrait && item.result.documentId && !item.result.existing) {
      const doc = documentsSvc.get(item.result.documentId);
      if (!doc) throw new SuggestionError(404, "Карточка удалена.");
      return this.draw(item, (signal) => this.portrait(doc, item, signal));
    }
    if (!open(item)) throw new SuggestionError(409, gone);
    if (data.kind === "entity") return this.entity(session, item, data, input, auto);
    if (data.kind === "image") return this.illustrate(session, item, input);
    if (data.kind === "card") {
      const doc = documentsSvc.get(data.documentId);
      if (doc?.campaignId !== session.campaignId) throw new SuggestionError(404, "Карточка удалена.");
      const text = input.text ?? data.text;
      const root = cardContent(doc);
      root.content!.push(...(textToDoc(text) as ReturnType<typeof cardContent>).content!);
      documentsSvc.update(doc.id, { contentJson: root }, doc.updatedAt);
      return directorSvc.decide({ ...item, data: { ...data, text } }, "accepted", { documentId: doc.id });
    }
    if (data.kind === "note") {
      const items = input.ids ? data.items.filter((fact) => input.ids!.includes(fact.id)) : data.items;
      if (!items.length) throw new SuggestionError(400, "Выберите хотя бы одну запись.");
      const known = new Set(this.deps.liveSvc.events(session.id).map((event) => event.id));
      for (const fact of items) if (!known.has(fact.id)) this.deps.liveSvc.restoreEvent({ ...fact, sessionId: session.id });
      return directorSvc.decide({ ...item, data: { ...data, items } }, "accepted", auto ? { auto } : {});
    }
    return directorSvc.decide(item, "accepted");
  }

  // То, что мастер разрешил делать без вопроса. Картинку запускает страница игры:
  // только ей известно, договорил ли мастер описание.
  automate(session: Document, items: Suggestion[]): void {
    const settings = this.deps.liveSvc.settings(session.id);
    for (const item of items) {
      if (item.data.kind === "entity" && settings.autoCards || item.data.kind === "note" && settings.journal) {
        this.accept(session, item.id, {}, true);
      }
    }
  }

  stop(session: Document, id: string): Suggestion {
    const item = this.find(session, id);
    const controller = this.running.get(id);
    if (!controller) return item;
    this.running.delete(id);
    controller.abort();
    if (item.data.kind === "image") this.deps.imageJobs.stop(session.id);
    const result = { ...item.result };
    delete result.image;
    return this.deps.directorSvc.save({ ...item, result, ...(item.data.kind === "image" && { status: "new" as const, decidedAt: null }) });
  }

  stopAll() {
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }

  private entity(session: Document, item: Suggestion, data: Extract<Suggestion["data"], { kind: "entity" }>, input: SuggestionAccept, auto: boolean) {
    const { directorSvc, documentsSvc, linksSvc } = this.deps;
    const title = input.title ?? data.title;
    const text = input.text ?? data.text;
    let doc = input.documentId ? documentsSvc.get(input.documentId) : undefined;
    if (input.documentId && (doc?.campaignId !== session.campaignId || doc.type === "session")) throw new SuggestionError(404, "Карточка не найдена в этой кампании.");
    const existing = !!doc;
    // Факты, сказанные за столом, и догадку модели в карточке не смешиваем.
    doc ??= documentsSvc.create({ campaignId: session.campaignId, type: data.type, title,
      contentJson: textToDoc([text, data.detail && "## Идеи\n" + data.detail].filter(Boolean).join("\n\n")) });
    const linked = linksSvc.listForDocument(session.id).outgoing.some((link) => link.document.id === doc!.id);
    if (!linked) linksSvc.create({ campaignId: session.campaignId, fromDocId: session.id, toDocId: doc.id, kind: "упоминает" });
    const saved = directorSvc.decide({ ...item, data: { ...data, title, text } }, "accepted",
      { documentId: doc.id, ...(existing && { existing }), ...(auto && { auto }) });
    const card = doc;
    return input.portrait && !existing ? this.draw(saved, (signal) => this.portrait(card, saved, signal)) : saved;
  }

  private async portrait(doc: Document, item: Suggestion, signal: AbortSignal): Promise<ImageAttachment> {
    const text = item.data.kind === "entity" ? item.data.text : "";
    const prompt = `${portraits[doc.type] ?? "Изображение"} «${doc.title}». ${text}\nБез надписей и секретов мастера.`;
    const [result] = await this.deps.workshopImagesSvc.attach(doc.campaignId, [{ documentId: doc.id, prompt, setAsAvatar: true }], signal);
    if (!result?.image) throw new Error(result?.error ?? "Изображение удалено до завершения.");
    return result.image;
  }

  private illustrate(session: Document, item: Suggestion, input: SuggestionAccept) {
    const { liveSvc, documentsSvc, mediaSvc, imageGenerator, imageJobs } = this.deps;
    if (input.automatic) {
      if (!liveSvc.settings(session.id).autoImages) throw new SuggestionError(409, "Автогенерация для этой сессии выключена.");
      if (Date.now() - (liveSvc.lastAutoImage(session.id) ?? -Infinity) < autoImagePause) {
        throw new SuggestionError(429, "Недавно уже создавали иллюстрацию. Можно запустить вручную.");
      }
    }
    if (imageJobs.status(session.id).running) throw new SuggestionError(409, "Для этой сессии уже создаётся изображение. Дождитесь его или остановите.");
    const data = { ...item.data, text: input.text ?? (item.data as { text: string }).text } as Extract<Suggestion["data"], { kind: "image" }>;
    if (input.automatic) liveSvc.markAutoImage(session.id);
    const accepted = this.deps.directorSvc.decide({ ...item, data }, "accepted", input.automatic ? { auto: true } : {});
    return this.draw(accepted, () => new Promise<ImageAttachment>((resolve, reject) => {
      imageJobs.start(session.id, async (signal) => {
        try {
          return await imageGenerator.generate({
            // План сессии с секретами генератору не передаём.
            document: { title: session.title, type: session.type, text: "" },
            prompt: "Иллюстрация для игроков. Покажи только видимое в этой сцене, без надписей и секретов мастера.\n" + data.text,
          }, { signal });
        } catch (error) {
          reject(error);
          throw error;
        }
      }, (image) => {
        if (documentsSvc.get(session.id)?.campaignId !== session.campaignId) { reject(new Error("Сессия удалена.")); return; }
        const saved = mediaSvc.importForDocument(session.id, image);
        resolve(saved);
        return saved;
      });
    }));
  }

  private draw(item: Suggestion, work: (signal: AbortSignal) => Promise<ImageAttachment>): Suggestion {
    const { directorSvc } = this.deps;
    if (this.running.has(item.id)) return item;
    const controller = new AbortController();
    this.running.set(item.id, controller);
    const started = directorSvc.save({ ...item, result: { ...item.result, image: { state: "running" } } });
    const current = () => this.running.get(item.id) === controller && directorSvc.get(item.sessionId, item.id);
    work(controller.signal).then((image) => {
      const saved = current();
      if (saved) directorSvc.save({ ...saved, result: { ...saved.result, image: { state: "done", image } } });
    }, (error) => {
      const saved = current();
      if (saved) this.imageFailed(saved, error instanceof Error ? error.message : "Не удалось создать изображение.");
    }).finally(() => { if (this.running.get(item.id) === controller) this.running.delete(item.id); });
    return started;
  }
}
