import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rename, rm, statfs } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { SpeechError } from "./speech.js";
import { checksum, download, partialSize } from "./local-speech-download.js";
import { choiceSchema, type Choice, type Manifest } from "./local-speech-manifest.js";

export const installedSchema = choiceSchema.extend({
  folder: z.string().regex(/^server-[a-zA-Z0-9]{6}$/),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Installed = z.infer<typeof installedSchema>;
export type Progress = Choice & { phase: "download" | "check" | "unpack"; bytes: number; total: number };

export async function freeBytes(dir: string) {
  const stat = await statfs(dir);
  return stat.bavail * stat.bsize;
}

export async function extract(archive: string, dir: string, signal: AbortSignal) {
  const tar = join(process.env.SystemRoot!, "System32", "tar.exe");
  // Системный tar.exe заменяет кириллицу в аргументах на «?». Windows передаёт cwd без потерь.
  await promisify(execFile)(tar, ["-xf", relative(dir, archive)], { cwd: dir, windowsHide: true, signal, timeout: 180_000 })
    .catch(() => { throw new SpeechError("Не удалось распаковать сервер. Проверьте свободное место и наличие tar.exe в Windows."); });
}

export const reinstall = () => new SpeechError("Файлы распознавания повреждены или отсутствуют. Переустановите распознавание.");

async function inspect(dir: string, signal: AbortSignal) {
  if (!(await lstat(dir)).isDirectory()) throw reinstall();
  const hash = createHash("sha256");
  let exe: string | undefined;
  async function visit(path: string) {
    const entries = await readdir(join(dir, path), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
      const name = join(path, entry.name);
      if (entry.isDirectory()) await visit(name);
      else {
        if (!entry.isFile()) throw reinstall();
        if (entry.name.toLowerCase() === "whisper-server.exe") exe = join(dir, name);
        hash.update(name).update("\0").update(await checksum(join(dir, name), signal));
      }
    }
  }
  await visit("");
  if (!exe) throw new SpeechError("Не найден whisper-server.exe. Повторите установку.");
  return { exe, digest: hash.digest("hex") };
}

async function checkModel(model: string, expected: string, signal: AbortSignal) {
  if (!(await partialSize(model))) throw reinstall();
  if (await checksum(model, signal) !== expected) {
    await rm(model);
    throw reinstall();
  }
}

export async function checkFiles(dir: string, installed: Installed, files: Manifest, signal: AbortSignal) {
  const model = join(dir, installed.model + ".bin");
  const server = await inspect(join(dir, installed.folder), signal);
  if (server.digest !== installed.digest) throw reinstall();
  await checkModel(model, files[installed.model].sha256, signal);
  return { exe: server.exe, model };
}

export type Installer = {
  files: Manifest;
  fetchFile: typeof fetch;
  space: typeof freeBytes;
  unpack: typeof extract;
};

export const hasModel = (dir: string, model: Choice["model"]) => existsSync(join(dir, model + ".bin"));

export function downloadSizes(dir: string, files: Manifest, previous: Installed | null, { server, model }: Choice) {
  // Скачанное раньше не загружаем снова, только сверяем. При переустановке заменяем сервер и модель.
  const same = previous?.server === server && previous.model === model;
  return {
    zipSize: previous?.server === server && !same ? 0 : files[server].size,
    modelSize: hasModel(dir, model) && !same ? 0 : files[model].size,
  };
}

export async function installFiles(
  dir: string, options: Installer, previous: Installed | null, progress: Progress, signal: AbortSignal,
  commit: (installed: Installed) => void, stopServer: () => Promise<void>,
) {
  await mkdir(dir, { recursive: true });
  const { files, fetchFile, space, unpack } = options;
  const { server, model } = progress;
  const { zipSize, modelSize } = downloadSizes(dir, files, previous, progress);
  const archive = join(dir, server + ".zip.part");
  const temp = join(dir, model + ".bin.part");
  const target = join(dir, model + ".bin");
  // Оставляем запас под распакованные библиотеки, пока старая установка ещё на месте.
  const remaining = (zipSize ? Math.max(0, zipSize - await partialSize(archive)) : 0)
    + (modelSize ? Math.max(0, modelSize - await partialSize(temp)) : 0) + zipSize * 3;
  if (await space(dir) < remaining) {
    throw new SpeechError("Не хватает места для загрузки и распаковки. Освободите на диске не менее "
      + Math.ceil(remaining / 1e6) + " МБ и повторите.");
  }
  if (!modelSize) {
    progress.phase = "check";
    await checkModel(target, files[model].sha256, signal);
  } else {
    await download(temp, files[model], fetchFile, signal, (bytes, total, checking) => {
      Object.assign(progress, { bytes, total: total + zipSize, phase: checking ? "check" : "download" });
    });
  }
  if (zipSize) {
    const done = progress.bytes;
    await download(archive, files[server], fetchFile, signal, (bytes, total, checking) => {
      Object.assign(progress, { bytes: done + bytes, total: done + total, phase: checking ? "check" : "download" });
    });
  }
  signal.throwIfAborted();
  const reuse = !zipSize && previous;
  const folder = reuse ? join(dir, reuse.folder) : await mkdtemp(join(dir, "server-"));
  let committed = false;
  try {
    if (!reuse) {
      progress.phase = "unpack";
      await unpack(archive, folder, signal);
      await rm(archive);
    }
    progress.phase = "check";
    const { digest } = await inspect(folder, signal);
    if (reuse && digest !== reuse.digest) throw reinstall();
    signal.throwIfAborted();
    await stopServer();
    if (modelSize) await rename(temp, target);
    signal.throwIfAborted();
    commit({ server, model, folder: basename(folder), digest });
    committed = true;
    // Прежняя модель остаётся на диске, чтобы к ней можно было вернуться без загрузки.
    if (previous && !reuse) await rm(join(dir, previous.folder), { recursive: true, force: true });
  } finally {
    if (!committed && !reuse) await rm(folder, { recursive: true, force: true });
  }
}
