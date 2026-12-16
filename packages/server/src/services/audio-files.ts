import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join, parse } from "node:path";
import type { Readable } from "node:stream";
import { parseFile, type IFormat } from "music-metadata";

export const MAX_AUDIO_BYTES = 300 * 1024 * 1024;

export class AudioError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function prepareAudioDir(dir: string) {
  await mkdir(dir, { recursive: true });
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && /^[\da-f-]{36}\.tmp$/i.test(entry.name)) await rm(join(dir, entry.name), { force: true });
  }
}

function audioMime({ container, codec, sampleRate, hasVideo }: IFormat) {
  if (!sampleRate || !codec || hasVideo) return;
  if (container === "WAVE") return "audio/wav";
  if (container === "FLAC") return "audio/flac";
  if (container === "MPEG" && codec.endsWith("Layer 3")) return "audio/mpeg";
  if (container?.startsWith("ADTS/") && codec === "AAC") return "audio/aac";
  if (container === "Ogg" && /^(Opus|Vorbis)/.test(codec)) return "audio/ogg";
  if (/^(MPEG-4\/AAC|ALAC)$/.test(codec)) return "audio/mp4";
}

export async function saveAudio<T>(
  dir: string, name: string, stream: Readable, signal: AbortSignal,
  insert: (file: { id: string; size: number; mimeType: string; durationMs: number | null;
    title: string; artist: string | null; album: string | null }) => T,
): Promise<T> {
  const id = randomUUID();
  const target = join(dir, id);
  const temp = target + ".tmp";
  const file = await open(temp, "wx");
  let size = 0;
  let moved = false;
  try {
    try {
      // При превышении лимита сокет ещё нужен для ответа 413.
      for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
        signal.throwIfAborted();
        size += chunk.length;
        if (size > MAX_AUDIO_BYTES) throw new AudioError(413, "Выберите файл до 300 МБ.");
        await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
    const meta = await parseFile(temp, { skipCovers: true, duration: true, signal }).catch(() => null);
    const mimeType = meta && audioMime(meta.format);
    if (!meta || !mimeType) throw new AudioError(415, "Не удалось прочитать звук. Выберите MP3, M4A, AAC, OGG, Opus, FLAC или WAV.");
    const { common, format } = meta;
    const duration = format.duration;
    const title = common.title?.trim() || parse(name.replaceAll("\\", "/")).name.trim() || "Без названия";
    await rename(temp, target);
    moved = true;
    signal.throwIfAborted();
    return insert({
      id, size, mimeType, title: title.slice(0, 300),
      artist: common.artist?.trim().slice(0, 300) || null,
      album: common.album?.trim().slice(0, 300) || null,
      durationMs: duration && Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : null,
    });
  } catch (error) {
    await rm(moved ? target : temp, { force: true });
    throw error;
  }
}
