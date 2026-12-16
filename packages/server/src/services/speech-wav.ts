export const bytesPerSecond = 16_000 * 2;
export const maxSpeechBytes = 60 * bytesPerSecond;
export const wavError = "Нужен WAV с одной дорожкой, PCM 16 бит, 16 кГц.";

// Между fmt и data могут находиться служебные блоки, например LIST у ffmpeg.
export function readPcm(wav: Buffer): Buffer | undefined {
  const name = (pos: number) => wav.toString("latin1", pos, pos + 4);
  if (wav.length < 44 || name(0) !== "RIFF" || name(8) !== "WAVE" || wav.readUInt32LE(4) !== wav.length - 8) return;
  let format = false;
  let pcm: Buffer | undefined;
  for (let pos = 12; pos < wav.length;) {
    if (pos + 8 > wav.length) return;
    const size = wav.readUInt32LE(pos + 4);
    const start = pos + 8;
    const next = start + size + size % 2;
    if (next > wav.length) return;
    if (name(pos) === "fmt ") {
      if (format || size < 16 || wav.readUInt16LE(start) !== 1 || wav.readUInt16LE(start + 2) !== 1 ||
          wav.readUInt32LE(start + 4) !== 16_000 || wav.readUInt32LE(start + 8) !== bytesPerSecond ||
          wav.readUInt16LE(start + 12) !== 2 || wav.readUInt16LE(start + 14) !== 16) return;
      format = true;
    } else if (name(pos) === "data") {
      if (!format || pcm || !size || size % 2) return;
      pcm = wav.subarray(start, next);
    }
    pos = next;
  }
  return pcm;
}

export function makeWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(bytesPerSecond, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
