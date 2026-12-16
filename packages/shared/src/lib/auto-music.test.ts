import { describe, expect, it } from "vitest";
import { AudioTagsSchema, type AudioLink, type AudioScene, type AudioTrack } from "../schemas/audio.js";
import type { LiveMoment } from "../schemas/live.js";
import { autoMusic, automaticTracks, musicStarted, type AutoMusicSource, type AutoMusicState } from "./auto-music.js";

function track(id: string, ...scenes: AudioScene[]): AudioTrack {
  return {
    id, title: id, kind: "music", source: "file", artist: null, album: null, mimeType: null,
    size: null, durationMs: null, attribution: null, externalId: null, sourceUrl: null, loudness: null, createdAt: "", updatedAt: "",
    tagsConfirmed: true, tags: AudioTagsSchema.parse({ scenes, energy: 3 }),
  };
}
const tracks = [track("зал", "tavern"), track("бой", "combat"), track("лес", "travel")];
const link: AudioLink = { id: "1", campaignId: "c", trackId: "зал", documentId: null, relation: "excluded" };

function sequence(library = tracks, links: AudioLink[] = [], locations: string[] = []) {
  let state: AutoMusicState | undefined;
  const player: Parameters<typeof autoMusic>[0]["player"] = { playing: false, trackId: null, paused: false };
  return (now: number, scene: AudioScene | null, change: Partial<typeof player> = {}, history?: string[],
    { moment, source, documents = [] }: { moment?: LiveMoment | null; source?: AutoMusicSource; documents?: string[] } = {}) => {
    Object.assign(player, change);
    if (change.trackId) state = musicStarted(state, now, change.trackId, links, "manual");
    const before = state && structuredClone(state);
    const result = autoMusic({ now, scene: { scene, moods: ["calm"], energy: 3, summary: "", documents }, moment, source, player, state, tracks: library, links, history, locations });
    expect(state).toEqual(before);
    expect(result.reason).toBeTruthy();
    state = result.state;
    if (result.action === "switch") Object.assign(player, { trackId: result.trackId, playing: true });
    return result;
  };
}

