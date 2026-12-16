export function estimateEnergy(channels: Float32Array[]): number | null {
  let sum = 0;
  let count = 0;
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    count += data.length;
  }
  if (!count || !Number.isFinite(sum)) return null;
  // Среднеквадратичная громкость в дБ относительно полной шкалы.
  const db = 10 * Math.log10(sum / count);
  return 1 + [-36, -26, -18, -12].filter((threshold) => db >= threshold).length;
}

export async function measureEnergy(file: Pick<File, "size" | "arrayBuffer">) {
  if (file.size > 60 * 1024 * 1024) return null;
  try {
    // Для грубой оценки достаточно пониженной частоты, чтобы экономить память при декодировании.
    const context = new OfflineAudioContext(1, 1, 11025);
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    return estimateEnergy(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)));
  } catch {
    return null;
  }
}
