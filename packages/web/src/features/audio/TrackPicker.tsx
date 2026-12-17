import { useEffect, useMemo, useState } from "react";
import { MicVocal, Play } from "lucide-react";
import {
  AUDIO_SCENES, pickAudio, type AudioLink, type AudioScene, type AudioSuggestion, type AudioTrack, type Document,
} from "@master-ai/shared";
import { changeLink } from "./useAudioLibrary.js";
import { Button, Disclosure, EmptyState, ErrorMessage, SearchField, Segments } from "../../ui/Controls.js";
import { Popover } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { TrackRow } from "../../ui/TrackRow.js";
import { duration, trackArtist, TrackList, usePreview } from "./TrackList.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, tagsText } from "./track-info.js";
import { AudioSearch, useAudioSearch } from "./AudioSearch.js";
import { SceneIcon, sceneNames } from "./scene-look.js";
import { cutGroups, sceneGroups, shortTags, sources, type Source, type TrackGroup } from "./track-groups.js";
import "./TrackPicker.css";

type Tab = "all" | Source | "themes";

export function TrackPicker({ tracks, links, documents, campaignId, history, onPlay, onClose, onListen, suggestion, current, now, playerView }: {
  tracks: AudioTrack[];
  links: AudioLink[];
  documents: (Pick<Document, "id" | "title"> & { type?: string })[];
  playerView: boolean;
  campaignId: string;
  history: string[];
  onPlay: (track: AudioTrack) => void;
  onClose: () => void;
  // На время прослушивания музыка за столом встаёт на паузу.
  onListen?: (active: boolean) => void;
  suggestion?: AudioSuggestion;
  current?: AudioTrack;
  // Что звучит по сцене сейчас. Подходящие треки поднимаем наверх.
  now?: { scene?: AudioScene | null; moods?: AudioTrack["tags"]["moods"]; situation?: string; documents?: string[] };
}) {
  const [text, setText] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const themes = tab === "themes";
  const [scene, setScene] = useState<AudioScene | "">("");
  const [manual, setManual] = useState(!suggestion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(40);
  const preview = usePreview();
  const listening = !!preview.track;
  useEffect(() => {
    if (!listening) return;
    onListen?.(true);
    return () => onListen?.(false);
  }, [listening]);
  const blocked = useMemo(() => new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId)), [links]);
  const cards = useMemo(() => documents.filter((d) => d.type !== "session"), [documents]);
  const titles = useMemo(() => {
    const names = new Map<string, string[]>();
    if (playerView) return names;
    const byId = new Map(cards.map((d) => [d.id, d.title]));
    for (const link of links) {
      const title = link.documentId && byId.get(link.documentId);
      if (title && link.relation === "pinned") names.set(link.trackId, [...(names.get(link.trackId) ?? []), title]);
    }
    return names;
  }, [links, cards, playerView]);
  const ranked = useMemo(() => pickAudio({}, tracks, links, history).map((p) => p.track), [tracks, links, history]);
  const inTab = useMemo(() => tab === "all" || themes ? ranked : ranked.filter((t) => t.source === tab), [ranked, tab, themes]);
  const music = useMemo(() => scene ? inTab.filter((t) => t.tags.scenes.includes(scene)) : inTab, [inTab, scene]);
  const search = useAudioSearch(music, { campaignId, active: manual && !themes && !playerView });
  const searching = manual && !themes && !!search.text.trim();
  const options = useMemo(() => {
    if (!manual && suggestion) return suggestion.tracks.filter((p) => p.track.kind === "music" && !blocked.has(p.track.id));
    if (themes) return ranked.filter((t) => titles.get(t.id)?.some((title) => title.toLowerCase().includes(text.trim().toLowerCase())))
      .map((track) => ({ track, reason: "" }));
    return search.items.map((track) => ({ track, reason: search.reasons.get(track.id) }));
  }, [manual, suggestion, ranked, text, blocked, themes, titles, search.items, search.reasons]);
  const picks = !manual && !playerView && suggestion ? options.length : 0;
  const ordered = options.map(({ track }) => track);
  if (picks) {
    const ids = new Set(ordered.map((track) => track.id));
    ordered.push(...ranked.filter((track) => !ids.has(track.id)));
  }
  const excluded = tracks.filter((t) => t.kind === "music" && blocked.has(t.id));
  const groups = useMemo(() => {
    if (!manual || themes || searching) return;
    if (scene) return [{ key: scene, title: AUDIO_SCENES[scene], scene, tracks: music }];
    const top: TrackGroup[] = [];
    if (now?.scene) {
      const fit = pickAudio({ ...now, scene: now.scene }, inTab, links, history)
        .filter((p) => p.score > 0 && (p.track.tags.scenes.includes(now.scene!) || titles.has(p.track.id))).slice(0, 4);
      if (fit.length) top.push({ key: "now", title: "Подходит сейчас · " + AUDIO_SCENES[now.scene], scene: now.scene, tracks: fit.map((p) => p.track) });
    }
    return sceneGroups(inTab, top);
  }, [manual, themes, searching, scene, music, inTab, now, links, history, titles]);
  const total = groups ? groups.reduce((sum, group) => sum + group.tracks.length, 0) : ordered.length;

  async function toggle(trackId: string, relation: AudioLink["relation"], documentId: string | null = null) {
    setBusy(true);
    setError("");
    try {
      const match = (link: AudioLink) => link.trackId === trackId && link.documentId === documentId;
      const existing = links.find(match);
      await changeLink(campaignId, trackId, relation, documentId, existing);
    } catch (e) {
      setError(audioError(e));
    } finally {
      setBusy(false);
    }
  }


  function row(track: AudioTrack, { index = 0, inScene }: { index?: number; inScene?: AudioScene } = {}) {
    const { id } = track;
    const title = playerView ? `Запись ${index + 1}` : track.title;
    const assigned = links.filter((l) => l.trackId === id && (!l.documentId || cards.some((d) => d.id === l.documentId)));
    const pinned = assigned.some((l) => !l.documentId && l.relation === "pinned");
    const reason = titles.has(id) ? "Тема · " + titles.get(id)?.join(", ") : pinned ? "Закреплён за кампанией" : "";
    const play = () => { preview.close(); onPlay(track); };
    return <TrackRow key={id} title={title} artist={playerView ? null : trackArtist(track) || (tab === "all" ? sources[track.source] : null)}
      duration={playerView || !track.durationMs ? undefined : duration(track)} current={current?.id === id}
      playing={preview.playing === id} stop={track.source === "youtube"}
      onPlay={() => preview.listen(track)} onChoose={play} chooseTitle="Включить за столом"
      reason={playerView ? undefined : [reason, groups ? "" : options[index]?.reason].filter(Boolean).join(" · ")}
      note={playerView ? undefined : <span title={tagsText(track)}>
        {!inScene && track.tags.scenes[0] && <><SceneIcon scene={track.tags.scenes[0]} size={13} />{AUDIO_SCENES[track.tags.scenes[0]]}</>}
        {shortTags(track, inScene ?? track.tags.scenes[0])}
        {track.tags.vocals && <MicVocal size={13} aria-label="Есть вокал" />}
      </span>}
      actions={!playerView && <>
        <Button className="picker-play" disabled={current?.id === id && !listening} onClick={play}>
          <Play size={14} />{current?.id === id ? "Играет" : "Включить"}</Button>
        <Popover label={"Связи · " + title}>
          <div className="ui-stack">
            <h3>Связи · {title}</h3>
            <Button disabled={busy} onClick={() => void toggle(id, "pinned")}>{pinned ? "Открепить от кампании" : "Закрепить за кампанией"}</Button>
            <Select disabled={busy} ariaLabel="Закрепить за карточкой" placeholder="Закрепить за карточкой…" value=""
              onChange={(value) => void toggle(id, "pinned", value)}
              options={cards.filter((d) => !assigned.some((l) => l.documentId === d.id)).map((d) => ({ value: d.id, label: d.title }))} />
            {assigned.filter((l) => l.documentId).map((l) => <Button disabled={busy} key={l.id}
              onClick={() => void toggle(id, "pinned", l.documentId)}>Открепить · {documents.find((d) => d.id === l.documentId)?.title}</Button>)}
            <Button disabled={busy} variant="link" className="ui-danger" onClick={() => void toggle(id, "excluded")}>Исключить из подбора</Button>
            {error && <ErrorMessage>{error}</ErrorMessage>}
          </div>
        </Popover>
      </>} />;
  }

  function change(next: { tab?: Tab; scene?: AudioScene | "" }) {
    if (next.tab) { setTab(next.tab); setText(""); }
    if (next.scene !== undefined) setScene(next.scene);
    setLimit(40);
  }

  const empty = <EmptyState action={tab === "file" ? <a href="/music" target="_blank" rel="noreferrer">Открыть фонотеку</a> : undefined}>
    {tab === "file" && !inTab.length ? "Своих треков пока нет. Загрузите файлы в фонотеку." :
      "Нет подходящих треков. Измените фильтры или добавьте музыку в фонотеку."}
  </EmptyState>;
  const counts = (source: Source) => ranked.filter((t) => t.source === source).length;
  const tabs = {
    all: "Все", file: `Мои · ${counts("file")}`, bundle: `Комплект · ${counts("bundle")}`, youtube: `YouTube · ${counts("youtube")}`, themes: "Темы",
  };
  return <Modal title={manual ? "Выбрать трек" : "Подбор под сцену"} onClose={onClose} className="audio-modal track-picker">
    {manual && !playerView && <div className="ui-stack picker-head">
      {themes ? <SearchField autoFocus label="Поиск по карточке" placeholder="Имя персонажа, место или сцена"
        value={text} onChange={setText} /> : <AudioSearch search={search} autoFocus />}
      <Segments label="Откуда музыка" options={tabs} value={tab} onChange={(value) => change({ tab: value })} />
      {!themes && <div className="picker-scenes" role="group" aria-label="Сцена">
        <Button aria-pressed={!scene} onClick={() => change({ scene: "" })}>Все сцены</Button>
        {sceneNames.filter((key) => key === scene || inTab.some((t) => t.tags.scenes.includes(key))).map((key) =>
          <Button key={key} aria-pressed={scene === key} onClick={() => change({ scene: scene === key ? "" : key })}>
            <SceneIcon scene={key} size={14} />{AUDIO_SCENES[key]}</Button>)}
      </div>}
    </div>}
    <div className="ui-stack picker-body">
      {!manual && suggestion && <div className="ui-stack">
        {!playerView && <div className="ui-col">
          {!picks && <h2>{AUDIO_SCENES[suggestion.scene.scene]}</h2>}
          <small>Энергия {suggestion.scene.energy}/5 · {suggestion.scene.reason}</small>
        </div>}
        <Button onClick={() => setManual(true)}>Выбрать вручную</Button>
      </div>}
      {error && <ErrorMessage>{error}</ErrorMessage>}
      {groups ? total ? <div className="ui-stack audio-groups">
        {cutGroups(groups, limit).map((group) => <section key={group.key} className="ui-stack picker-group">
          <h2 className="ui-line">{group.scene && <SceneIcon scene={group.scene} />}{group.title}
            <small>{groups.find((g) => g.key === group.key)!.tracks.length}</small></h2>
          <div className="ui-panel" role="list">{group.tracks.map((track) => row(track, { inScene: group.scene }))}</div>
        </section>)}
        {total > limit && <Button onClick={() => setLimit(limit + 40)}>Показать ещё</Button>}
      </div> : <div className="ui-panel">{empty}</div> : <TrackList tracks={ordered.slice(0, limit)}
        top={picks && suggestion ? { title: "Подходит к сцене «" + AUDIO_SCENES[suggestion.scene.scene] + "»", count: picks } : undefined}
        search={manual && !themes && !playerView ? search : undefined}
        empty={empty}
        more={ordered.length > limit ? () => setLimit(limit + 40) : undefined}>
        {(track, index) => row(track, { index })}
      </TrackList>}
      {!playerView && manual && !!excluded.length && <Disclosure title={`Исключены из подбора (${excluded.length})`}>
        <div className="ui-stack">{excluded.map((track) => <Button key={track.id} disabled={busy}
          onClick={() => void toggle(track.id, "excluded")}>Вернуть в подбор · {track.title}</Button>)}</div>
      </Disclosure>}
    </div>
    {preview.bar}
    <div className="modal-actions"><Button onClick={onClose}>Закрыть</Button></div>
  </Modal>;
}
