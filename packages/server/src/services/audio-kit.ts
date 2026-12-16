import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { AudioKitEntrySchema, type AudioKitEntry } from "@master-ai/shared";
import { audioTracks } from "../db/schema.js";

export const audioKitDir = fileURLToPath(new URL("../../audio-kit/", import.meta.url));

function syncEntry(db: BetterSQLite3Database, entry: AudioKitEntry) {
  const { id, file, kind, title, artist, license, sourceUrl, tags, mimeType, size, durationMs, loudness } = entry;
  const previous = db.select().from(audioTracks).where(eq(audioTracks.id, id)).get();
  if (previous && previous.source !== "bundle") throw Error("UUID занят другим треком.");
  // Хэш описания позволяет не сбрасывать правки мастера при каждом запуске.
  const kitRevision = createHash("sha256").update(JSON.stringify(entry)).digest("hex");
  if (previous?.kitRevision === kitRevision) return;
  const now = new Date().toISOString();
  const values = {
    fileName: file, kind, title, artist: artist || null, sourceUrl, mimeType, size, durationMs, loudness, kitRevision,
    attribution: [title, artist, license].filter(Boolean).join(" · "),
    tags: previous?.tagsConfirmed ? previous.tags : JSON.stringify(tags), updatedAt: now,
  };
  if (previous) db.update(audioTracks).set(values).where(eq(audioTracks.id, id)).run();
  else db.insert(audioTracks).values({ ...values, id, source: "bundle", createdAt: now }).run();
}

export function syncAudioKit(db: BetterSQLite3Database, dir: string) {
  // Удалённые из комплекта и повреждённые записи не показываем, но сохраняем их метки и связи.
  const files = new Map<string, string>();
  let entries: unknown;
  try {
    entries = JSON.parse(readFileSync(join(dir, "kit.json"), "utf8"));
    if (!Array.isArray(entries)) throw Error("Ожидался список треков.");
  } catch (error) {
    console.warn("Не удалось прочитать audio-kit/kit.json.", error);
    return files;
  }
  for (const [index, raw] of entries.entries()) {
    try {
      const entry = AudioKitEntrySchema.parse(raw);
      const path = join(dir, entry.file);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size !== entry.size) throw Error("Проверьте файл и его размер.");
      syncEntry(db, entry);
      files.set(entry.id, path);
    } catch (error) {
      console.warn(`Пропущен трек № ${index + 1} в audio-kit/kit.json.`, error);
    }
  }
  return files;
}
