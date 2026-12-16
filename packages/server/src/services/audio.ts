import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  AudioTagsSchema, type AudioBatch, type AudioLink, type AudioPatch, type AudioTags, type AudioTrack,
} from "@master-ai/shared";
import { audioLinks, audioTracks } from "../db/schema.js";
import { AudioError, saveAudio } from "./audio-files.js";

type TrackRow = typeof audioTracks.$inferSelect;

// Имя файла на диске и внешний id наружу не отдаём: звук запрашивают по id трека.
function toTrack({ fileName: _fileName, externalId: _externalId, ...row }: TrackRow): AudioTrack {
  return { ...row, tags: AudioTagsSchema.parse(JSON.parse(row.tags)), tagsConfirmed: row.tagsConfirmed === 1 } as AudioTrack;
}

function merge<T>(list: T[], add: T[] = [], remove: T[] = []) {
  return [...new Set([...list, ...add])].filter((v) => !remove.includes(v));
}

// Фонотека мастера, общая для всех кампаний. dir — папка со звуковыми файлами.
export class AudioService {
  constructor(private db: BetterSQLite3Database, readonly dir: string) {}

  list(): AudioTrack[] {
    return this.db.select().from(audioTracks).orderBy(desc(audioTracks.createdAt)).all().map(toTrack);
  }

  get(id: string): AudioTrack {
    const row = this.db.select().from(audioTracks).where(eq(audioTracks.id, id)).get();
    if (!row) throw new AudioError(404, "Трек не найден. Обновите список.");
    return toTrack(row);
  }

  upload(name: string, stream: Readable, signal: AbortSignal, energy?: number) {
    return saveAudio(this.dir, name, stream, signal, (file) => {
      const now = new Date().toISOString();
      return toTrack(this.db.insert(audioTracks).values({
        ...file, source: "file", fileName: file.id, createdAt: now, updatedAt: now,
        tags: JSON.stringify({ energy }),
      }).returning().get());
    });
  }

  private update(track: AudioTrack, patch: AudioPatch, confirmed: boolean) {
    const tags = AudioTagsSchema.safeParse({ ...track.tags, ...patch.tags });
    if (!tags.success) throw new AudioError(400, `«${track.title}» — максимум 6 сцен, 6 настроений и 4 жанра. Уберите лишние метки.`);
    return toTrack(this.db.update(audioTracks).set({
      ...patch, tags: JSON.stringify(tags.data), tagsConfirmed: Number(confirmed), updatedAt: new Date().toISOString(),
    }).where(eq(audioTracks.id, track.id)).returning().get());
  }

  patch(id: string, patch: AudioPatch) {
    const track = this.get(id);
    return this.update(track, patch, patch.tags ? true : patch.tagsConfirmed ?? track.tagsConfirmed);
  }

  batch({ ids, add, remove, energy, vocals }: AudioBatch) {
    return this.db.transaction(() => ids.map((id) => {
      const track = this.get(id);
      const tags = track.tags;
      return this.update(track, { tags: {
        scenes: merge(tags.scenes, add?.scenes, remove?.scenes),
        moods: merge(tags.moods, add?.moods, remove?.moods),
        genres: merge(tags.genres, add?.genres, remove?.genres),
        energy: energy === undefined ? tags.energy : energy,
        vocals: vocals === undefined ? tags.vocals : vocals,
      } }, true);
    }));
  }

  applySuggestions(suggestions: Map<string, AudioTags>) {
    return this.db.transaction(() => {
      const updated: AudioTrack[] = [];
      for (const [id, tags] of suggestions) {
        // Пока модель отвечала, мастер мог подтвердить метки или удалить трек.
        const row = this.db.select().from(audioTracks).where(eq(audioTracks.id, id)).get();
        if (!row || row.tagsConfirmed) continue;
        const track = toTrack(row);
        updated.push(this.update(track, { tags: { ...tags, energy: track.tags.energy ?? tags.energy } }, false));
      }
      return updated;
    });
  }

  delete(id: string) {
    this.db.transaction(() => {
      const track = this.get(id);
      this.db.delete(audioTracks).where(eq(audioTracks.id, id)).run();
      if (track.source === "file") rmSync(join(this.dir, track.id), { force: true });
    });
  }

  links(campaignId: string): AudioLink[] {
    return this.db.select().from(audioLinks).where(eq(audioLinks.campaignId, campaignId)).all() as AudioLink[];
  }

  link(input: Omit<AudioLink, "id">): AudioLink {
    this.get(input.trackId);
    const { campaignId, trackId, documentId } = input;
    return this.db.transaction(() => {
      this.db.delete(audioLinks).where(and(
        eq(audioLinks.campaignId, campaignId), eq(audioLinks.trackId, trackId),
        documentId ? eq(audioLinks.documentId, documentId) : isNull(audioLinks.documentId),
      )).run();
      const link = { ...input, id: randomUUID() };
      this.db.insert(audioLinks).values(link).run();
      return link;
    });
  }

  unlink(campaignId: string, id: string) {
    const { changes } = this.db.delete(audioLinks).where(and(eq(audioLinks.campaignId, campaignId), eq(audioLinks.id, id))).run();
    if (!changes) throw new AudioError(404, "Связь уже снята. Обновите список.");
  }
}
