import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { UtteranceResultSchema } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { CampaignService } from "../services/campaigns.js";
import { ConversationService } from "../services/conversations.js";
import { DocumentService } from "../services/documents.js";
import { LinkService } from "../services/links.js";
import { LiveService } from "../services/live.js";
import { SpeechStore } from "../services/speech-store.js";
import { makeWav, maxSpeechBytes, readPcm } from "../services/speech-wav.js";

const settings = { baseUrl: "http://127.0.0.1:8080", model: "turbo" };
const secret = "sample-secret";
const wav = makeWav(Buffer.alloc(32000));

function setup() {
  const { db, sqlite } = createDb(":memory:");
  const app = buildApp({ db, llm: new FakeProvider([]) });
  onTestFinished(async () => { await app.close(); sqlite.close(); });
  const campaigns = new CampaignService(db);
  const campaignId = campaigns.create({ name: "Проба" }).id;
  const documents = new DocumentService(db);
  const card = (type: string, title: string) => documents.create({ campaignId, type, title });
  const session = card("session", "Сессия");
  const live = new LiveService(db);
  const base = "/api/documents/" + session.id + "/live/utterances";
  const save = (payload: object = { settings }) => app.inject({ method: "PUT", url: "/api/speech", payload });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text: "" })));
  const identity = () => ({
    fragmentId: randomUUID(), epoch: String(live.epoch(session.id)), fingerprint: new SpeechStore(db).view().fingerprint ?? "0".repeat(64),
  });
  const post = (source = "gm", start = 10000, payload = wav, path = base, ids: Record<string, string> = identity()) => app.inject({
    method: "POST", headers: { "content-type": "audio/wav" }, payload,
    url: path + "?source=" + source + "&startedAt=" + new Date(start).toISOString() + "&endedAt=" + new Date(start + 1000).toISOString()
      + "&" + new URLSearchParams(ids),
  });
  const say = async (text: string, source = "gm", start = 10000) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text })));
    return UtteranceResultSchema.parse((await post(source, start)).json());
  };
  return { app, db, save, post, say, session, card, live, base, campaigns, documents, campaignId, identity };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("Настройки речи", () => {
  it("сохраняет, заменяет и удаляет ключ, при смене сервера не пересылает старый", async () => {
    const { app, save, post } = setup();
    expect((await app.inject("/api/speech")).json()).toMatchObject({ settings: null, hasApiKey: false, local: false, fingerprint: null, active: null, language: "ru" });
    expect((await post()).statusCode).toBe(400);
    const fetch = vi.fn(async (_url, _init: RequestInit) => Response.json({ text: "" }));
    vi.stubGlobal("fetch", fetch);
    const initial = await save({ settings, apiKey: secret });
    expect(initial.body).not.toContain(secret);
    expect(initial.json()).toMatchObject({ local: true, hasApiKey: true });
    expect((await save({ settings: { ...settings, model: "other" } })).json().hasApiKey).toBe(true);
    expect((await app.inject("/api/speech")).body).not.toContain(secret);
    expect(fetch.mock.calls[1][1].headers).toEqual({ Authorization: "Bearer " + secret });
    expect(fetch.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer " + secret });
    const data = fetch.mock.calls[0][1].body as FormData;
    expect(readPcm(Buffer.from(await (data.get("file") as Blob).arrayBuffer()))?.length).toBe(32000);
    await save({ settings, apiKey: "replacement" });
    expect(fetch.mock.calls[2][1].headers).toEqual({ Authorization: "Bearer replacement" });
    expect((await save({ settings, apiKey: null })).json().hasApiKey).toBe(false);
    await save({ settings, apiKey: secret });
    const changed = await save({ settings: { baseUrl: "https://speech.example" } });
    expect(changed.json()).toMatchObject({ local: false, hasApiKey: false });
    expect(fetch.mock.calls[5][1].headers).toEqual({});
  });

  it("передаёт общий язык в облако, при автоопределении пропускает поле даже в пробе", async () => {
    const { app, save, post } = setup();
    const fetch = vi.fn(async (_url, _init: RequestInit) => Response.json({ text: "" }));
    vi.stubGlobal("fetch", fetch);
    const language = (language: string) => app.inject({ method: "PATCH", url: "/api/speech", payload: { language } });
    expect((await language("xx")).statusCode).toBe(400);
    await language("");
    await save();
    await post();
    await language("uk");
    await post();
    expect(fetch.mock.calls.map(([, options]) => (options.body as FormData).get("language"))).toEqual([null, null, "uk"]);
  });

  it("различает loopback и чужие имена, отвергает подмену адреса", async () => {
    const { save } = setup();
    for (const host of ["localhost", "[::1]", "127.0.1.2", "127.255.255.255"]) {
      expect((await save({ settings: { baseUrl: "http://" + host } })).json().local).toBe(true);
    }
    for (const host of ["localhost.example", "127.0.0.1.example", "192.168.0.2"]) {
      expect((await save({ settings: { baseUrl: "http://" + host } })).json().local).toBe(false);
    }
    for (const change of [{ baseUrl: "file:///test" }, { baseUrl: "http://key@localhost" }, { baseUrl: "https://host?q=key" },
      { path: "//elsewhere" }, { path: "/\\other" }, { path: "wrong" }, { apiKey: secret }]) {
      const bad = await save({ settings: { ...settings, ...change } });
      expect(bad.statusCode).toBe(400);
      expect(bad.body).not.toContain(secret);
    }
  });

  it("не выдаёт ключ и текст из ошибок сервера", async () => {
    const { app, save, post } = setup();
    await save({ settings, apiKey: secret });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(secret + " Наша тайна", { status: 401 })));
    const probe = await save({ settings: { ...settings, model: "different" } });
    expect(probe.json()).toMatchObject({ error: expect.stringContaining("ключ") });
    expect(probe.body).not.toContain(secret);
    expect((await app.inject("/api/speech")).json().settings.model).toBe(settings.model);
    const result = await post();
    expect(result.statusCode).toBe(422);
    expect(result.body).not.toMatch(/sample-secret|тайна/);
  });
});

