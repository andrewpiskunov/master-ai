import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveAnalysisSchema, type CompleteInput } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import type { LLMProvider } from "../llm/provider.js";
import { CampaignService } from "../services/campaigns.js";
import { ConversationService } from "../services/conversations.js";
import { DocumentService } from "../services/documents.js";
import { buildGamePrompt } from "../services/game-prompt.js";
import { LiveService } from "../services/live.js";
import { UsageService } from "../services/usage.js";

const response = {
  summary: "Мира у ворот", scene: "city", moods: ["calm"], energy: 2, confidence: 0.9,
  utterances: [{ n: 1, relevant: true, speaker: "Мира" }],
  events: [{ n: 1, title: "Мира открыла ворота", important: true }],
  moment: "check",
  hints: [{ title: "Ворота", check: "Удача", outcomes: [{ name: "Успех", text: "Путь открыт" }, { name: "Провал", text: "Заклинило" }] }],
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0)) await close();
});

function setup(provider?: LLMProvider) {
  const { db, sqlite } = createDb(":memory:");
  const campaigns = new CampaignService(db);
  const documents = new DocumentService(db);
  const campaign = campaigns.create({ name: "Город" });
  const session = documents.create({ campaignId: campaign.id, type: "session", title: "У ворот" });
  const live = new LiveService(db);
  const chunks = [JSON.stringify(response)];
  const fake = new FakeProvider(chunks);
  const complete = vi.spyOn(fake, "complete");
  const llm = provider ?? Object.assign(fake, { forFastTasks: vi.fn(() => fake) });
  const app = buildApp({ db, sqlite, llm });
  cleanup.push(async () => { await app.close(); sqlite.close(); });
  const path = `/api/documents/${session.id}/live`;
  const say = (text: string, age = 1000) => {
    const time = new Date(Date.now() - age).toISOString();
    return live.addUtterance({ sessionId: session.id, source: "table", startedAt: time, endedAt: time, text });
  };
  const analyze = async (force = false) => {
    const res = await app.inject({ method: "POST", url: path + "/analyze", payload: { force } });
    expect(res.statusCode).toBe(200);
    return LiveAnalysisSchema.parse(res.json());
  };
  return { db, campaigns, campaign, documents, session, live, chunks, complete, app, path, say, analyze, llm };
}

