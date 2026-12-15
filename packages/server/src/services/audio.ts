import { desc } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { AudioTagsSchema, type AudioTrack } from "@master-ai/shared";
import { audioTracks } from "../db/schema.js";

type TrackRow = typeof audioTracks.$inferSelect;

// Имя файла на диске и внешний id наружу не отдаём: звук запрашивают по id трека.
function toTrack({ fileName: _fileName, externalId: _externalId, ...row }: TrackRow): AudioTrack {
  return { ...row, tags: AudioTagsSchema.parse(JSON.parse(row.tags)), tagsConfirmed: row.tagsConfirmed === 1 } as AudioTrack;
}

// Фонотека мастера, общая для всех кампаний. dir — папка со звуковыми файлами.
export class AudioService {
  constructor(private db: BetterSQLite3Database, readonly dir: string) {}

  list(): AudioTrack[] {
    return this.db.select().from(audioTracks).orderBy(desc(audioTracks.createdAt)).all().map(toTrack);
  }
}
