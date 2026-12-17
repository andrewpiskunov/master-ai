import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  AudioTagsSchema, UtteranceSchema, autoMusic, type AudioScene, type AudioTrack, type AutoMusicState,
  type LiveScene, type SpeechSource,
} from "../packages/shared/src/index.js";
import { createDb } from "../packages/server/src/db/client.js";
import { loadProvider } from "../packages/server/src/llm/config.js";
import { FakeProvider } from "../packages/server/src/llm/fake.js";
import type { LLMProvider } from "../packages/server/src/llm/provider.js";
import { providerForCampaign } from "../packages/server/src/llm/resolve.js";
import { CampaignService } from "../packages/server/src/services/campaigns.js";
import { ConversationService } from "../packages/server/src/services/conversations.js";
import { Director } from "../packages/server/src/services/director.js";
import { DocumentService } from "../packages/server/src/services/documents.js";
import { LiveService } from "../packages/server/src/services/live.js";
import { LiveAnalysisService } from "../packages/server/src/services/live-analysis.js";
import { textToDoc } from "../packages/server/src/services/proposals.js";
import { UsageService } from "../packages/server/src/services/usage.js";
import { latencySummary, replayApi } from "./live-replay.options.js";

type Line = { at: number; source: SpeechSource; text: string };
const args = process.argv.slice(2);
const api = replayApi(args, process.env);
// --real или --real=gpt-6-luna, чтобы сравнить быстрые модели на одной сцене.
const real = args.find((arg) => /^--real(=|$)/.test(arg));
const model = real?.split("=")[1];
const path = args.find((arg) => !arg.startsWith("--")) ?? new URL("./live-replay.json", import.meta.url);
const lines: Line[] = JSON.parse(await readFile(path, "utf8"));
const speech = UtteranceSchema.pick({ source: true, text: true });
if (!Array.isArray(lines) || !lines.length || lines.some((line) => !speech.safeParse(line).success ||
  !Number.isFinite(line.at) || line.at < 0)) throw new Error("Нужен массив реплик с at в секундах, source и text.");
lines.sort((a, b) => a.at - b.at);

// Ответы заглушки воспроизводят повороты вымышленной сцены по ключевым фразам.
function sample(previous: LiveScene, prompt: string) {
  // В одной порции может быть лишь часть очереди. Номера относятся к текущему запросу.
  const batch = [...prompt.matchAll(/^\d+\. (?:Игроки|Мастер): (.*)$/gm)].map(([, text]) => ({ text }));
  const utterances = batch.map(({ text }, i) => ({
    n: i + 1, relevant: !/пиццу/iu.test(text), speaker: /я мира/iu.test(text) ? "Мира" : null,
  }));
  const events = [];
  const hints = [];
  let moment = null;
  let scene = previous.scene ?? "tavern";
  let summary = previous.summary || "Мира расспрашивает хозяйку таверны.";
  for (const [i, line] of batch.entries()) {
    if (/спор с людьми/iu.test(line.text)) {
      events.push({ n: i + 1, title: "Лада рассказала о споре лодочника", important: false });
    } else if (/проверка убеждения/iu.test(line.text)) {
      moment = "check";
      hints.push({
        title: "Разговорить Ладу", checkId: "ability", check: "Харизма (Убеждение), СЛ 15", rule: null,
        outcomes: [{ name: "Успех", text: "Лада называет место встречи." }, { name: "Провал", text: "Она просит вывести её из зала." }],
      });
    } else if (/начинается бой/iu.test(line.text)) {
      scene = "combat";
      moment = "combat_start";
      summary = "Лада упомянула мельницу. В таверне идёт бой.";
      events.push({ n: i + 1, title: "Началась схватка в таверне", important: true });
    } else if (/бой окончен/iu.test(line.text)) {
      scene = "rest";
      moment = "combat_end";
      summary = "Стража увела нападавших. Отряд отдыхает перед дорогой к мельнице.";
      events.push({ n: i + 1, title: "Люди сборщика сдались страже", important: true });
    }
  }
  const present = [...prompt.matchAll(/^Карточка (\d+) \([^)]+\) (.+)$/gm)]
    .filter(([, , title]) => title === "Три цапли" || (title === "Лада" && scene !== "rest"))
    .map(([, n]) => Number(n));
  return JSON.stringify({ summary, scene, moods: [scene === "combat" ? "tense" : "calm"],
    energy: scene === "combat" ? 5 : 2, confidence: 1, moment, present, events, hints, utterances });
}

function track(scene: AudioScene, title: string): AudioTrack {
  return {
    id: scene, title, source: "file", kind: "music", artist: null, album: null, mimeType: null,
    durationMs: null, attribution: null, size: null, externalId: null, sourceUrl: null, loudness: null, createdAt: "", updatedAt: "",
    tagsConfirmed: true, tags: AudioTagsSchema.parse({ scenes: [scene] }),
  };
}

