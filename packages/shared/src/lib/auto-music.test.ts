import { describe, expect, it } from "vitest";
import { AudioTagsSchema, type AudioLink, type AudioScene, type AudioTrack } from "../schemas/audio.js";
import type { LiveMoment } from "../schemas/live.js";
import { autoMusic, type AutoMusicState } from "./auto-music.js";

function track(id: string, ...scenes: AudioScene[]): AudioTrack {
  return {
    id, title: id, kind: "music", source: "file", artist: null, album: null, mimeType: null,
    size: null, durationMs: null, attribution: null, externalId: null, sourceUrl: null, loudness: null, createdAt: "", updatedAt: "",
    tagsConfirmed: true, tags: AudioTagsSchema.parse({ scenes, energy: 3 }),
  };
}
const tracks = [track("зал", "tavern"), track("бой", "combat"), track("лес", "travel")];
const link: AudioLink = { id: "1", campaignId: "c", trackId: "зал", documentId: null, relation: "excluded" };

function sequence(library = tracks, links: AudioLink[] = []) {
  let state: AutoMusicState | undefined;
  const player: Parameters<typeof autoMusic>[0]["player"] = { playing: false, trackId: null, startedBy: null };
  return (now: number, scene: AudioScene | null, change: Partial<typeof player> = {}, history?: string[],
    { moment, documents = [] }: { moment?: LiveMoment; documents?: string[] } = {}) => {
    Object.assign(player, change);
    const before = state && { ...state };
    const result = autoMusic({ now, scene: { scene, moods: ["calm"], energy: 3, summary: "", documents }, moment, player, state, tracks: library, links, history });
    expect(state).toEqual(before);
    expect(result.reason).toBeTruthy();
    state = result.state;
    if (result.action === "switch") Object.assign(player, { trackId: result.trackId, startedBy: "auto", playing: true });
    return result;
  };
}

describe("автоматическая музыка", () => {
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

  it("только начало подтверждённого боя снимает ограничение времени", () => {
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

  it("ручной выбор до первой сцены переживает автопереход и снимается при смене сцены", () => {
    const step = sequence();
    step(0, "tavern", { startedBy: "manual", playing: true, trackId: "лес" });
    expect(step(100_000, "tavern").action).toBe("keep");
    expect(step(120_000, "tavern", { startedBy: "auto" }).state.manual).toBe(true);
    expect(step(130_000, "combat").action).toBe("keep");
    expect(step(150_000, "combat").action).toBe("switch");
  });

  it("не принимает всё тот же ручной трек за новый выбор после смены сцены", () => {
    const step = sequence();
    step(0, "tavern");
    step(1, "tavern");
    step(50_000, "tavern", { startedBy: "manual", trackId: "свой" });
    step(60_000, "travel");
    expect(step(80_000, "travel").state.manual).toBe(false);
    expect(step(140_000, "travel").action).toBe("switch");
  });

  it("не включает музыку, которую мастер поставил на паузу, даже при смене сцены", () => {
    const step = sequence();
    step(0, "tavern");
    step(1, "tavern");
    step(100_000, "tavern", { playing: false, startedBy: "manual" });
    step(120_000, "combat");
    expect(step(140_000, "combat").action).toBe("keep");
    expect(step(200_000, "combat", { playing: true }).action).toBe("switch");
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
      step(100, "tavern", { startedBy: "manual", trackId: "лес" });
      expect(step(200, "tavern", {}, [], at(["прохожий"])).action).toBe("keep");
      expect(step(300, "tavern", {}, [], at(["прохожий", "барон"]))).toMatchObject({ trackId: "тема барона" });
      step(400, "tavern", { startedBy: "manual", playing: false });
      expect(step(500, "tavern", {}, [], at(["маяк"])).action).toBe("keep");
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