describe("автоматическая музыка", () => {
  it("сохраняет настроение при конце трека, смене исхода и повторном упоминании той же сцены", () => {
    const sad = { ...track("lament"), tags: AudioTagsSchema.parse({ scenes: ["finale"], moods: ["sad"] }) };
    const comfort = { ...track("memory"), tags: AudioTagsSchema.parse({ scenes: ["dialogue"], moods: ["sad", "calm"] }) };
    const win = { ...track("victory"), tags: AudioTagsSchema.parse({ scenes: ["finale"], moods: ["heroic"] }) };
    const boss = { ...track("boss"), tags: AudioTagsSchema.parse({ scenes: ["finale", "combat"], moods: ["tense", "epic"] }) };
    const library = [win, sad, comfort, boss];
    const player = { playing: true, trackId: "victory", paused: false };
    const input = { now: 100, source: "table" as const, moment: "combat_end" as const, tracks: library, player };
    const scene = { scene: "finale" as const, energy: 4, summary: "", documents: [] };
    const won = autoMusic({ ...input, scene: { ...scene, moods: ["heroic", "joyful"] }, history: ["victory"] });
    expect(automaticTracks(library, [], won.state, 110)).toEqual([win]);
    const manual = musicStarted(won.state, 125, win.id, [], "manual");
    const lost = autoMusic({ ...input, state: manual, scene: { ...scene, energy: 1, moods: ["sad"] } });
    expect(lost).toMatchObject({ action: "switch", trackId: "lament" });
    expect(automaticTracks(library, [], lost.state, 130)).toEqual([sad, comfort]);
  });

  it("при переходе от исследования к страху выбирает тревожную тему, даже если у неё другая метка места", () => {
    const day = { ...track("day"), tags: AudioTagsSchema.parse({ scenes: ["exploration"], moods: ["joyful"] }) };
    const night = { ...track("night"), tags: AudioTagsSchema.parse({ scenes: ["stealth"], moods: ["scary", "tense"] }) };
    const input = { now: 110, source: "table" as const, tracks: [day, night], player: { playing: true, trackId: "day", paused: false },
      moment: "scene_change" as const };
    const scene = { scene: "exploration" as const, energy: 3, summary: "", documents: [] };
    const first = autoMusic({ ...input, scene: { ...scene, moods: ["joyful"] } });
    expect(autoMusic({ ...input, state: first.state, scene: { ...scene, moods: ["scary", "tense", "dark"] } }))
      .toMatchObject({ action: "switch", trackId: "night" });
  });
  it("сразу снимает бой даже со свежим треком и выбирает скорбь, а не битву с боссом", () => {
    const sad = { ...track("lament", "dialogue"), tags: AudioTagsSchema.parse({ scenes: ["dialogue"], moods: ["sad"] }) };
    const library = [track("boss", "finale"), track("fight", "combat"), sad];
    const playing = { playing: true, trackId: "fight", paused: false };
    const loss = { scene: "finale" as const, moods: ["sad" as const], summary: "", energy: 1, documents: [] };
    const start = sequence(library)(0, "combat", {}, [], { moment: "combat_start", source: "tracker" });
    const input = { state: start.state, now: 100, scene: loss, moment: "combat_end" as const, source: "table" as const, player: playing };
    const change = autoMusic({ ...input, tracks: library });
    expect(change).toMatchObject({ action: "switch", trackId: "lament" });
    expect(autoMusic({ ...input, tracks: library.slice(0, 2) }).action).toBe("stop");
    expect(autoMusic({ ...input, tracks: library, player: { ...playing, paused: true } }).action).toBe("keep");
    expect(autoMusic({ ...input, tracks: library, state: change.state, player: { ...playing, trackId: "lament" } }).action).toBe("keep");
  });

  it("явный переход из речи обходит задержку, повтор не отменяет выбор мастера", () => {
    const step = sequence();
    const signal = { source: "table" as const, moment: "scene_change" as const };
    step(0, "travel", {}, [], signal);
    expect(step(100, "tavern", {}, [], signal)).toMatchObject({ action: "switch", trackId: "зал" });
    expect(step(200, "tavern", { trackId: "лес" }, [], signal).action).toBe("keep");
  });
  it("подтверждает сцену подряд и ждёт ровно 90 секунд даже после подтверждения", () => {
    const step = sequence();
    expect(step(0, "tavern").action).toBe("keep");
    expect(step(1, null).state.pending).toBeNull();
    expect(step(2, "tavern").action).toBe("keep");
    expect(step(3, "tavern")).toMatchObject({ action: "switch", trackId: "зал" });
    expect(step(1000, "travel").action).toBe("keep");
    expect(step(2000, "tavern").state.pending).toBeNull();
    expect(step(3000, "travel").state.scene).toBe("tavern");
    expect(step(90_002, "travel").action).toBe("keep");
    expect(step(90_003, "travel")).toMatchObject({ action: "switch", trackId: "лес" });
  });

  it("начало подтверждённого боя снимает ограничение времени", () => {
    const step = sequence();
    step(0, "tavern");
    step(10, "tavern");
    expect(step(20, "combat").action).toBe("keep");
    expect(step(30, "combat")).toMatchObject({ action: "switch", trackId: "бой" });
    expect(step(40, "combat", { playing: false }).action).toBe("keep");
    step(50, "travel");
    expect(step(60, "travel").action).toBe("keep");
    expect(step(90_030, "travel").action).toBe("switch");
  });

  it("завершение в трекере сразу возвращает музыку и не закрепляет её как ручной выбор", () => {
    const step = sequence();
    step(0, "combat", {}, [], { source: "tracker", moment: "combat_start" });
    expect(step(1000, "travel", {}, [], { source: "tracker", moment: "combat_end" })).toMatchObject({
      action: "switch", trackId: "лес", state: { manual: false, lastSwitchAt: 1000 },
    });
    expect(step(2000, "tavern", {}, [], { source: "suggest", moment: "scene_change" })).toMatchObject({
      action: "keep", retryAt: 91_000,
    });
  });

  it("завершение в трекере не снимает паузу мастера", () => {
    const step = sequence();
    step(0, "combat", {}, [], { source: "tracker", moment: "combat_start" });
    expect(step(1000, "travel", { paused: true, playing: false }, [], { source: "tracker", moment: "combat_end" }))
      .toMatchObject({ action: "keep", state: { scene: "travel" } });
  });

  it.each([null, "scene_change"] as const)("голос без combat_end требует двух одинаковых ответов подряд с moment=%s", (moment) => {
    const step = sequence();
    const voice = { source: "voice", moment } as const;
    step(0, "combat", {}, [], { source: "voice", moment: "combat_start" });
    expect(step(100_000, "travel", {}, [], voice)).toMatchObject({
      action: "keep", state: { scene: "combat", pending: "travel" },
    });
    step(110_000, "combat", {}, [], { source: "voice" });
    expect(step(120_000, "travel", {}, [], voice).state.scene).toBe("combat");
    expect(step(130_000, "travel", {}, [], voice)).toMatchObject({ action: "switch", trackId: "лес" });
  });

  it.each(["suggest", "voice"] as const)("combat_end от %s подтверждает сцену сразу, но сохраняет интервал", (source) => {
    const step = sequence();
    step(0, "combat", {}, [], { source, moment: "combat_start" });
    expect(step(10_000, "travel", {}, [], { source, moment: "combat_end" })).toMatchObject({
      action: "keep", state: { scene: "travel", pending: null }, retryAt: 90_000,
    });
  });

  it.each([null, "scene_change"] as const)("запрос по чату подтверждает выход из боя за один ответ с moment=%s", (moment) => {
    const step = sequence();
    step(0, "combat", {}, [], { moment: "combat_start" });
    expect(step(30_000, "travel", {}, [], { source: "suggest", moment })).toMatchObject({
      action: "keep", state: { scene: "travel", pending: null }, retryAt: 90_000,
    });
    expect(step(90_000, "travel")).toMatchObject({ action: "switch", trackId: "лес" });
    expect(step(190_000, "tavern", {}, [], { source: "suggest" })).toMatchObject({ action: "keep", state: { pending: "tavern" } });
  });

  it("после боя без известной сцены останавливает тему, сохраняя запрет её повтора", () => {
    const step = sequence(tracks, [{ ...link, relation: "pinned", trackId: "бой", documentId: "страж" }]);
    step(0, "combat", {}, [], { moment: "combat_start", documents: ["страж"] });
    expect(step(10, null, {}, [], { source: "tracker", moment: "combat_end" })).toMatchObject({
      action: "stop", state: { scene: null, pending: null, themes: { страж: 0 } },
    });
    expect(step(20, "travel", { playing: false }, [], { moment: "scene_change" })).toMatchObject({ action: "switch", trackId: "лес" });
  });

  it("не оставляет боевую тему, когда в библиотеке нет музыки для следующей сцены", () => {
    const step = sequence([tracks[1]]);
    step(0, "combat", {}, [], { moment: "combat_start" });
    expect(step(100_000, "travel", {}, [], { source: "suggest" })).toMatchObject({ action: "stop", state: { scene: "travel" } });
  });

  it("ручной выбор до первой сцены переживает автопереход и снимается при смене сцены", () => {
    const step = sequence();
    step(0, "tavern", { playing: true, trackId: "лес" });
    expect(step(100_000, "tavern").action).toBe("keep");
    const stable = step(120_000, "tavern");
    expect(musicStarted(stable.state, 120_001, "зал", [], "auto").manual).toBe(true);
    expect(step(130_000, "combat").action).toBe("keep");
    expect(step(150_000, "combat").action).toBe("switch");
  });

  it("не принимает всё тот же ручной трек за новый выбор после смены сцены", () => {
    const step = sequence();
    step(0, "tavern");
    step(1, "tavern");
    step(50_000, "tavern", { trackId: "свой" });
    step(60_000, "travel");
    expect(step(80_000, "travel").state.manual).toBe(false);
    expect(step(140_000, "travel").action).toBe("switch");
  });

  it("не включает музыку, которую мастер поставил на паузу, даже при смене сцены", () => {
    const step = sequence();
    step(0, "tavern");
    step(1, "tavern");
    step(100_000, "tavern", { playing: false, paused: true });
    step(120_000, "combat");
    expect(step(140_000, "combat").action).toBe("keep");
    expect(step(200_000, "combat", { paused: false, playing: true }).action).toBe("switch");
  });

  it("учитывает историю, оставляет подходящий трек и не берёт эффекты и исключения", () => {
    const other = track("гул", "tavern");
    const step = sequence([...tracks, other]);
    step(0, "tavern");
    expect(step(1, "tavern", {}, ["гул"])).toMatchObject({ trackId: "зал" });
    expect(step(100_000, "tavern", {}, ["зал"]).action).toBe("keep");
    const none = sequence([...tracks, { ...other, kind: "effect" }, track("тишина")], [link]);
    none(0, "tavern");
    expect(none(1, "tavern").action).toBe("keep");
    const mood = sequence([{ ...other, tags: AudioTagsSchema.parse({ moods: ["calm"] }) }]);
    mood(0, "travel");
    expect(mood(1, "travel")).toMatchObject({ trackId: "гул" });
  });

  describe("темы карточек и повороты", () => {
    const pin = (trackId: string, documentId: string): AudioLink => ({ id: trackId, campaignId: "c", trackId, documentId, relation: "pinned" });
    const library = [...tracks, track("тема барона", "dialogue"), track("зов маяка", "exploration"), track("ярость барона", "combat")];
    const links = [pin("тема барона", "барон"), pin("зов маяка", "маяк")];
    const at = (documents: string[], moment?: LiveMoment) => ({ documents, moment });
    function tavern(own = links) {
      const step = sequence(library, own);
      step(0, "tavern");
      expect(step(1, "tavern")).toMatchObject({ trackId: "зал" });
      return step;
    }

    it("включает тему при появлении персонажа или места сразу и держит её, пока они в сцене", () => {
      const step = tavern();
      expect(step(1000, "tavern", {}, [], at(["барон"]))).toMatchObject({ trackId: "тема барона", documentId: "барон" });
      expect(step(200_000, "tavern", {}, ["тема барона"], at(["барон"])).action).toBe("keep");
      expect(step(201_000, "tavern", {}, ["тема барона"], at(["барон", "маяк"]))).toMatchObject({ trackId: "зов маяка", documentId: "маяк" });
      expect(step(400_000, "tavern", {}, [], at([]))).toMatchObject({ trackId: "зал", documentId: undefined });
    });

    it("первое подтверждение сцены не обрывает тему, которая уже звучит", () => {
      const step = sequence(library, links);
      const here = at(["барон"]);
      expect(step(0, "tavern", {}, [], here)).toMatchObject({ trackId: "тема барона" });
      expect(step(100_000, "tavern", {}, ["тема барона"], here).action).toBe("keep");
    });

    it("не включает тему заново, когда персонаж ненадолго вышел и вернулся", () => {
      const step = tavern();
      step(1000, "tavern", {}, [], at(["барон"]));
      step(100_000, "tavern", {}, [], at([]));
      expect(step(110_000, "tavern", {}, [], at(["барон"])).action).toBe("keep");
      step(700_000, "tavern", {}, [], at([]));
      expect(step(710_000, "tavern", {}, [], at(["барон"]))).toMatchObject({ trackId: "тема барона" });
    });

    it("в бою не ставит спокойную тему, но включает боевую тему противника", () => {
      const step = tavern();
      expect(step(10, "combat", {}, [], at(["барон"], "combat_start"))).toMatchObject({ trackId: "бой" });
      const boss = tavern([pin("ярость барона", "барон")]);
      expect(boss(10, "combat", {}, [], at([], "combat_start")).action).toBe("switch");
      expect(boss(20, "combat", {}, [], at(["барон"]))).toMatchObject({ trackId: "ярость барона" });
    });

    it("появление темы снимает ручной выбор, карточка без темы его не трогает", () => {
      const step = tavern();
      step(100, "tavern", { trackId: "лес" });
      expect(step(200, "tavern", {}, [], at(["прохожий"])).action).toBe("keep");
      expect(step(300, "tavern", {}, [], at(["прохожий", "барон"]))).toMatchObject({ trackId: "тема барона" });
      step(400, "tavern", { paused: true, playing: false });
      expect(step(500, "tavern", {}, [], at(["маяк"])).action).toBe("keep");
    });

    it("в бой не пускает без метки, исключённая тема не вытесняет обычный трек", () => {
      const songs = [...library, track("вальс")];
      const pins = [pin("вальс", "барон"), pin("ярость барона", "барон"), { ...link, trackId: "ярость барона" }];
      const step = sequence(songs, pins);
      const fight = step(0, "combat", {}, [], at(["барон"], "combat_start"));
      expect(fight).toMatchObject({ action: "switch", trackId: "бой" });
      expect(automaticTracks(songs, pins, fight.state, 500)).toEqual([tracks[1]]);
      const none = sequence([tracks[0]]);
      none(0, "tavern", {}, [], at([], "scene_change"));
      expect(none(100, "combat", {}, [], at([], "combat_start")).action).toBe("stop");
    });

    it("не возвращает тему через общий подбор или следующий трек до истечения десяти минут", () => {
      const pins = [pin("зал", "барон"), pin("зов маяка", "маяк")];
      const step = sequence(tracks, pins);
      const first = step(0, "tavern", {}, [], at(["барон", "маяк"]));
      expect(first.state.themes).toEqual({ барон: 0 });
      step(100_000, "travel", {}, [], at([], "scene_change"));
      expect(step(200_000, "tavern", {}, [], at(["барон"], "scene_change")).action).toBe("keep");
      expect(automaticTracks(tracks, pins, first.state, 599_999)).not.toContain(tracks[0]);
      expect(step(600_000, "tavern", {}, [], at(["барон"]))).toMatchObject({ trackId: "зал" });
      expect(first.state.themes).toEqual({ барон: 0 });
    });

    it("снимает ручную блокировку при первом же повороте после нажатия", () => {
      const step = tavern();
      expect(step(50, "combat", { trackId: "лес" }, [], at([], "combat_start")))
        .toMatchObject({ action: "switch", trackId: "бой", state: { manual: false } });
    });

    it("помнит ручной выбор и интервал темы с момента нажатия между анализами", () => {
      const state = musicStarted(undefined, 123, "тема барона", links, "manual");
      expect(state).toMatchObject({ manual: true, lastSwitchAt: 123, themes: { барон: 123 } });
      expect(automaticTracks(library, links, state, 600_122).map((t) => t.id)).not.toContain("тема барона");
      expect(automaticTracks(library, links, state, 600_123).map((t) => t.id)).toContain("тема барона");
      const repeat = musicStarted({ ...state, waiting: true }, 50_000, "зал", links, "repeat");
      expect(repeat).toMatchObject({ waiting: true, lastSwitchAt: 123 });
    });

    it("помнит явную перемену и подтверждённую смену места до конца 90 секунд", () => {
      for (const explicit of [true, false]) {
        const step = sequence([track("a", "city"), track("b", "city")], [], ["улица", "порт"]);
        expect(step(0, "city", {}, [], at(["улица"], "scene_change"))).toMatchObject({ trackId: "a" });
        const ids = explicit ? ["улица"] : ["порт"];
        expect(step(10, "city", {}, ["a"], at(ids, explicit ? "scene_change" : undefined)).state.waiting).toBe(explicit);
        expect(step(89_999, "city", {}, ["a"], at(ids))).toMatchObject({ action: "keep", state: { waiting: true } });
        expect(step(90_000, "city", {}, ["a"], at(ids))).toMatchObject({ action: "switch", trackId: "b" });
      }
    });

    it("явный поворот подтверждает сцену сразу, а повтор начала боя музыку не дёргает", () => {
      const step = tavern();
      expect(step(10, "combat", {}, [], at([], "combat_start"))).toMatchObject({ trackId: "бой" });
      expect(step(200_000, "combat", {}, ["бой"], at([], "combat_start")).action).toBe("keep");
      expect(step(300_000, "travel", {}, [], at([], "combat_end"))).toMatchObject({ trackId: "лес" });
      const other = sequence([track("лес", "travel"), track("горы", "travel")]);
      other(0, "travel");
      const first = other(1, "travel");
      const name = first.action === "switch" ? first.trackId : "";
      expect(other(1000, "travel", {}, [name], at([], "scene_change")).action).toBe("keep");
      expect(other(100_000, "travel", {}, [name], at([], "scene_change"))).toMatchObject({ action: "switch", trackId: name === "лес" ? "горы" : "лес" });
    });
  });
});
