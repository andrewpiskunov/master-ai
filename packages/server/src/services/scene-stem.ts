import { stemRussian } from "@master-ai/shared";

// Двух букв недостаточно для различения, например, «бой» и «боюсь».
export function sceneStem(word: string) {
  const stem = stemRussian(word);
  return stem.length < 3 ? word.toLowerCase().replaceAll("ё", "е") : stem;
}
