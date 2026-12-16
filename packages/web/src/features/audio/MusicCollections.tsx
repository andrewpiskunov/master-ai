import { useCallback, useState } from "react";
import { ExternalLink, Play, Square } from "lucide-react";
import { collectedVideos, musicCollections, stemRussian, tableCue, type AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { Button, ErrorMessage, IconButton } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import { audioError, tagsText } from "./track-info.js";
import { YouTubePreview } from "./YouTubePreview.js";

// Сценарий ссылается на те же записи. У каждой остаётся исходный альбом
// и один флажок во всех местах, где она встречается.
function story(title: string, about: string, videos: string[]) {
  return { title, about, tracks: videos.map((id) => collectedVideos.get(id)!) };
}
const stories = [
  story("D&D · Дворцовая интрига", "Аудиенция, обвинение, стража, схватка, главный противник и прощание.",
    ["ulplqXTp4R0", "RPkHu8M_U4c", "EApZmmYg_oQ", "9Zwn8BiDGbA", "mBDoI1Oci20", "ofRMvTxQCHI"]),
  story("D&D · Охота на чудовищ", "От заказа в трактире через лес и логово к бою и победе.",
    ["hd0K0sqkyeo", "ZarbRbkV4ak", "4Y6n-1XQSfE", "ZIz_lhGkmDE", "KZNoPUbaVnk", "jRG0gyVFP60", "xhxP_WNjnCk"]),
  story("Ктулху · Тайна архива", "Ночное расследование, поиски в библиотеке, улика, допрос и встреча с необъяснимым.",
    ["95UUk5iyNwY", "2m5QCnQV70k", "AKjxL_aMf1Q", "RPkHu8M_U4c", "H14z_OGKPwM", "5Y7oXb_Vmsc", "izLY7u-Q5yA"]),
];
const packs = [musicCollections[0], ...stories, ...musicCollections.slice(1)];
const choices = packs.map(({ title }) => ({ label: title, value: title }));
const aliases: Record<string, string> = {
  "The Witcher 3": "Ведьмак Дикая охота", "Skyrim": "Скайрим Древние свитки",
  "Baldur’s Gate 3": "Врата Балдура Балдурс Гейт BG3", "Divinity · Original Sin 2": "Дивинити Первородный грех",
  "Зов Ктулху · нуар и ужас": "Лавкрафт Call of Cthulhu", "Киберпанк · Найт-Сити": "Cyberpunk",
  "Космос · Mass Effect": "Масс Эффект", "Пустошь · Fallout": "Фоллаут", "Дикий Запад": "Вестерн Western",
};
// Эти плейлисты открываются во внешней вкладке. Их состав может меняться
// и не влияет на набор проверенных записей для импорта.
const playlists: Record<string, [string, string][]> = {
  "The Witcher 3": [["Таверны и гвинт", "PL0VsYCSrVyE0GNUaW1eU4Ax8KuNdRtipX"], ["Бои", "PLf0refi98PDxfuGbHm1uAjWvJtOtNaCmE"]],
  "Skyrim": [["Саундтрек Skyrim", "PL8CB7943AB56938F8"]],
  "Baldur’s Gate 3": [["Саундтрек", "PLi1CK-rsvz1Nfz83RMBp_9YaIgBWd0l9x"], ["Город и таверны", "PLi1CK-rsvz1NbOEOasR2AHGZjNeg2x_iF"], ["Бои", "PLi1CK-rsvz1N53YWWmL0oTU1PPgWwYmZA"]],
  "Divinity · Original Sin 2": [["Саундтрек Divinity", "PLi1CK-rsvz1MmoDPngQMqoBJwZfr7YvBE"]],
  "Bardify · город и тайны": [["События", "PLPkQh2SAuabGmKCuoEptEq_sUSJsX47LT"], ["Города и деревни", "PLPkQh2SAuabE1-0NnCEwoQVnk_B-Cs5C6"]],
  "Bardify · приключение": [["Сражения", "PLPkQh2SAuabExfT0ufQXMtSIIAFvRM5vH"], ["Подземелья", "PLPkQh2SAuabEhQhgoDdOfimLSsud2Dz2L"]],
  "Зов Ктулху · нуар и ужас": [["Расследование", "PLrN-4wY86tCmZG0VSPTWY9MEKJCEysTE1"], ["Тревога", "PLrN-4wY86tCnIJ3FoVgqUWIll47ZVzD_E"]],
  "Киберпанк · Найт-Сити": [["Phantom Liberty", "PLRW80bBvVD3XVf8pAEQlTPBxUhtZmJunr"]],
  "Космос · Mass Effect": [["Звуки космоса", "PLYFEK0EdxB0ompKaciCTQ8vPv9hrKHpNZ"]],
  "Пустошь · Fallout": [["Саундтрек Fallout 4", "PLcDwtIU91kNGqODJUD5ygHFc8ROOh8FkW"]],
  "Дикий Запад": [["Вестерны", "PLvhes61dykpK3zNArsu8GQenLDmLIMfDw"], ["Природа в RDR 2", "PLQMPh_k4bAcwjmklho4VQlbDWDOLhcdXJ"]],
};
const sceneWords: Record<string, string> = {
  combat: "битва схватка сражение боевая битвы battle combat fight", tavern: "трактир кабак таверна tavern",
  city: "улицы городской town city", travel: "путь дорога путешествие travel", rest: "привал отдых лагерь",
  chase: "преследование погоня chase", stealth: "скрытность крадёмся stealth", dungeon: "пещера dungeon",
};
const situationWords: Record<string, string> = {
  boss: "босс boss", loss: "смерть героя поражение гибель отряда траур", victory: "победа триумф victory",
  investigation: "детектив загадка", funeral: "траур смерть героя", surround: "окружение", campfire: "костёр",
};
const words = (s: string) => (s.toLowerCase().replace(/d\s*&\s*d|днд/g, "dnd").match(/[\p{L}\d]+/gu) ?? [])
  .filter((term) => !/^(?:в|на|для|с|у|из|и|к|под|за|о)$/.test(term)).map(stemRussian);
const search = [...collectedVideos.values()].map((entry) => ({
  entry, terms: words([entry.album, aliases[entry.album], entry.use, entry.artist, entry.title, tagsText(entry),
    entry.tags.genres.includes("fantasy") ? "dnd" : "", ...entry.tags.scenes.map((scene) => sceneWords[scene]),
    ...stories.filter((item) => item.tracks.includes(entry)).map((item) => item.title),
    ...entry.situations.flatMap((key) => [key === "end" ? "завершение" : tableCue(key)?.title, situationWords[key]])].join(" ")),
}));

export function MusicCollections({ tracks, onAdd }: { tracks: AudioTrack[]; onAdd: (track: AudioTrack) => void }) {
  const [name, setName] = useState(choices[0].value);
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const existing = new Set(tracks.map((t) => t.externalId));
  const pack = packs.find((entry) => entry.title === name)!;
  const terms = words(query);
  // Короткие основы проверяем целиком. Иначе «бой» после стемминга
  // совпадёт с «болотом» или «божественным явлением».
  const items = terms.length ? search.filter((row) =>
    terms.every((part) => row.terms.some((term) => part.length < 3 ? term === part : term.startsWith(part))))
    .map((row) => row.entry) : pack.tracks;
  const options = items.map((row) => row.video).filter((id) => !existing.has(id));
  const selected = checked.filter((id) => !existing.has(id));
  const all = !!options.length && options.every((id) => selected.includes(id));
  const listening = items.find((item) => item.video === preview);
  const reset = useCallback(() => {
    setPreview("");
    setError("");
    setStatus("");
  }, []);
  const failed = useCallback((message: string) => {
    setPreview("");
    setError(message);
  }, []);

  async function add() {
    if (!selected.length || busy) return;
    reset();
    setBusy(true);
    try {
      const result = await audioApi.collection(selected);
      result.tracks.forEach(onAdd);
      setStatus("Добавлено — " + result.added + ". Уже в фонотеке — " + (result.tracks.length - result.added) + ".");
      setChecked([]);
    } catch (e) { setError(audioError(e)); }
    finally { setBusy(false); }
  }

  return <section className="collection-body" aria-label="Подборки YouTube">
    <div className="collection-tools">
      <Select ariaLabel="Подборка YouTube" options={choices} value={name} onChange={(title) => {
        reset(); setName(title); setQuery("");
      }} />
      <input type="search" aria-label="Поиск по подборкам" value={query} placeholder="По всем подборкам, например «погоня»"
        onChange={(event) => { reset(); setQuery(event.target.value); }} />
    </div>
    <small>{terms.length ? "По всем подборкам · " + items.length : pack.about}</small>
    {!terms.length && playlists[name] && <small className="collection-playlists">
      Ещё на YouTube
      {playlists[name].map(([label, id]) => <a key={id} href={"https://www.youtube.com/playlist?list=" + id}
        target="_blank" rel="noopener noreferrer">{label}<ExternalLink size={12} aria-hidden /></a>)}
    </small>}
    {listening && <div className="collection-preview">
      <YouTubePreview id={listening.video} onError={failed} onEnded={reset} />
      <div className="ui-col"><strong>{listening.title}</strong><small>{listening.artist}</small>
        <Button variant="link" onClick={reset}>Закрыть прослушивание</Button>
      </div>
    </div>}
    {error && <ErrorMessage>{error}</ErrorMessage>}
    {status && <span role="status">{status}</span>}
    <div className="ui-between">
      <Button variant="link" disabled={!options.length || busy} onClick={() => setChecked(
        all ? selected.filter((id) => !options.includes(id)) : [...new Set([...selected, ...options])])}>
        {all ? "Снять выбор в списке" : "Выбрать все (" + options.length + ")"}
      </Button>
      {!!selected.length && <Button variant="link" disabled={busy} onClick={() => setChecked([])}>Сбросить выбор</Button>}
    </div>
    <div className="collection-results" key={name + query}>
      {!items.length && <small>Попробуйте другое название, настроение или сцену.</small>}
      {items.map((item) => {
        const { video, title, artist, use, album } = item;
        const saved = existing.has(video);
        return <div key={video} className="collection-row">
          <label>
            <input type="checkbox" aria-label={"Выбрать " + title} checked={saved || selected.includes(video)}
              disabled={saved || busy} onChange={(e) => setChecked(e.target.checked ? [...selected, video] : selected.filter((id) => id !== video))} />
            <span className="ui-col">
              <strong>{title}</strong>
              <small>{!terms.length && name === album ? artist : album.startsWith(artist + " · ") ? album : artist + " · " + album}</small>
              <span>{use}{saved && " · Уже в фонотеке"}</span>
            </span>
          </label>
          <IconButton label={(video === preview ? "Остановить " : "Послушать ") + title}
            onClick={() => { reset(); if (video !== preview) setPreview(video); }}>
            {video === preview ? <Square size={15} /> : <Play size={16} />}
          </IconButton>
          <a target="_blank" rel="noopener noreferrer" aria-label={"Открыть " + title + " на YouTube"}
            title="Открыть на YouTube" href={"https://www.youtube.com/watch?v=" + video}><ExternalLink size={15} /></a>
        </div>;
      })}
    </div>
    <small>Ссылки с метками добавятся в общую фонотеку. Для прослушивания нужен интернет. Возможна реклама.</small>
    <Button variant="primary" disabled={!selected.length || busy} onClick={() => void add()}>
      {busy ? "Добавляем…" : "Добавить выбранные (" + selected.length + ")"}
    </Button>
  </section>;
}
