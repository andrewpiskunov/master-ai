import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AudioKitSchema } from "@master-ai/shared";
import { audioKitDir } from "./audio-kit.js";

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
