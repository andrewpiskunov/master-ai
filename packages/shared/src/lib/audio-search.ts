import {
  AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES, type AudioGenre, type AudioMood, type AudioScene, type AudioTrack,
} from "../schemas/audio.js";

const scenes: Record<AudioScene, string> = {
  combat: "бой боя бою бое боев драк дерут подрал битв схват сраж атак драчу побоищ",
  chase: "погон преслед убега бегств скачк",
  travel: "дорог путь пути странств путешеств поход лес морск корабл",
  tavern: "таверн трактир кабак кабач харчевн постоял пируш",
  city: "город улиц рын базар порт площад",
  exploration: "исслед изуч развед открыт поис экспед",
  dungeon: "подзем пещер катакомб склеп шахт руин",
  stealth: "скрыт крадет краст прокрас тайком засад шпион",
  ritual: "ритуал обряд заклин жертвопринош",
  dialogue: "разговор бесед диалог переговор допрос",
  rest: "отдых привал ночлег сон костер лагер",
  finale: "финал концов развязк кульминац побед прощан",
};
const moods: Record<AudioMood, string> = {
  calm: "спокой мирн уют тих нежн расслаб", tense: "напряж тревож опасн погон угроз",
  dark: "мрак мрач темн зловещ", sad: "печаль груст скорб траур тоск",
  heroic: "геро подвиг храбр побед", mysterious: "загад таин мистик тайн волшеб",
  joyful: "радост весел пьян праздн танц гулян хмель", scary: "страх страш жут ужас пуга",
  epic: "эпич велич грандиоз",
};
const genres: Record<AudioGenre, string> = {
  fantasy: "фэнтез фентез магич эльф гном дракон", dark_fantasy: "проклят демон некромант",
  horror: "хоррор ужас кошмар", modern: "соврем неон мегаполис",
  scifi: "фантаст космо звезд кибер робот", historical: "истор средневек рыцар антич",
  postapoc: "постапок апокал пустош",
};
const energies = ["тих сон едва", "спокой медлен мягк", "умерен средн", "бодр быстр энергич бурн", "мощн ярост бешен стремител"];

function normalize(text: string) {
  return text.toLowerCase().replace(/ё/g, "е").trim();
}

export function audioKeywords(text: string) {
  const words = normalize(text).match(/[а-яa-z0-9]+/g) ?? [];
  const matches = (roots: string) => roots.split(" ").some((root) => words.some((word) => word.startsWith(root)));
  const find = <T extends string>(dict: Record<T, string>) => (Object.keys(dict) as T[]).filter((key) => matches(dict[key]));
  const scene = find(scenes);
  const mood = find(moods);
  const genre = find(genres);
  if (genre.includes("fantasy") && mood.includes("dark") && !genre.includes("dark_fantasy")) genre.push("dark_fantasy");
  const explicit = Number(text.match(/энерги[а-я]*\s*[:=]?\s*([1-5])\b/i)?.[1]) || energies.findIndex(matches) + 1;
  const energy = explicit || (scene.includes("combat") || scene.includes("chase") ? 4 : scene.includes("rest") ? 2 : 0);
  return { scene, mood, genre, energy, understood: !!(scene.length || mood.length || genre.length || energy) };
}

export type AudioSearchHit = { id: string; reason: string };
export type RankedTrack = { track: AudioTrack; exact: boolean; score: number; reason: string };

// Сначала совпадения в метаданных. Одна дополнительная сцена весит больше всех остальных бонусов.
export function searchAudio(tracks: AudioTrack[], text: string, aliases?: Map<string, string>) {
  const query = normalize(text);
  const wanted = audioKeywords(query);
  const rows: RankedTrack[] = tracks.map((track) => {
    const exact = !!query && [track.title, track.artist, track.album, aliases?.get(track.id)]
      .some((value) => value && normalize(value).includes(query));
    const { scenes, moods, genres, energy } = track.tags;
    const s = wanted.scene.filter((v) => scenes.includes(v));
    const m = wanted.mood.filter((v) => moods.includes(v));
    const g = wanted.genre.filter((v) => genres.includes(v));
    const proximity = energy && wanted.energy ? Math.max(0, 3 - Math.abs(energy - wanted.energy)) : 0;
    const score = 32 * s.length + 3 * m.length + 2 * g.length + proximity;
    const labels = [
      ...s.map((v) => AUDIO_SCENES[v]), ...m.map((v) => AUDIO_MOODS[v]), ...g.map((v) => AUDIO_GENRES[v]),
    ];
    if (!labels.length) {
      if (scenes.length) labels.push(AUDIO_SCENES[scenes[0]]);
      if (moods.length) labels.push(AUDIO_MOODS[moods[0]]);
      if (!labels.length && genres.length) labels.push(AUDIO_GENRES[genres[0]]);
    }
    const reason = [...labels, energy && "энергия " + energy].filter(Boolean).join(", ").toLowerCase() || "Без меток";
    return { track, exact, score, reason };
  });
  rows.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
  const exactCount = rows.filter((r) => r.exact).length;
  return { rows, exactCount, understood: wanted.understood };
}
