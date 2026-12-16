import { randomUUID } from "node:crypto";
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  AudioTagsSchema, collectedVideos, type AudioBatch, type AudioLink, type AudioPatch, type AudioTags, type AudioTrack,
} from "@master-ai/shared";
import { audioLinks, audioTracks, documents } from "../db/schema.js";
import { AudioError, saveAudio } from "./audio-files.js";
import { audioKitDir, syncAudioKit } from "./audio-kit.js";
import { youtubeMetadata } from "./audio-youtube.js";

type TrackRow = typeof audioTracks.$inferSelect;

function toTrack({ fileName: _fileName, kitRevision: _revision, hidden: _hidden, ...row }: TrackRow): AudioTrack {
  return { ...row, tags: AudioTagsSchema.parse(JSON.parse(row.tags)), tagsConfirmed: row.tagsConfirmed === 1 } as AudioTrack;
}

function merge<T>(list: T[], add: T[] = [], remove: T[] = []) {
  return [...new Set([...list, ...add])].filter((v) => !remove.includes(v));
}

// Фонотека мастера, общая для всех кампаний. dir — папка со звуковыми файлами.
export class AudioService {
  private kit = new Map<string, string>();

  constructor(private db: BetterSQLite3Database, readonly dir: string) {}

  syncKit(dir = audioKitDir) {
    this.kit = syncAudioKit(this.db, dir);
  }

  private visible(row: TrackRow) {
    return !row.hidden && (row.source !== "bundle" || this.kit.has(row.id));
  }

  list(): AudioTrack[] {
    return this.db.select().from(audioTracks).orderBy(desc(audioTracks.createdAt)).all()
      .filter((row) => this.visible(row)).map(toTrack);
  }

  get(id: string): AudioTrack {
    const row = this.db.select().from(audioTracks).where(eq(audioTracks.id, id)).get();
    if (!row || !this.visible(row)) throw new AudioError(404, "Трек не найден. Обновите список.");
    return toTrack(row);
  }

  filePath(track: AudioTrack) {
    if (track.source === "file") return join(this.dir, track.id);
    const path = this.kitFile(track.id);
    if (path) return path;
    throw new AudioError(404, "Звуковой файл недоступен. Выберите другой трек.");
  }

  kitFile(id: string) {
    const path = this.kit.get(id);
    return path && lstatSync(path, { throwIfNoEntry: false })?.isFile() ? path : undefined;
  }

  hiddenCount() {
    return this.db.select({ id: audioTracks.id }).from(audioTracks).where(eq(audioTracks.hidden, 1))
      .all().filter(({ id }) => this.kit.has(id)).length;
  }

  restoreKit() {
    this.db.update(audioTracks).set({ hidden: 0 }).where(inArray(audioTracks.id, [...this.kit.keys()])).run();
    return this.list();
  }

  // В одной транзакции. Существующие записи, пользовательские метки и связи не меняем.
  addCollection(ids: string[]) {
    const now = new Date().toISOString();
    return this.db.transaction((tx) => {
      let added = 0;
      const tracks = [...new Set(ids)].map((externalId) => {
        const entry = collectedVideos.get(externalId);
        if (!entry) throw new AudioError(400, "Трека нет в подборке. Обновите страницу.");
        const { title, artist, album, tags } = entry;
        const inserted = tx.insert(audioTracks).values({
          id: randomUUID(), externalId, source: "youtube", title, artist, album,
          tags: JSON.stringify(tags), tagsConfirmed: 1, createdAt: now, updatedAt: now,
        }).onConflictDoNothing({ target: audioTracks.externalId }).returning().get();
        if (inserted) added++;
        return toTrack(inserted ?? tx.select().from(audioTracks).where(eq(audioTracks.externalId, externalId)).get()!);
      });
      return { added, tracks };
    });
  }

  async addYouTube(externalId: string) {
    const find = () => this.db.select().from(audioTracks).where(eq(audioTracks.externalId, externalId)).get();
    const existing = find();
    if (existing) return { track: toTrack(existing), created: false };
    const meta = await youtubeMetadata(externalId);
    const now = new Date().toISOString();
    const row = this.db.insert(audioTracks).values({
      id: randomUUID(), externalId, source: "youtube", title: meta?.title ?? `YouTube · ${externalId}`,
      artist: meta?.author_name || null, createdAt: now, updatedAt: now,
    }).onConflictDoNothing({ target: audioTracks.externalId }).returning().get();
    return { track: toTrack(row ?? find()!), created: !!row, needsTitle: !!row && !meta };
  }

  upload(name: string, stream: Readable, signal: AbortSignal,
    { kind = "music", energy, loudness }: { kind?: AudioTrack["kind"]; energy?: number; loudness?: number } = {}) {
    return saveAudio(this.dir, name, stream, signal, (file) => {
      const now = new Date().toISOString();
      return toTrack(this.db.insert(audioTracks).values({
        ...file, source: "file", kind, loudness, fileName: file.id, createdAt: now, updatedAt: now,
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
    if (track.source === "youtube" && patch.kind && patch.kind !== "music") {
      throw new AudioError(400, "Для звуков выберите файл. Ссылка YouTube подходит только для музыки.");
    }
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
        if (!row || !this.visible(row) || row.tagsConfirmed) continue;
        const track = toTrack(row);
        updated.push(this.update(track, { tags: { ...tags, energy: track.tags.energy ?? tags.energy } }, false));
      }
      return updated;
    });
  }

  delete(id: string) {
    this.db.transaction(() => {
      const track = this.get(id);
      if (track.source === "bundle") {
        this.db.update(audioTracks).set({ hidden: 1 }).where(eq(audioTracks.id, id)).run();
        return;
      }
      this.db.delete(audioTracks).where(eq(audioTracks.id, id)).run();
      if (track.source === "file") rmSync(join(this.dir, track.id), { force: true });
    });
  }

  links(campaignId: string): AudioLink[] {
    return this.db.select().from(audioLinks).where(eq(audioLinks.campaignId, campaignId)).all() as AudioLink[];
  }

  trackLinks(trackId: string) {
    this.get(trackId);
    return this.db.select({ link: audioLinks, title: documents.title, type: documents.type })
      .from(audioLinks).leftJoin(documents, eq(audioLinks.documentId, documents.id))
      .where(eq(audioLinks.trackId, trackId)).all()
      .map(({ link, title, type }) => ({ ...link, title, type }));
  }

  themeCards(campaignId: string) {
    const tracks = new Set(this.list().filter((t) => t.kind === "music").map((t) => t.id));
    const links = this.links(campaignId);
    for (const l of links) if (l.relation === "excluded") tracks.delete(l.trackId);
    const ids = links.flatMap((l) => l.documentId && tracks.has(l.trackId) ? [l.documentId] : []);
    if (!ids.length) return [];
    return this.db.select({ id: documents.id, title: documents.title, type: documents.type }).from(documents)
      .where(and(eq(documents.campaignId, campaignId), inArray(documents.id, ids),
        inArray(documents.type, ["pc", "npc", "location", "scene"]))).all();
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
