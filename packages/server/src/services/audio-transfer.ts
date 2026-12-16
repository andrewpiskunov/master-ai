import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";
import { AudioIdSchema, AudioLinkSchema, AudioTrackSchema } from "@master-ai/shared";
import { audioLinks, audioTracks } from "../db/schema.js";
import type { AudioService } from "./audio.js";
import { youtubeId } from "./audio-youtube.js";

const description = AudioTrackSchema.pick({ title: true, artist: true, album: true, kind: true }).extend({ id: AudioIdSchema });
const track = z.discriminatedUnion("source", [
  description.extend({
    source: z.literal("file"), size: z.number().int().positive().safe().nullable(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  }).strict(),
  description.extend({ source: z.literal("youtube"), url: z.string().max(4096).refine((url) => !!youtubeId(url)) }).strict(),
  description.extend({ source: z.literal("bundle") }).strict(),
]);
type Track = z.infer<typeof track>;

const link = AudioLinkSchema.pick({ documentId: true, relation: true }).extend({ trackId: AudioIdSchema }).strict()
  .refine((l) => l.documentId === null || (l.relation === "pinned" && !!l.documentId));

export const transferAudio = {
  audioTracks: z.array(track).default([]),
  audioLinks: z.array(link).default([]),
};

// Путь строится только по записи местной базы. Если файла уже нет, описание останется в экспорте.
async function fileHash(dir: string, id: string) {
  if (!AudioIdSchema.safeParse(id).success) return null;
  const path = join(dir, id);
  try {
    if (!(await lstat(path)).isFile()) return null;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex");
  } catch {
    return null;
  }
}

export function campaignAudio(db: BetterSQLite3Database, campaignId: string) {
  const links = db.select({
    trackId: audioLinks.trackId, documentId: audioLinks.documentId, relation: audioLinks.relation,
  }).from(audioLinks).where(eq(audioLinks.campaignId, campaignId)).all();
  const used = db.select().from(audioTracks).where(inArray(audioTracks.id,
    db.select({ id: audioLinks.trackId }).from(audioLinks).where(eq(audioLinks.campaignId, campaignId)))).all();
  const tracks = used.map(({ id, title, kind, artist, album, source, size, externalId }) => track.parse({
    id, title, kind, artist, album, source,
    ...(source === "file" && { size, sha256: null }),
    ...(source === "youtube" && { url: "https://www.youtube.com/watch?v=" + externalId }),
  }));
  return { audioTracks: tracks, audioLinks: links.map((l) => link.parse(l)) };
}

export async function addFileHashes(tracks: Track[], dir: string) {
  for (const t of tracks) if (t.source === "file") t.sha256 = await fileHash(dir, t.id);
}

// Размер позволяет не читать всю фонотеку. Имя и UUID файла без совпадения содержимого недостаточны.
export async function localFileHashes(db: BetterSQLite3Database, tracks: Track[], dir: string) {
  const sizes = new Set(tracks.flatMap((t) => t.source === "file" && t.sha256 ? [t.size] : []));
  const hashes = new Map<string, string>();
  if (!sizes.size) return hashes;
  const files = db.select({ id: audioTracks.id, size: audioTracks.size }).from(audioTracks).where(eq(audioTracks.source, "file")).all();
  for (const { id, size } of files) {
    if (!sizes.has(size) && !sizes.has(null)) continue;
    const hash = await fileHash(dir, id);
    if (hash) hashes.set(id, hash);
  }
  return hashes;
}

export function matchTracks(db: BetterSQLite3Database, tracks: Track[], hashes: Map<string, string>, audio?: AudioService) {
  const matched = new Map<string, string>();
  if (!tracks.length) return matched;
  const local = db.select({
    id: audioTracks.id, source: audioTracks.source, externalId: audioTracks.externalId, kind: audioTracks.kind,
  }).from(audioTracks).all();
  const videos = new Map<string, string>();
  const kit = new Set<string>();
  const files = new Map<string, typeof local>();
  for (const row of local) {
    if (row.source === "bundle") kit.add(row.id);
    if (row.source === "youtube" && row.externalId) videos.set(row.externalId, row.id);
    const hash = hashes.get(row.id);
    if (row.source !== "file" || !hash) continue;
    const same = files.get(hash) ?? [];
    same.push(row);
    files.set(hash, same);
  }
  const ids = new Set<string>();
  for (const t of tracks) {
    if (ids.has(t.id)) throw new Error("Повторяется трек в списке кампании");
    ids.add(t.id);
    let id: string | undefined;
    // Удалённые из комплекта записи остаются в БД на случай возврата.
    if (t.source === "bundle" && kit.has(t.id) && (!audio || audio.kitFile(t.id))) id = t.id;
    if (t.source === "youtube") id = videos.get(youtubeId(t.url)!);
    if (t.source === "file" && t.sha256) {
      const same = files.get(t.sha256) ?? [];
      id = (same.find((row) => row.id === t.id) ?? same.find((row) => row.kind === t.kind) ?? same[0])?.id;
    }
    if (id) matched.set(t.id, id);
  }
  return matched;
}
