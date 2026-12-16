import { sampleRate } from "./segmenter.js";

export function wav(samples: Float32Array): ArrayBuffer {
  const size = samples.length * 2;
  const buffer = new ArrayBuffer(44 + size);
  const data = new DataView(buffer);
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) data.setUint8(offset + i, value.charCodeAt(i));
  };
  tag(0, "RIFF");
  data.setUint32(4, 36 + size, true);
  tag(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  tag(36, "data");
  data.setUint32(40, size, true);
  samples.forEach((sample, i) => {
    const value = Math.max(-1, Math.min(1, sample));
    data.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  });
  return buffer;
}
