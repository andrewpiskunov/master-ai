import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { sceneStem } from "../packages/server/src/services/scene-stem.js";

// Воспроизводимая подготовка данных, запускается только при обновлении словаря.
// Можно передать путь к уже скачанному архиву Navec первым аргументом.
const url = "https://storage.yandexcloud.net/natasha-navec/packs/navec_hudlit_v1_12B_500K_300d_100q.tar";
const archive = process.argv[2] ? await readFile(process.argv[2]) : Buffer.from(await (await fetch(url)).arrayBuffer());
if (createHash("sha256").update(archive).digest("hex") !== "0a89ec8198d0ae9ee3bbb31bbf2c0115bf033e56a337b74d6ca1fe5623165446") {
  throw Error("Проверьте версию и целостность архива Navec");
}

// Читаем только две известные секции доверенного tar без распаковки на диск.
function entry(name: string) {
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    const size = parseInt(header.toString("ascii", 124, 136), 8);
    if (header.toString("ascii", 0, 100).split("\0")[0] === name) {
      return archive.subarray(offset + 512, offset + 512 + size);
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw Error(name);
}
const vocab = gunzipSync(entry("vocab.bin"));
const pq = entry("pq.bin");
const size = vocab.readUInt32LE(0);
const names = vocab.toString("utf8", 4 + 4 * size).split("\n");
const count = (index: number) => vocab.readUInt32LE(4 + index * 4);
const codes = pq.subarray(16 + size * 100);
if (pq.readUInt32LE(0) !== size || names.length !== size || codes.length !== 100 * 256 * 3 * 4) {
  throw Error("Неверный размер словаря");
}

// Одно представление на основу слова. Оставляем вектор наиболее частой
// словоформы. Близость между словами вычисляется по всем 300 координатам.
const stems = new Map<string, number>();
for (let i = 0; i < size; i++) {
  if (!/^[а-яё]{3,}$/u.test(names[i])) continue;
  const stem = sceneStem(names[i]);
  const previous = stems.get(stem);
  if (previous === undefined || count(previous) < count(i)) stems.set(stem, i);
}
const rows = [...stems].sort((a, b) => count(b[1]) - count(a[1])).slice(0, 80_000);
const keys = Buffer.from(rows.map(([stem]) => stem).join("\n"));
const sizes = Buffer.alloc(8);
sizes.writeUInt32LE(keys.length);
sizes.writeUInt32LE(rows.length, 4);
const data = Buffer.concat([sizes, codes, ...rows.map(([, i]) => pq.subarray(16 + i * 100, 16 + (i + 1) * 100)), keys]);
const folder = new URL("../packages/server/scene-vectors/", import.meta.url);
await mkdir(folder, { recursive: true });
await writeFile(new URL("ru.bin", folder), data);
console.log(rows.length, "основ из", stems.size, "·", data.length, "байт · SHA256", createHash("sha256").update(data).digest("hex"));
