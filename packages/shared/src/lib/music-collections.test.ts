import { expect, it } from "vitest";
import { AudioTagsSchema, YouTubeIdSchema } from "../schemas/audio.js";
import { tableCues } from "./table-scene.js";
import { musicCollections } from "./music-collections.js";

it("в подборках есть только отдельные видео с уникальными идентификаторами, автором, назначением и метками", () => {
  const sources = new Set<string>();
  const styles = new Set<string>();
  for (const collection of musicCollections) {
    expect(collection.tracks.length, collection.title).toBeGreaterThan(1);
    for (const track of collection.tracks) {
      expect(YouTubeIdSchema.parse(track.video)).toBe(track.video);
      expect(sources.has(track.video), track.title).toBe(false);
      sources.add(track.video);
      expect(track.title && track.artist && track.use && track.situations.length).toBeTruthy();
      const tags = AudioTagsSchema.strict().parse(track.tags);
      expect(tags.scenes.length && tags.moods.length && tags.energy).toBeTruthy();
      tags.genres.forEach((g) => styles.add(g));
    }
  }
  expect(styles).toEqual(new Set(["fantasy", "dark_fantasy", "horror", "historical", "scifi", "modern", "postapoc"]));
});

it("каждую сцену из подборок может выбрать помощник", () => {
  const keys = new Set<string>(tableCues.map((cue) => cue.key));
  expect(keys.size).toBe(tableCues.length);
  const uses = musicCollections.flatMap(({ tracks }) => tracks.flatMap((track) => track.situations));
  expect([...new Set(uses)].filter((key) => !keys.has(key))).toEqual([]);
});
