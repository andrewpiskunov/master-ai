import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, rm } from "node:fs/promises";
import { SpeechError } from "./speech.js";
import type { Artifact } from "./local-speech-manifest.js";

export async function checksum(file: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

export async function partialSize(file: string) {
  const stat = await lstat(file).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (stat && !stat.isFile()) throw new SpeechError("Проверьте содержимое папки речевых моделей.");
  return stat?.size ?? 0;
}

const interrupted = () => new SpeechError("Загрузка прервалась. Проверьте интернет и повторите загрузку, чтобы продолжить.");
const incorrect = () => new SpeechError("Контрольная сумма SHA-256 не совпала. Файл удалён. Повторите загрузку.");

async function request(fetchFile: typeof fetch, url: string, offset: number, signal: AbortSignal) {
  for (let i = 0; i < 8; i++) {
    if (new URL(url).protocol !== "https:") throw new SpeechError("Небезопасное перенаправление. Нужен HTTPS. Повторите позже.");
    const response = await fetchFile(url, {
      signal, redirect: "manual",
      headers: { "Accept-Encoding": "identity", ...(offset ? { Range: "bytes=" + offset + "-" } : {}) },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) break;
    url = new URL(location, url).href;
  }
  throw interrupted();
}

export async function download(
  file: string, artifact: Artifact, fetchFile: typeof fetch, signal: AbortSignal,
  report: (bytes: number, total: number, checking: boolean) => void,
) {
  let offset = await partialSize(file);
  // При отмене мог остаться целый файл, в том числе если второй файл не загрузился.
  if (offset >= artifact.size) {
    if (offset > artifact.size || await checksum(file, signal) !== artifact.sha256) {
      await rm(file);
      throw incorrect();
    }
    report(offset, offset, true);
    return;
  }
  const timeout = new AbortController();
  const combined = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), 60_000);
  let response: Response | undefined;
  try {
    response = await request(fetchFile, artifact.url, offset, combined);
    if (response.status === 416 && offset) {
      await response.body?.cancel();
      await rm(file);
      offset = 0;
      response = await request(fetchFile, artifact.url, 0, combined);
    }
    const length = Number(response.headers.get("content-length"));
    let total = length;
    if (response.status === 206) {
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
      if (!match || Number(match[1]) !== offset || Number(match[2]) + 1 !== Number(match[3])
        || (length && offset + length !== Number(match[3]))) throw interrupted();
      total = Number(match[3]);
    } else if (response.status === 200) {
      // Сервер вправе проигнорировать Range. В этом случае старый префикс надо заменить.
      offset = 0;
    } else {
      throw new SpeechError("Сайт загрузки ответил HTTP " + response.status + ". Повторите загрузку позже.");
    }
    if (!response.body) throw interrupted();
    const limit = artifact.size;
    if (total > limit) throw interrupted();
    report(offset, total || artifact.size, false);
    const handle = await open(file, offset ? "a" : "w");
    try {
      const reader = response.body.getReader();
      const abort = () => { void reader.cancel().catch(() => {}); };
      combined.addEventListener("abort", abort, { once: true });
      try {
        for (;;) {
          combined.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          timer.refresh();
          if (offset + value.length > limit) throw interrupted();
          await handle.writeFile(value);
          offset += value.length;
          report(offset, total || artifact.size, false);
        }
      } finally {
        combined.removeEventListener("abort", abort);
        reader.releaseLock();
      }
    } finally {
      await handle.close();
    }
    combined.throwIfAborted();
    if (offset !== artifact.size || (total && offset !== total)) throw interrupted();
  } catch (error) {
    await response?.body?.cancel().catch(() => {});
    if (error instanceof SpeechError || (error as NodeJS.ErrnoException).code === "ENOSPC") throw error;
    throw interrupted();
  } finally {
    clearTimeout(timer);
  }
  report(offset, offset, true);
  if (await checksum(file, signal) !== artifact.sha256) {
    await rm(file, { force: true });
    throw incorrect();
  }
}