describe("Фрагмент речи", () => {
  it("до отправки проверяет тип и кампанию карточки, роль и уровень входа", async () => {
    const { campaigns, documents, save, post, identity, card } = setup();
    const campaignId = campaigns.create({ name: "Другая" }).id;
    const stranger = documents.create({ campaignId, title: "Тень", type: "pc" });
    const pc = card("pc", "Ли");
    await save();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const characterId of [stranger.id, card("npc", "Орк").id, "нет"]) {
      const bad = await post("table", 0, wav, undefined, { ...identity(), characterId, level: "0.1" });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toContain("этой кампании");
    }
    const ids = { ...identity(), characterId: pc.id };
    for (const level of ["", "NaN", "-1", "1.1", "Infinity"]) {
      expect((await post("table", 0, wav, undefined, { ...ids, level })).statusCode).toBe(400);
    }
    expect((await post("table", 0, wav, undefined, ids)).statusCode).toBe(400);
    expect((await post("gm", 0, wav, undefined, { ...ids, level: "0.1" })).statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("сразу подписывает личный вход, сохраняет имя при переименовании и удалении, принимает правку и сброс", async () => {
    const { app, live, documents, session, save, post, base, card, identity } = setup();
    const hero = card("pc", "Рита");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text: "Смотрю на воду" })));
    await save();
    const ids = { ...identity(), characterId: hero.id, level: "0.3" };
    const { utterance } = (await post("table", Date.now(), wav, base, ids)).json();
    expect(utterance).toMatchObject({ speaker: "Рита", characterId: hero.id, level: 0.3 });
    documents.update(hero.id, { title: "Ли" });
    expect(live.utterances(session.id)[0].speaker).toBe("Рита");
    documents.delete(hero.id);
    expect(live.utterances(session.id)[0]).toMatchObject({ characterId: null, speaker: "Рита" });
    for (const speaker of ["Астра", null]) {
      const res = await app.inject({ method: "PATCH", url: base + "/" + utterance.id, payload: { speaker } });
      expect(res.json()).toMatchObject({ speaker, speakerEdited: true });
    }
  });

  it("при совпадении личных входов оставляет громкий, сохраняет разные ответы и убирает эхо мастера", async () => {
    const { save, post, say, card, identity } = setup();
    const a = card("pc", "Ли").id, b = card("pc", "Рита").id;
    await save();
    const text = "Заглядываю под старый мост";
    const player = async (characterId: string, level: number, start = 10000, line = text) => {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text: line })));
      const ids = { ...identity(), characterId, level: String(level) };
      return UtteranceResultSchema.parse((await post("table", start, wav, undefined, ids)).json());
    };
    const quiet = await player(a, 0.1);
    const loud = await player(b, 0.5, 10100, "Заглядываю под старый мост!");
    expect(loud.replacedIds).toEqual([quiet.utterance!.id]);
    expect((await player(a, 0.2)).skipped).toBe("echo");
    expect((await player(a, 0.2, 11100)).skipped).toBeNull();
    expect((await player(a, 0.2, 10000, "Заглядываю под старый стол")).skipped).toBeNull();
    for (const id of [a, b]) expect((await player(id, 0.2, 30000, "Да")).skipped).toBeNull();
    const gm = await say(text, "gm");
    expect(gm.replacedIds).toContain(loud.utterance!.id);
    expect((await player(a, 1)).skipped).toBe("echo");
    expect((await say(text, "table")).skipped).toBe("echo");
  });

  it("из общего и личного микрофона остаётся подписанная реплика, в каком бы порядке их ни распознали", async () => {
    const { save, post, card, identity, live, session } = setup();
    const id = card("pc", "Ли").id;
    await save();
    const say = async (start: number, text: string, characterId?: string) => {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text })));
      const ids = { ...identity(), ...(characterId && { characterId, level: "0.01" }) };
      return UtteranceResultSchema.parse((await post("table", start, wav, undefined, ids)).json());
    };
    const shared = await say(0, "Открываю сундук и прячусь за дверью");
    expect((await say(100, "Открываю сундук и прячусь за дверь", id)).replacedIds).toEqual([shared.utterance!.id]);
    expect((await say(200, "Открываю сундук, прячусь за дверью")).skipped).toBe("echo");
    expect((await say(300, "А я стою на страже")).skipped).toBeNull();
    expect(live.utterances(session.id).map((u) => u.speaker)).toEqual(["Ли", null]);
  });

  it("не отправляет WAV по изменённому пути и не принимает неполную привязку", async () => {
    const { app, save, post, identity, base } = setup();
    await save();
    const ids = identity();
    await save({ settings: { ...settings, path: "/other" } });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect((await post("gm", 0, wav, base, ids)).statusCode).toBe(409);
    const probe = await app.inject({ method: "POST", url: "/api/speech/prepare", payload: { fingerprint: ids.fingerprint } });
    expect(probe.statusCode).toBe(409);
    expect((await post("gm", 0, wav, base, { ...ids, epoch: "" })).statusCode).toBe(400);
    expect((await post("gm", 0, wav, base, { ...ids, fingerprint: "" })).statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("два запроса одного фрагмента, завершённые в обратном порядке, получают одну реплику", async () => {
    const { save, post, identity, base, live, session } = setup();
    await save({ settings: { ...settings, baseUrl: "https://speech.example" } });
    const ids = identity();
    let finish!: (value: Response) => void;
    const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ text: "Ответ" }));
    vi.stubGlobal("fetch", fetch);
    const first = post("gm", 0, wav, base, ids).then((r) => r.json());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const second = (await post("gm", 0, wav, base, ids)).json();
    finish(Response.json({ text: "Поздний ответ" }));
    expect(await first).toEqual(second);
    expect(live.utterances(session.id).map((u) => u.text)).toEqual(["Ответ"]);
  });

  it("возвращает сохранённую реплику при повторе и отменяет старое поколение вместе со сводкой", async () => {
    const { save, post, identity, base, live, session, app } = setup();
    await save();
    const ids = identity();
    const fetch = vi.fn(async () => Response.json({ text: "Уже здесь" }));
    vi.stubGlobal("fetch", fetch);
    const send = async () => (await post("gm", 0, wav, base, ids)).json();
    const first = await send();
    expect(first.utterance.text).toBe("Уже здесь");
    expect(await send()).toEqual(first);
    expect(live.utterances(session.id)).toHaveLength(1);
    live.saveScene(session.id, { ...live.scene(session.id), summary: "Приватная сцена" });
    live.addEvent({ sessionId: session.id, title: "Бой", important: false, at: new Date().toISOString() });
    expect((await app.inject({ method: "DELETE", url: base + "?scene=yes" })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: base + "?scene=1" })).json()).toMatchObject({ epoch: 1 });
    expect(await send()).toEqual({ skipped: "cleared", utterance: null, replacedIds: [] });
    expect(fetch).toHaveBeenCalledOnce();
    expect(live.state(session.id)).toMatchObject({ utterances: [], events: [{ title: "Бой" }], scene: { summary: "" } });
  });

  it("различает временный отказ, неверный путь и слишком длинный текст", async () => {
    const { save, post } = setup();
    await save();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: 404 })).mockResolvedValueOnce(Response.json({ text: "Ж".repeat(4001) })));
    expect((await post()).statusCode).toBe(502);
    expect((await post()).statusCode).toBe(422);
    expect((await post()).statusCode).toBe(422);
  });

  it("сохраняет кавычки совместимого сервиса без изменений даже на своём компьютере", async () => {
    const { save, say } = setup();
    await save();
    const text = 'В таверну"Три цапли"заходит маг.';
    expect((await say(text)).utterance?.text).toBe(text);
  });

  it("сохраняет короткий ответ после фразы мастера, а одновременное эхо убирает", async () => {
    const { save, say } = setup();
    await save();
    await say("Да");
    expect((await say("Да!", "table", 11000)).skipped).toBeNull();
    expect((await say("Да!", "table", 10500)).skipped).toBe("echo");
  });

  it("проверяет формат, сессию, время и лимит до отправки", async () => {
    const { save, app, base, card, post, identity } = setup();
    await save();
    const fetch = vi.fn(async () => Response.json({ text: "" }));
    vi.stubGlobal("fetch", fetch);
    expect((await post("other")).statusCode).toBe(400);
    expect((await post("gm", 0, Buffer.from("RIFF"))).statusCode).toBe(400);
    expect((await post("gm", 0, wav, "/api/documents/" + card("pc", "Ли").id + "/live/utterances")).statusCode).toBe(404);
    for (const end of ["bad", "2026-01-01T00:00:00Z"]) {
      const response = await app.inject({ method: "POST", url: base + "?" + new URLSearchParams(identity()) + "&source=gm&startedAt=2026-01-02T00:00:00Z&endedAt=" + end,
        payload: wav, headers: { "content-type": "audio/wav" } });
      expect(response.statusCode).toBe(400);
    }
    expect((await post("gm", 0, makeWav(Buffer.alloc(maxSpeechBytes + 2)))).statusCode).toBe(413);
    expect((await post("gm", 0, Buffer.alloc(maxSpeechBytes + 70000))).statusCode).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
    expect((await post("gm", 0, makeWav(Buffer.alloc(maxSpeechBytes)))).json()).toEqual({ skipped: "noise", utterance: null, replacedIds: [] });
  });

  it("передаёт в multipart только имена нужной кампании и ставит участников и связи первыми", async () => {
    const { db, save, post, session, card, campaigns, campaignId, documents } = setup();
    await save();
    card("item", "Шар");
    card("pc", "Эли");
    card("secret", "Секрет");
    const town = card("location", "Тир");
    const guild = card("faction", "Гильдия");
    const npc = card("npc", "Фаро");
    const chat = new ConversationService(db);
    chat.addMessage(chat.getOrCreateForDocument(campaignId, session.id).id, "user", "Текст вне подсказки", { actorId: npc.id });
    documents.create({ campaignId: campaigns.create({ name: "Другая" }).id, type: "npc", title: "Чужой" });
    new LinkService(db).create({ campaignId, fromDocId: town.id, toDocId: session.id, kind: "рядом" });
    documents.update(session.id, { fields: { pins: [guild.id], combat: { combatants: [{ name: "Орк" }] } } });
    const fetch = vi.fn(async (_url, _init: RequestInit) => Response.json({ text: "Продолжение следует..." }));
    vi.stubGlobal("fetch", fetch);
    expect((await post()).json().skipped).toBe("noise");
    const data = fetch.mock.calls[0][1].body as FormData;
    expect(Object.fromEntries(data)).toMatchObject({
      prompt: "Орк, Тир, Гильдия, Фаро, Эли, Шар", model: "turbo", language: "ru", response_format: "json",
    });
    expect((data.get("file") as File).type).toBe("audio/wav");
  });

  it("для приоритета имён учитывает только недавние ходы из чата этой сессии", () => {
    const { db, session, card, campaignId } = setup();
    const store = new SpeechStore(db);
    const chat = new ConversationService(db);
    const current = chat.getOrCreateForDocument(campaignId, session.id);
    const other = chat.getOrCreateForDocument(campaignId, card("session", "Другая").id);
    card("pc", "Ли");
    const old = card("npc", "Фаро"), recent = card("npc", "Рита");
    chat.addMessage(current.id, "user", "Начало", { actorId: old.id });
    for (let i = 0; i < 64; i++) chat.addMessage(current.id, "assistant", "Ход");
    chat.addMessage(other.id, "user", "Чужой ход", { actorId: old.id });
    expect(store.prompt(session)).toBe("Ли, Фаро, Рита");
    chat.addMessage(current.id, "user", "Сейчас", { actorId: recent.id });
    expect(store.prompt(session)).toBe("Рита, Ли, Фаро");
  });

  it("убирает копии в обоих порядках поступления, оставляет другую речь и учитывает границу 1,5 с", async () => {
    const { save, say, session, live } = setup();
    await save();
    const first = await say("За варотами пусто.", "table", 12500);
    const second = await say("За воротами пусто.", "table");
    await say("Захожу в дом", "table");
    const gm = await say("За воротами пусто!");
    expect(gm.replacedIds.sort()).toEqual([first.utterance!.id, second.utterance!.id].sort());
    expect((await say("За воротами пусто.", "table", 7500)).skipped).toBe("echo");
    expect((await say("За воротами пусто.", "table", 7499)).skipped).toBeNull();
    expect(live.utterances(session.id).map((u) => u.text)).toContain("Захожу в дом");
    expect(live.utterances(session.id)).toHaveLength(3);
  });

  it("не разрешает править чужую реплику, очищает только расшифровку", async () => {
    const { save, say, base, app, session, live, card } = setup();
    await save();
    const id = (await say("Спасибо")).utterance!.id;
    const url = base + "/" + id;
    const other = url.replace(session.id, card("session", "Другая").id);
    const change = { text: " Да ", speaker: "Эли", relevant: false };
    expect((await app.inject({ method: "PATCH", url: other, payload: change })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: other })).statusCode).toBe(404);
    for (const payload of [{}, { source: "table" }, { text: " " }, { speaker: "A".repeat(121) }]) {
      expect((await app.inject({ method: "PATCH", url, payload })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: "PATCH", url, payload: change })).json()).toMatchObject({ ...change, text: "Да" });
    expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(200);
    expect(live.utterances(session.id)).toEqual([]);
    await say("Бью");
    live.addEvent({ sessionId: session.id, title: "Бой", important: true, at: new Date().toISOString() });
    live.saveScene(session.id, { ...live.scene(session.id), summary: "В лесу" });
    expect((await app.inject({ method: "DELETE", url: base })).statusCode).toBe(200);
    expect(live.state(session.id)).toMatchObject({ utterances: [], events: [{ title: "Бой" }], scene: { summary: "В лесу" } });
  });

  it("ищет эхо за пределами последних 200 реплик даже при обратном порядке завершения", async () => {
    const { save, post, live, session } = setup();
    await save({ settings: { ...settings, baseUrl: "https://speech.example" } });
    let finish!: (response: Response) => void;
    const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ text: "У ворот стража." }));
    vi.stubGlobal("fetch", fetch);
    const pending = post("gm").then((res) => res.json());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const copy = (await post("table", 11000)).json().utterance;
    for (let i = 0; i < 201; i++) live.addUtterance({
      sessionId: session.id, text: "Позже", source: "table",
      startedAt: new Date(50000 + i * 1000).toISOString(), endedAt: new Date(51000 + i * 1000).toISOString(),
    });
    finish(Response.json({ text: "У ворот стража" }));
    expect((await pending).replacedIds).toEqual([copy.id]);
    const rows = live.utterances(session.id, 300);
    expect(rows).toHaveLength(202);
    expect(rows[0].source).toBe("gm");
  });

  it("при разрыве HTTP-соединения отменяет запрос к распознавателю без повтора", async () => {
    const { save, app, base, live, session, identity } = setup();
    await save();
    const origin = await app.listen({ port: 0, host: "127.0.0.1" });
    vi.unstubAllGlobals();
    const send = globalThis.fetch;
    const client = new AbortController();
    const upstream = vi.fn((_url, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason));
    }));
    vi.stubGlobal("fetch", upstream);
    const pending = send(origin + base + "?" + new URLSearchParams(identity()) + "&source=gm&startedAt=2026-01-01T00:00:00Z&endedAt=2026-01-01T00:00:01Z", {
      method: "POST", headers: { "content-type": "audio/wav" }, body: new Uint8Array(wav), signal: client.signal,
    });
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
    client.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(upstream.mock.calls[0][1].signal?.aborted).toBe(true));
    expect(upstream).toHaveBeenCalledOnce();
    expect(live.utterances(session.id)).toHaveLength(0);
  });

  it("очистка прерывает незавершённое распознавание", async () => {
    const { save, post, app, base, live, session } = setup();
    await save();
    const fetch = vi.fn((_url, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason));
    }));
    vi.stubGlobal("fetch", fetch);
    const pending = post().then((r) => r.json());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await app.inject({ method: "DELETE", url: base });
    expect(await pending).toMatchObject({ skipped: "cleared" });
    expect(live.utterances(session.id)).toEqual([]);
  });
});
