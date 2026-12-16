// Из корня репозитория запустите pnpm bench:table. SQLite в памяти, без микрофона и внешних запросов.
import assert from "node:assert/strict";
import { autoMusic, collectedVideos, parseCombat, tableCue, tableScene, type AutoMusicState } from "../packages/shared/src/index.js";
import { createDb } from "../packages/server/src/db/client.js";
import { AudioService } from "../packages/server/src/services/audio.js";
import { CampaignService } from "../packages/server/src/services/campaigns.js";
import { ConversationService } from "../packages/server/src/services/conversations.js";
import { DocumentService } from "../packages/server/src/services/documents.js";
import { LiveService } from "../packages/server/src/services/live.js";
import { textToDoc } from "../packages/server/src/services/proposals.js";

// Сценарий включает отвлечённые реплики, косвенное описание места и разные исходы.
const sample = [
  ["Мы прибыли к Кривому Якорю.", "tavern"],
  ["Кто запишет покупки?", undefined],
  ["На нас внезапно набросились разбойники.", "combat"],
  ["А что, если все персонажи погибли?", undefined],
  ["Последний противник пал.", "victory"],
  ["Мы вошли под лиловую вывеску, видим флюгер и Базиля.", "tavern"],
  ["Началась погоня!", "chase"],
  ["Из героев никто не выжил.", "loss"],
  ["Герои разбили лагерь.", "rest"],
  ["В прошлой сессии мы выиграли.", undefined],
  ["Герои вошли в тронный зал дворца.", "palace"],
  ["Король принимает нас на аудиенции.", "audience"],
  ["Советник обвиняет вас в измене.", "accusation"],
  ["За окнами идёт дождь.", undefined, "rain"],
  ["Вас окружают стражники.", "surround"],
  ["Вас атакует древний дракон.", "boss"],
  ["Критическое попадание.", undefined, "critical"],
  ["Герои победили.", "victory"],
  ["Если победили, делим добычу?", undefined],
  ["Мы вошли в заброшенную библиотеку.", "library"],
] as const;
const { db, sqlite } = createDb(":memory:");
const campaignId = new CampaignService(db).create({ name: "Проверка отклика" }).id;
const docs = new DocumentService(db);
const live = new LiveService(db);
const audio = new AudioService(db, "");
audio.syncKit();
if (process.argv.includes("--collections")) audio.addCollection([...collectedVideos.keys()]);
const tracks = audio.list();
const sessionId = docs.create({ campaignId, type: "session", title: "Тест" }).id;
if (process.argv.includes("--combat")) {
  const combatants = Array.from({ length: 20 }, (_, i) => ({
    name: (i < 5 ? "Капитан " : "Стражник ") + (i + 1), side: i < 5 ? "Герои" : "Противники", hp: 16,
  }));
  docs.update(sessionId, { fields: { combat: { combatants } } });
  assert.equal(parseCombat(docs.get(sessionId)?.fields.combat).combatants.length, combatants.length);
  console.log("Трекер боя · 20 участников");
}
const place = docs.create({ campaignId, type: "location", title: "Кривой Якорь",
  contentJson: textToDoc("Трактир у причала. Лиловая вывеска, медный флюгер, хозяин Базиль.") });
const locations = [place.id];
for (let i = 1; i < 500; i++) {
  const spot = i % 4 === 0;
  const doc = docs.create({ campaignId, type: spot ? "location" : "npc", title: (spot ? "Пристань " : "Стражник ") + i,
    contentJson: textToDoc(spot ? "Старый причал, лодки. Медный флюгер." : "Охраняет ворота, знает Базиля.") });
  if (spot) locations.push(doc.id);
}
// В проекте накопились старые беседы и длинная история текущей игры.
// Последние записи журнала встречаются гораздо реже обычных сообщений.
const conversations = new ConversationService(db);
const insert = sqlite.prepare("INSERT INTO messages(id, conversation_id, role, content, created_at, meta) VALUES (?, ?, ?, ?, ?, ?)");
sqlite.transaction(() => {
  for (let game = 0; game < 20; game++) {
    const id = game === 19 ? sessionId : docs.create({ campaignId, type: "session", title: "Встреча " + game }).id;
    const conv = conversations.getOrCreateForDocument(campaignId, id);
    for (let line = 0; line < 1000; line++) {
      const number = game * 1000 + line;
      const at = new Date(Date.UTC(2025, 0, 1) + number * 3000).toISOString();
      const meta = line % 10 ? { actorKind: "pc" } : { log: { title: "Столб у дороги", important: false } };
      insert.run("msg-" + number, conv.id, "user", "Спрашиваю про дорогу. ".repeat(12), at, JSON.stringify(meta));
    }
  }
})();
const write: number[] = [];
const pick: number[] = [];
const endToEnd: number[] = [];
let state: AutoMusicState | undefined;
let trackId: string | null = null;
const history: string[] = [];
const warmup = 200;
for (let i = 0; i < 1000 + warmup; i++) {
  const [text, expected, detail] = sample[i % sample.length];
  const now = Date.UTC(2026, 0, 1) + i * 3000;
  const input = { sessionId, source: "gm" as const, text,
    startedAt: new Date(now - 1000).toISOString(), endedAt: new Date(now).toISOString() };
  const t0 = performance.now();
  const result = live.saveSpeech(input, 0, String(i));
  const t1 = performance.now();
  const cue = tableCue(result.signal);
  if (cue) {
    const scene = { ...tableScene(cue, result.documents), details: result.details };
    const decision = autoMusic({ state, now, scene, moment: cue.moment, source: "table",
      locations, tracks, history, player: { trackId, playing: !!trackId, paused: false } });
    state = decision.state;
    if (decision.action === "switch") {
      trackId = decision.trackId;
      history.unshift(trackId);
      history.length = Math.min(history.length, 5);
    } else if (decision.action === "stop") trackId = null;
  }
  const t2 = performance.now();
  assert.equal(result.signal, expected, text);
  if (detail) assert.equal(result.details?.focus, detail, text);
  if (expected === "tavern") assert.ok(result.documents?.includes(place.id), text);
  if (expected === "loss") assert.ok(tracks.find((track) => track.id === trackId)?.tags.moods.includes("sad"), text);
  if (i < warmup) continue;
  write.push(t1 - t0);
  if (cue) {
    pick.push(t2 - t1);
    endToEnd.push(t2 - t0);
  }
}
sqlite.close();

function report(name: string, values: number[]) {
  values.sort((a, b) => a - b);
  const p = (percent: number) => values[Math.ceil(values.length * percent / 100) - 1].toFixed(3);
  console.log(name, "· n =", values.length, "· P50", p(50), "мс · P95", p(95), "мс · P99", p(99), "мс");
}
console.log("SQLite в памяти · 500 карточек · 20 000 сообщений · фонотека", tracks.length, "записей · после прогрева", warmup, "реплик");
report("Поиск, разбор и сохранение всех реплик", write);
report("Выбор музыки при смене сцены", pick);
report("От текста до решения плеера при смене сцены", endToEnd);
console.log("Замер не включает захват, STT, HTTP, отрисовку и начало воспроизведения.");