describe("живой анализ через HTTP", () => {
  it("молчит без новых реплик, соблюдает интервал и по кнопке учитывает последнюю речь и сводку", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = setup();
    f.campaigns.update(f.campaign.id, { llmSettings: { fast: { provider: "cli", model: "test-fast" } } });
    expect((await f.analyze()).status).toBe("idle");
    expect(f.complete).not.toHaveBeenCalled();
    const u = f.say("Слушаю за воротами");
    const result = await f.analyze();
    expect(result).toMatchObject({ status: "done", scene: { summary: response.summary }, moment: "check",
      events: [{ title: response.events[0].title, at: u.startedAt }], utterances: [{ id: u.id, relevant: true, speaker: "Мира" }] });
    expect(f.llm.forFastTasks).toHaveBeenCalledWith({ provider: "cli", model: "test-fast" });
    expect(new UsageService(f.db).statsByCampaign(f.campaign.id).byFeature).toMatchObject([{ feature: "live", requests: 1 }]);
    expect((await f.analyze(true)).events).toEqual([]);
    expect(f.complete.mock.calls[1][0].messages[0].content).toContain(u.text);
    expect(f.complete.mock.calls[1][0].messages[0].content).toContain(response.summary);
    f.say("Прислушиваюсь снова");
    vi.advanceTimersByTime(18_999);
    expect((await f.analyze()).status).toBe("idle");
    vi.advanceTimersByTime(1);
    expect((await f.analyze()).status).toBe("done");
    expect(f.complete.mock.calls[2][0].messages[0].content).not.toContain(u.text);
    expect(f.complete).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(20_000);
    expect((await f.analyze()).status).toBe("idle");
  });

  it("пропускает старую речь даже после ошибки, повторяет свежую и не выдаёт текст ошибки", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = setup();
    f.say("СТАРАЯ", 180_001);
    f.say("СЕКРЕТ", 180_000);
    f.chunks[0] = "СЕКРЕТ {битый JSON}";
    const first = await f.analyze();
    expect(first.status).toBe("failed");
    expect(first.message).not.toContain("СЕКРЕТ");
    expect(f.complete.mock.calls[0][0].messages[0].content).not.toContain("СТАРАЯ");
    expect(f.live.utterances(f.session.id).map((u) => u.relevant)).toEqual([false, null]);
    f.chunks[0] = "{}";
    expect((await f.analyze(true)).status).toBe("failed");
    f.chunks[0] = JSON.stringify(response);
    expect((await f.analyze(true)).utterances).toMatchObject([{ text: "СЕКРЕТ", relevant: true }]);
    vi.advanceTimersByTime(180_001);
    expect((await f.analyze(true)).status).toBe("done");
    expect(f.complete.mock.calls.at(-1)![0].messages[0].content).not.toContain("СЕКРЕТ");
  });

  it("выдаёт busy, оставляет поступившую речь на следующий раз и сохраняет ручную подпись", async () => {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    const seen: CompleteInput[] = [];
    const f = setup({ async *complete(input) { seen.push(input); await wait; yield JSON.stringify(response); } });
    const u = f.say("Речь");
    const pending = f.analyze();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect((await f.analyze(true)).status).toBe("busy");
    f.live.patchUtterance(f.session.id, u.id, { speaker: "Рита" });
    const next = f.say("Другая речь", 0);
    finish();
    expect((await pending).utterances).toMatchObject([{ id: u.id, speaker: "Рита" }]);
    expect((await f.analyze(true)).utterances).toMatchObject([{ id: next.id }]);
  });

  it("соблюдает установленный интервал после сбоя провайдера и повторяет запрос без force", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let calls = 0;
    const f = setup({ async *complete() {
      if (++calls === 1) throw new Error("СЕКРЕТ");
      yield JSON.stringify(response);
    } });
    f.live.saveSettings(f.session.id, { hints: true, music: false, journal: true, intervalSec: 60 });
    f.say("СЕКРЕТ");
    const first = await f.analyze();
    expect(first.status).toBe("failed");
    expect(first.message).not.toContain("СЕКРЕТ");
    expect(f.live.utterances(f.session.id)[0].relevant).toBeNull();
    vi.advanceTimersByTime(58_999);
    expect((await f.analyze()).status).toBe("idle");
    vi.advanceTimersByTime(1);
    expect((await f.analyze()).status).toBe("done");
    expect(calls).toBe(2);
  });

  it("не сохраняет результат по тексту до правки мастера", async () => {
    let edit: () => void;
    const f = setup({ async *complete() {
      edit();
      yield JSON.stringify(response);
    } });
    const u = f.say("Ошибочное распознавание");
    edit = () => { f.live.patchUtterance(f.session.id, u.id, { text: "Исправлено" }); };
    expect((await f.analyze()).status).toBe("failed");
    expect(f.live.state(f.session.id)).toMatchObject({ scene: { summary: "" }, events: [], utterances: [{ text: "Исправлено", relevant: null }] });
  });

  it("передаёт отмену провайдеру и не применяет ответ после разрыва", async () => {
    let close!: () => void;
    let signal: AbortSignal | undefined;
    const f = setup({ async *complete(_input, opts) {
      signal = opts?.signal;
      close();
      yield JSON.stringify(response);
    } });
    f.app.addHook("onRequest", async (_req, reply) => { close = () => reply.raw.emit("close"); });
    f.say("Реплика");
    await expect(f.analyze()).rejects.toThrow("response destroyed");
    expect(signal?.aborted).toBe(true);
    expect(f.live.state(f.session.id)).toMatchObject({ events: [], utterances: [{ relevant: null }], scene: { summary: "" } });
  });

  it("отсекает повторы чата, речи и текущего ответа по основам слов", async () => {
    const f = setup();
    const convs = new ConversationService(f.db);
    const conv = convs.getOrCreateForDocument(f.campaign.id, f.session.id);
    convs.addMessage(conv.id, "assistant", "Ответ", { log: { title: "Стражники открыли ворота", important: false } });
    f.live.addEvent({ sessionId: f.session.id, at: new Date().toISOString(), title: "Встреча с бароном", important: false });
    f.say("Разговор");
    f.chunks[0] = JSON.stringify({ ...response, events: [
      "Ворота открыл стражник", "Барон на встрече", "Всадник нашёл ключ", "Ключ нашёл всадник", "Приехал посол", "Третий",
    ].map((title) => ({ n: 1, title })) });
    expect((await f.analyze()).events.map((e) => e.title)).toEqual(["Всадник нашёл ключ", "Приехал посол"]);
  });

  it("соблюдает настройки, в том числе в промпте, отклоняет неверные данные и не-сессии", async () => {
    const f = setup();
    const url = f.path + "/settings";
    const settings = { hints: false, journal: false, music: true, intervalSec: 300 };
    expect((await f.app.inject({ method: "PUT", url, payload: settings })).json()).toEqual(settings);
    expect((await f.app.inject(f.path)).json().settings).toEqual(settings);
    f.say("Разговор");
    expect(await f.analyze()).toMatchObject({ status: "done", hints: [], events: [], moment: "check" });
    expect(f.complete.mock.calls[0][0].system).not.toMatch(/hints|events/);
    expect(f.live.events(f.session.id)).toEqual([]);
    for (const payload of [{ intervalSec: 9 }, { intervalSec: 301 }, { extra: 1 }, { journal: 1 }]) {
      expect((await f.app.inject({ method: "PUT", url, payload })).statusCode).toBe(400);
    }
    expect((await f.app.inject({ method: "POST", url: f.path + "/analyze", payload: { force: "true" } })).statusCode).toBe(400);
    const npc = f.documents.create({ campaignId: f.campaign.id, type: "npc", title: "Барон" });
    expect((await f.app.inject({ method: "POST", url: `/api/documents/${npc.id}/live/analyze`, payload: {} })).statusCode).toBe(404);
  });

  it("правит и удаляет событие только в своей сессии", async () => {
    const f = setup();
    f.say("Разговор");
    const event = (await f.analyze()).events[0];
    const url = f.path + "/events/" + event.id;
    const other = f.documents.create({ campaignId: f.campaign.id, type: "session", title: "Другая" });
    const foreign = url.replace(f.session.id, other.id);
    for (const payload of [{ title: " " }, { title: "x".repeat(201) }, {}, { important: "true" }, { at: event.at }]) {
      expect((await f.app.inject({ method: "PATCH", url, payload })).statusCode).toBe(400);
    }
    const payload = { title: " Встреча ", important: false };
    expect((await f.app.inject({ method: "PATCH", url: foreign, payload })).statusCode).toBe(404);
    expect((await f.app.inject({ method: "DELETE", url: foreign })).statusCode).toBe(404);
    expect((await f.app.inject({ method: "PATCH", url, payload })).json()).toEqual({ ...event, title: "Встреча", important: false });
    expect((await f.app.inject({ method: "DELETE", url })).json()).toEqual({ deleted: true });
    expect((await f.app.inject({ method: "DELETE", url })).statusCode).toBe(404);
    expect(f.live.events(f.session.id)).toEqual([]);
  });
});

