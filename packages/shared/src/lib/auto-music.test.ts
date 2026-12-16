import { describe, expect, it } from "vitest";
import { AudioTagsSchema, type AudioLink, type AudioScene, type AudioTrack } from "../schemas/audio.js";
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
  return (now: number, scene: AudioScene | null, change: Partial<typeof player> = {}, history?: string[]) => {
    Object.assign(player, change);
    const before = state && { ...state };
    const result = autoMusic({ now, scene: { scene, moods: ["calm"], energy: 3, summary: "" }, player, state, tracks: library, links, history });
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
});
