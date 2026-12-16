import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AudioKitSchema, searchAudio } from "@master-ai/shared";
import { audioKitDir } from "./audio-kit.js";

it("находит и бой, и таверну в комплекте, складывает сцены и не теряет список при непонятном запросе", () => {
  const entries = AudioKitSchema.parse(JSON.parse(readFileSync(join(audioKitDir, "kit.json"), "utf8")));
  const tracks = entries.filter((t) => t.kind === "music").map((t) => ({
    ...t, source: "bundle" as const, externalId: null, album: null, attribution: null, tagsConfirmed: true, createdAt: "", updatedAt: "",
  }));
  const query = "пьяный бой в таверне";
  const { rows, exactCount, understood } = searchAudio(tracks, query);
  expect(understood).toBe(true);
  expect(exactCount).toBe(0);
  const best = rows.slice(0, 5).flatMap(({ track }) => track.tags.scenes);
  expect(best).toEqual(expect.arrayContaining(["tavern", "combat"]));
  const both = { ...tracks[0], tags: { ...tracks[0].tags, scenes: ["combat", "tavern"] as ("combat" | "tavern")[], energy: 1 } };
  expect(searchAudio([...tracks, both], "весёлая драка в трактире").rows[0].track).toBe(both);
  const unknown = searchAudio(tracks, "абырвалг");
  expect(unknown.understood).toBe(false);
  expect(unknown.rows).toHaveLength(tracks.length);
  expect(unknown.rows.every((row) => row.reason)).toBe(true);
});

it("комплект в репозитории соответствует описанию, лицензиям и лимиту размера", () => {
  const entries = AudioKitSchema.parse(JSON.parse(readFileSync(join(audioKitDir, "kit.json"), "utf8")));
  const ids = new Set<string>();
  const names = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    const path = join(audioKitDir, entry.file);
    expect(lstatSync(path).isFile(), path).toBe(true);
    const data = readFileSync(path);
    expect(data.length, path).toBe(entry.size);
    expect(createHash("sha256").update(data).digest("hex"), path).toBe(entry.sha256.toLowerCase());
    ids.add(entry.id.toLowerCase());
    names.add(entry.file.toLowerCase());
    total += data.length;
  }
  expect(ids.size).toBe(entries.length);
  expect(names.size).toBe(entries.length);
  expect(total).toBeLessThanOrEqual(90 * 1024 * 1024);
  const files = readdirSync(audioKitDir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(mp3|m4a|aac|ogg|opus|flac|wav|webm|oga|aiff|wma)$/i.test(name));
  expect(files.sort()).toEqual(entries.map((e) => e.file).sort());
});
