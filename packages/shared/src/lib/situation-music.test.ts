import { expect, it } from "vitest";
import {
  AudioTagsSchema, AudioTrackSchema, automaticTracks, autoMusic, collectedVideos, musicStarted, pickAudio,
  matchesAtmosphere, tableCue, tableCues, tableScene, type AudioTrack, type AutoMusicState,
} from "../index.js";

function music(id: string, tags: object): AudioTrack {
  return AudioTrackSchema.parse({
    id, title: id, kind: "music", source: "file", artist: null, album: null, mimeType: null, size: null,
    durationMs: null, attribution: null, externalId: null, sourceUrl: null, loudness: null,
    createdAt: "", updatedAt: "", tagsConfirmed: true, tags,
  });
}
function song(title: string): AudioTrack {
  const entry = [...collectedVideos.values()].find((item) => item.title === title)!;
  return { ...music(title, entry.tags), source: "youtube", album: entry.album, externalId: entry.video };
}
function hear(key: string, tracks: AudioTrack[], state?: AutoMusicState, trackId: string | null = null) {
  const cue = tableCue(key)!;
  return autoMusic({ tracks, now: 500, state, scene: {
    ...tableScene(cue), lastSignal: { key, at: "2026-01-01T10:00:00Z", id: key },
  }, source: "table", moment: cue.moment, player: { trackId, playing: !!trackId, paused: false } });
}

it("сберегает кульминацию для босса и переносит изменение силы боя в автопродолжение", () => {
  const boss = song("Welcome, Imlerith");
  const regular = song("Silver For Monsters");
  const library = [boss, regular];
  const ordinary = hear("combat", library);
  expect(ordinary).toMatchObject({ action: "switch", trackId: regular.id });
  expect(automaticTracks(library, [], ordinary.state, 510)).toEqual([regular]);
  const turn = hear("boss", library, ordinary.state, regular.id);
  expect(turn).toMatchObject({ action: "switch", trackId: boss.id });
  expect(hear("boss", library, turn.state, boss.id).action).toBe("keep");
  expect(hear("combat", [boss]).action).toBe("keep");
  expect(hear("boss", [regular])).toMatchObject({ action: "switch", trackId: regular.id });
});

it("при смене обстановки учитывает конкретное назначение и сохраняет ручной выбор при повторе", () => {
  const music = [song("Tense Negotiations"), song("The Illusive Man"), song("Gala Night")];
  const first = hear("audience", music);
  expect(first).toMatchObject({ action: "switch", trackId: "Gala Night" });
  const next = hear("accusation", music, first.state, "Gala Night");
  expect(next).toMatchObject({ action: "switch", trackId: "Tense Negotiations" });
  const manual = musicStarted(next.state, 500, "The Illusive Man", [], "manual");
  expect(hear("accusation", music, manual, "The Illusive Man").action).toBe("keep");
  const pick = pickAudio({ scene: "dialogue", moods: ["tense"], situation: "accusation" }, music)[0];
  expect(pick.track.title).toBe("Tense Negotiations");
  expect(pick.reason).toContain("обвинение");
  const edited = { ...music[0], tags: AudioTagsSchema.parse({ scenes: ["rest"], moods: ["joyful"] }) };
  expect(pickAudio({ scene: "dialogue", situation: "accusation" }, [edited])[0].score).toBe(0);
});

it("при отсутствии интернета подбирает тревожную инструментальную тему без музыки финала и боя", () => {
  const tracks = [
    music("lament", { scenes: ["dialogue", "finale"], moods: ["sad"] }),
    music("victory", { scenes: ["finale"], moods: ["epic", "heroic"] }),
    music("investigation", { scenes: ["stealth", "exploration"], moods: ["mysterious", "tense"] }),
    music("battle", { scenes: ["combat"], moods: ["tense", "heroic"] }),
  ];
  expect(hear("accusation", tracks)).toMatchObject({ action: "switch", trackId: "investigation" });
  expect(hear("surround", tracks)).toMatchObject({ action: "switch", trackId: "investigation" });
});

it("по всему каталогу предпочитает трек своей ситуации даже при одинаковых жанре, настроении и темпе", () => {
  const tracks = [...collectedVideos.values()].map(({ title }) => song(title));
  for (const { key } of tableCues.filter((cue) => cue.layer !== "detail")) {
    const result = hear(key, tracks);
    expect(result.action, key).toBe("switch");
    const chosen = result.action === "switch" && tracks.find((track) => track.id === result.trackId);
    expect(chosen && collectedVideos.get(chosen.externalId!)!.situations, key).toContain(key);
  }
});

it("каждой смене музыки соответствует хотя бы один тематический вариант, доступный по тегам", () => {
  const tracks = [...collectedVideos.values()].map(({ title }) => song(title));
  const missing = tableCues.filter((cue) => cue.layer !== "detail" && !tracks.some((track) =>
    collectedVideos.get(track.externalId!)!.situations.includes(cue.key) &&
    matchesAtmosphere(track, cue.scene, cue.moods, cue.key)));
  expect(missing.map((cue) => cue.key)).toEqual([]);
});
