// Среднеквадратичная громкость в дБ относительно полной шкалы.
export function averageLoudness(channels: Float32Array[]): number | null {
  let sum = 0;
  let count = 0;
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    count += data.length;
  }
  if (!count || !Number.isFinite(sum)) return null;
  return Math.max(-100, Math.min(0, 10 * Math.log10(sum / count)));
}

export function estimateEnergy(loudness: number) {
  return 1 + [-36, -26, -18, -12].filter((threshold) => loudness >= threshold).length;
}

export async function measureLoudness(file: Pick<File, "size" | "arrayBuffer">) {
  if (file.size > 60 * 1024 * 1024) return null;
  try {
    // Для грубой оценки достаточно пониженной частоты, чтобы экономить память при декодировании.
    const context = new OfflineAudioContext(1, 1, 11025);
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    return averageLoudness(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)));
  } catch {
    return null;
  }
}

// Записи отличаются по громкости на 30 дБ. Множитель приводит их к одному уровню, чтобы при смене
// трека не тянуться к ползунку. Без замера (YouTube, большие файлы) считаем запись громкой, как изданную музыку.
export function trackGain({ loudness }: { loudness?: number | null }) {
  return 10 ** ((-24 - (loudness ?? -14)) / 20);
}
