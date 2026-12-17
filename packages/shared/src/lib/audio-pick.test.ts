import { expect, it } from "vitest";
import { AudioTagsSchema, type AudioLink, type AudioTrack } from "../schemas/audio.js";
import { pickAudio } from "./audio-pick.js";

function track(id: string, tags = {}) {
  return { id, title: id, source: "bundle", kind: "music", tags: AudioTagsSchema.parse(tags) } as AudioTrack;
}
const pin: AudioLink = { id: "p", trackId: "a", campaignId: "c", documentId: null, relation: "pinned" };

it("подбирает музыку с YouTube, пропуская даже закреплённый фон и эффекты", () => {
  const music = { ...track("y"), source: "youtube" as const };
  expect(pickAudio({}, [{ ...track("a"), kind: "ambient" }, { ...track("b"), kind: "effect" }, music], [pin])
    .map((p) => p.track)).toEqual([music]);
});

it("объясняет совпадения, не удваивает бонус и исключает даже закреплённый трек", () => {
  const a = track("a", { scenes: ["combat"], moods: ["tense"], genres: ["horror"], energy: 5 });
  const query = { scene: "combat" as const, moods: a.tags.moods, genres: a.tags.genres, energy: 5 };
  const [best] = pickAudio(query, [track("b"), a], [pin]);
  expect(best.reason).toBe("бой, напряжение, ужасы, энергия 5/5; закреплён за кампанией");
  const card = { ...pin, documentId: "d" };
  expect(pickAudio(query, [a], [card, pin])[0].score).toBe(best.score);
  expect(pickAudio(query, [a], [card, { ...pin, relation: "excluded" }])).toEqual([]);
});

it("при равной оценке сначала ставит свои файлы, затем комплект и YouTube", () => {
  const tracks = [{ ...track("a"), source: "youtube" as const }, track("b"), { ...track("c"), source: "file" as const }];
  expect(pickAudio({}, tracks).map((p) => p.track.id)).toEqual(["c", "b", "a"]);
  expect(pickAudio({ scene: "combat" }, [track("b"), { ...track("a", { scenes: ["combat"] }), source: "youtube" }])[0].track.id).toBe("a");
});

it("учитывает близость энергии, вокал, давность и разрешает ничьи по названию", () => {
  const tracks = [track("z"), track("a"), track("v", { vocals: true }), track("f", { energy: 4 })];
  const ids = (history: string[]) => pickAudio({ energy: 5 }, tracks, [], history).map((p) => p.track.id);
  expect(ids([])).toEqual(["f", "a", "z", "v"]);
  tracks.reverse();
  expect(ids(["f", "z"])).toEqual(["a", "v", "z", "f"]);
  expect(ids(["1", "2", "3", "4", "5", "f"])).toEqual(["f", "a", "z", "v"]);
});

it("ставит тему карточки первой, только если карточка в сцене", () => {
  const tracks = [track("тема"), track("зал", { scenes: ["tavern"], moods: ["calm"] })];
  const link: AudioLink = { ...pin, trackId: "тема", documentId: "барон" };
  const first = (documents?: string[]) => pickAudio({ scene: "tavern", moods: ["calm"], documents }, tracks, [link])[0];
  expect(first(["барон"])).toMatchObject({ track: { id: "тема" }, reason: "закреплён за карточкой" });
  expect(first([]).track.id).toBe("зал");
  expect(pickAudio({ documents: [] }, tracks, [link])[0].reason).toBe("без совпадений");
  expect(first().track.id).toBe("зал");
});

it("без состава сцены оставляет только бонус кампании", () => {
  const card = { ...pin, documentId: "d" };
  const score = (links: AudioLink[], documents?: string[]) => pickAudio({ documents }, [track("a")], links)[0].score;
  expect(score([card])).toBe(0);
  expect(score([card], [])).toBe(0);
  expect(score([pin, card])).toBe(4);
  expect(score([pin, card], ["d"])).toBe(12);
});