const { db, sqlite } = createDb(":memory:");
try {
  const campaignsSvc = new CampaignService(db);
  campaignsSvc.systems.syncBuiltin(fileURLToPath(new URL("../packages/server/systems", import.meta.url)));
  const campaign = campaignsSvc.create({ name: "Три цапли", systemId: "dnd5e" });
  if (real) campaignsSvc.update(campaign.id, { llmSettings: { fast: { provider: "cli", ...(model && { model }) } } });
  const documentsSvc = new DocumentService(db);
  const session = documentsSvc.create({ campaignId: campaign.id, type: "session", title: "Пропавший лодочник" });
  // У Лады есть своя тема: она должна зазвучать, когда хозяйка подойдёт к столу, а не когда её упомянут.
  const card = (type: string, title: string, text: string) =>
    documentsSvc.create({ campaignId: campaign.id, type, title, contentJson: textToDoc(text) });
  const lada = card("npc", "Лада", "Хозяйка таверны «Три цапли». Боится людей сборщика пошлин.");
  const boatman = card("npc", "Лодочник Савва", "Пропал три дня назад.");
  card("location", "Три цапли", "Людная таверна у пристани.");
  const links = [lada, boatman].map((doc) => ({
    id: doc.id, campaignId: campaign.id, documentId: doc.id, trackId: doc.id, relation: "pinned" as const,
  }));
  const liveSvc = new LiveService(db);
  const usage = new UsageService(db);
  const fake: LLMProvider = {
    complete(input, opts) {
      const answer = sample(liveSvc.scene(session.id), input.messages[0].content);
      return new FakeProvider([answer]).complete(input, opts);
    },
  };
  const provider = api ?? (real ? loadProvider() : fake);
  const durations: number[] = [];
  const directorSvc = new Director(db, { liveSvc, documentsSvc, campaignsSvc, systemsSvc: campaignsSvc.systems });
  const analysis = new LiveAnalysisService({
    liveSvc, documentsSvc, campaignsSvc, systemsSvc: campaignsSvc.systems, conversationsSvc: new ConversationService(db), directorSvc,
    // Стенд только показывает предложения, без вопроса ничего не создаёт.
    suggestionActions: { automate() {} } as never,
    llmFor: (_, task) => providerForCampaign(campaignsSvc.llmConfig(campaign.id), provider, task),
    trackUsage: (_, feature) => ({ onUsage: (u) => usage.record(campaign.id, feature, u) }),
  });
  const tracks = [track("tavern", "Три цапли"), track("combat", "Переполох"), track("rest", "Тихий вечер"),
    { ...track("dialogue", "Тема Лады"), id: lada.id }, { ...track("dialogue", "Тема лодочника"), id: boatman.id }];
  const player: Parameters<typeof autoMusic>[0]["player"] = { trackId: null, playing: false, startedBy: null };
  let state: AutoMusicState | undefined;
  const start = Date.now();
  let index = 0;
  console.log(api ? "Прямой API" : real ? "CLI" : "FakeProvider");
  let pending = 0;
  const shown = new Set<string>();
  for (let sec = 20; index < lines.length || pending; sec += 20) {
    while (index < lines.length && lines[index].at <= sec) {
      const line = lines[index++];
      const at = new Date(start + line.at * 1000).toISOString();
      liveSvc.addUtterance({ sessionId: session.id, startedAt: at, endedAt: at, source: line.source, text: line.text });
    }
    const now = start + sec * 1000;
    const begin = performance.now();
    const result = await analysis.analyze(session, false, undefined, now);
    pending = result.status === "done" ? result.pending : 0;
    const elapsed = performance.now() - begin;
    console.log(`${sec} с · ${result.status} · ${Math.round(elapsed)} мс · в очереди ${result.pending} ${result.message}`);
    if (result.status === "failed") process.exitCode = 1;
    if (result.status !== "done") continue;
    durations.push(elapsed);
    if (api) continue;
    const fresh = (id: string) => !shown.has(id) && !!shown.add(id);
    for (const { id, data } of directorSvc.list(session.id)) {
      // Факты собираются в одну карточку, поэтому новые ищем внутри неё.
      if (data.kind === "note") {
        for (const fact of data.items) if (fresh(fact.id)) console.log("  В журнал ·", fact.important ? "★" : "", fact.title);
      } else if (!fresh(id)) continue;
      else if (data.kind === "check") {
        console.log("  Проверка ·", data.hint.title, "·", data.hint.check);
        for (const outcome of data.hint.outcomes) console.log("   ", outcome.name, "·", outcome.text);
      } else console.log("  Предложение ·", data.kind, "·", "title" in data ? data.title : "text" in data ? data.text : "changes" in data ? data.changes.join(" · ") : "");
    }
    for (const event of result.events) console.log("  Журнал ·", event.important ? "★" : "", event.title);
    if (!result.sceneChecked) continue;
    const names = documentsSvc.listByCampaign(campaign.id).filter((d) => result.scene.documents.includes(d.id)).map((d) => d.title);
    console.log("  Сцена ·", result.scene.scene, "·", result.moment ?? "—", "·", names.join(", ") || "карточек нет");
    const decision = autoMusic({ state, now, player, tracks, links, scene: result.scene, moment: result.moment });
    state = decision.state;
    if (decision.action === "switch") {
      Object.assign(player, { trackId: decision.trackId, playing: true, startedBy: "auto" });
      console.log("  Музыка ·", tracks.find((t) => t.id === decision.trackId)?.title, "·", decision.reason);
    }
  }
  console.log("Запросов", usage.statsByCampaign(campaign.id).total.requests);
  console.log(latencySummary(durations));
} finally {
  sqlite.close();
}