describe("общий журнал в промптах", () => {
  function journal() {
    const f = setup();
    const convs = new ConversationService(f.db);
    const conv = convs.getOrCreateForDocument(f.campaign.id, f.session.id);
    convs.addMessage(conv.id, "assistant", "Добрый вечер", { log: { title: "Встреча", important: true } });
    const suggest = () => f.app.inject({
      method: "POST", url: `/api/campaigns/${f.campaign.id}/audio/suggest`, payload: { sessionId: f.session.id },
    });
    const next = () => f.app.inject({ method: "POST", url: `/api/documents/${f.session.id}/next-session` });
    f.chunks[0] = JSON.stringify({ scene: "tavern", moods: [], energy: 2, reason: "Вечер" });
    return { ...f, messages: () => convs.listMessages(conv.id), suggest, next };
  }

  it("оставляет текст промптов прежним байт в байт без голоса", async () => {
    const f = journal();
    const game = buildGamePrompt({
      session: { ...f.session, title: "Сессия" }, campaignName: "Город", documents: [],
      messages: f.messages(), events: [], summary: "",
    });
    // Контрольная сумма промпта из общей основы ветки.
    expect(createHash("sha256").update(game).digest("hex")).toBe("dde53f83bcd0db2586536987d5147ea2e003ceca726bab2ee5453cafe3b299e8");
    expect((await f.suggest()).statusCode).toBe(200);
    expect(f.complete.mock.calls[0][0].messages[0].content).toBe(
      "План сессии\n\nПоследние события\n- [важно] Встреча\nПоследние сообщения\nassistant: Добрый вечер",
    );
    expect((await f.next()).statusCode).toBe(201);
    expect(f.complete.mock.calls[1][0].messages[0].content).toBe(
      "Лог сессии:\n- [важно] Встреча\n\nХод игры (чат с ИИ-мастером):\nИИ: Добрый вечер\n\nЗаметки сессии:\n(пусто)",
    );
  });

  it("передаёт события в музыку, итоги и игровой чат без расшифровки и без записи в беседу", async () => {
    const f = journal();
    f.say("ПРИВАТНАЯ_РЕЧЬ");
    f.live.saveScene(f.session.id, { summary: "Идёт снег", scene: "city", moods: [], energy: null, documents: [] });
    f.live.addEvent({ sessionId: f.session.id, title: "Переход", important: false, at: new Date(0).toISOString() });
    expect((await f.suggest()).statusCode).toBe(200);
    expect((await f.next()).statusCode).toBe(201);
    expect(f.messages()).toHaveLength(1);
    const started = await f.app.inject({
      method: "POST", url: `/api/documents/${f.session.id}/assistant`, payload: { mode: "game", message: "Где мы?" },
    });
    expect(started.statusCode).toBe(202);
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledTimes(3));
    const calls = f.complete.mock.calls.map(([input]) => input);
    expect(calls[0].messages[0].content.split("Последние сообщения\n")[1]).toBe("assistant: Добрый вечер");
    for (const prompt of [calls[0].messages[0].content, calls[1].messages[0].content, calls[2].system]) {
      expect(prompt).toContain("- Переход\n- [важно] Встреча");
    }
    expect(calls[2].system).toContain("Идёт снег");
    expect(JSON.stringify(calls)).not.toContain("ПРИВАТНАЯ_РЕЧЬ");
  });
});
