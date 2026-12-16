import { useMemo, useState } from "react";
import {
  AUDIO_SCENES, pickAudio, type AudioLink, type AudioScene, type AudioSuggestion, type AudioTrack, type Document,
} from "@master-ai/shared";
import { changeLink } from "./useAudioLibrary.js";
import { Button, Disclosure, EmptyState, ErrorMessage, SearchField } from "../../ui/Controls.js";
import { Popover } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { TrackRow } from "../../ui/TrackRow.js";
import { duration, trackArtist, TrackList } from "./TrackList.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, tagsText } from "./track-info.js";
import { AudioSearch, useAudioSearch } from "./AudioSearch.js";

export function TrackPicker({ tracks, links, documents, campaignId, history, onPlay, onClose, suggestion, current, playerView }: {
  tracks: AudioTrack[];
  links: AudioLink[];
  documents: (Pick<Document, "id" | "title"> & { type?: string })[];
  playerView: boolean;
  campaignId: string;
  history: string[];
  onPlay: (track: AudioTrack) => void;
  onClose: () => void;
  suggestion?: AudioSuggestion;
  current?: AudioTrack;
}) {
  const [text, setText] = useState("");
  const [themes, setThemes] = useState(false);
  const [scene, setScene] = useState<AudioScene | "">("");
  const [manual, setManual] = useState(!suggestion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(40);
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
  const music = useMemo(() => pickAudio({ scene: scene || undefined },
    tracks.filter((t) => !scene || t.tags.scenes.includes(scene)), links, history).map((p) => p.track),
  [tracks, links, history, scene]);
  const search = useAudioSearch(music, { campaignId, active: manual && !themes && !playerView });
  const options = useMemo(() => {
    if (!manual && suggestion) return suggestion.tracks.filter((p) => p.track.kind === "music" && !blocked.has(p.track.id));
    if (themes) return tracks.filter((t) => t.kind === "music" && !blocked.has(t.id) &&
      titles.get(t.id)?.some((title) => title.toLowerCase().includes(text.trim().toLowerCase())))
      .map((track) => ({ track, reason: "" }));
    return search.items.map((track) => ({ track, reason: search.reasons.get(track.id) }));
  }, [manual, suggestion, tracks, text, blocked, themes, titles, search.items, search.reasons]);
  const picks = !manual && !playerView && suggestion ? options.length : 0;
  const ordered = options.map(({ track }) => track);
  if (picks) {
    const ids = new Set(ordered.map((track) => track.id));
    ordered.push(...music.filter((track) => !ids.has(track.id)));
  }
  const excluded = tracks.filter((t) => t.kind === "music" && blocked.has(t.id));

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

  return <Modal title={manual ? "Выбрать трек" : "Подбор под сцену"} onClose={onClose} className="audio-modal track-picker">
    <div className="ui-stack picker-body">
      {!manual && suggestion ? <div className="ui-stack">
        {!playerView && <div className="ui-col">
          {!picks && <h2>{AUDIO_SCENES[suggestion.scene.scene]}</h2>}
          <small>Энергия {suggestion.scene.energy}/5 · {suggestion.scene.reason}</small>
        </div>}
        <Button onClick={() => setManual(true)}>Выбрать вручную</Button>
      </div> : !playerView && <div className="ui-stack">
        {themes ? <SearchField autoFocus label="Поиск по карточке" placeholder="Имя персонажа, место или сцена"
          value={text} onChange={setText} /> : <AudioSearch search={search} autoFocus />}
        <div className="ui-between">
          <Button aria-pressed={themes} onClick={() => { setThemes(!themes); setText(""); }}>Темы</Button>
          {!themes && <Select ariaLabel="Сцена" value={scene} onChange={(v) => setScene(v as AudioScene | "")}
            options={[{ value: "", label: "Все сцены" }, ...Object.entries(AUDIO_SCENES).map(([value, label]) => ({ value, label }))]} />}
        </div>
      </div>}
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <TrackList tracks={ordered.slice(0, limit)}
        top={picks && suggestion ? { title: "Подходит к сцене «" + AUDIO_SCENES[suggestion.scene.scene] + "»", count: picks } : undefined}
        search={manual && !themes && !playerView ? search : undefined}
        empty={<EmptyState>Нет подходящих треков. Измените фильтры или добавьте музыку в фонотеку.</EmptyState>}
        more={ordered.length > limit ? () => setLimit(limit + 40) : undefined}>
        {(track, index) => {
          const { id } = track;
          const title = playerView ? `Запись ${index + 1}` : track.title;
          const assigned = links.filter((l) => l.trackId === id && (!l.documentId || cards.some((d) => d.id === l.documentId)));
          const pinned = assigned.some((l) => !l.documentId && l.relation === "pinned");
          const reason = titles.has(id) ? "Тема · " + titles.get(id)?.join(", ") : pinned ? "Закреплён за кампанией" : "";
          const play = () => onPlay(track);
          return <TrackRow key={id} title={title} artist={playerView ? null : trackArtist(track)}
            duration={playerView ? undefined : duration(track)} current={current?.id === id}
            onPlay={play} onChoose={play} reason={playerView ? undefined :
              [reason, options[index]?.reason || (manual && !reason && tagsText(track))].filter(Boolean).join(" · ")}
            actions={!playerView && <Popover label={"Связи · " + title}>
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
            </Popover>} />;
        }}
      </TrackList>
      {!playerView && manual && !!excluded.length && <Disclosure title={`Исключены из подбора (${excluded.length})`}>
        <div className="ui-stack">{excluded.map((track) => <Button key={track.id} disabled={busy}
          onClick={() => void toggle(track.id, "excluded")}>Вернуть в подбор · {track.title}</Button>)}</div>
      </Disclosure>}
    </div>
    <div className="modal-actions"><Button onClick={onClose}>Закрыть</Button></div>
  </Modal>;
}
