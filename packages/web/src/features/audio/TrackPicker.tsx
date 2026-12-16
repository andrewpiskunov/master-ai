import { useMemo, useState } from "react";
import {
  AUDIO_SCENES, pickAudio, type AudioLink, type AudioScene, type AudioSuggestion, type AudioTrack, type Document,
} from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, matchesSearch, tagsText } from "./track-info.js";

export function TrackPicker({ tracks, links, documents, campaignId, history, onLinks, onPlay, onClose, suggestion, current, playerView }: {
  tracks: AudioTrack[];
  links: AudioLink[];
  documents: (Pick<Document, "id" | "title"> & { type?: string })[];
  playerView: boolean;
  campaignId: string;
  history: string[];
  onLinks: (list: AudioLink[]) => void;
  onPlay: (track: AudioTrack) => void;
  onClose: () => void;
  suggestion?: AudioSuggestion;
  current?: AudioTrack;
}) {
  const [text, setText] = useState("");
  const [themes, setThemes] = useState(false);
  const [scene, setScene] = useState<AudioScene | "">("");
  const [manual, setManual] = useState(!suggestion);
  const [editing, setEditing] = useState<string>();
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
  const options = useMemo(() => {
    if (!manual && suggestion) return suggestion.tracks.filter((p) => p.track.kind === "music" && !blocked.has(p.track.id));
    if (themes) return tracks.filter((t) => t.kind === "music" && !blocked.has(t.id) &&
      titles.get(t.id)?.some((title) => title.toLowerCase().includes(text.trim().toLowerCase())))
      .map((track) => ({ track, reason: "" }));
    const filtered = tracks.filter((t) => t.kind === "music" && matchesSearch(t, text) && (!scene || t.tags.scenes.includes(scene)));
    return [
      ...pickAudio({ scene: scene || undefined }, filtered, links, history),
      ...filtered.filter((t) => blocked.has(t.id)).map((track) => ({ track, reason: "Исключён из кампании" })),
    ];
  }, [manual, suggestion, tracks, text, scene, links, blocked, history, themes, titles]);

  async function toggle(trackId: string, relation: AudioLink["relation"], documentId: string | null = null) {
    setBusy(true);
    setError("");
    try {
      const match = (link: AudioLink) => link.trackId === trackId && link.documentId === documentId;
      const existing = links.find(match);
      const rest = links.filter((l) => !match(l));
      if (existing?.relation === relation) {
        await audioApi.unlink(campaignId, existing.id);
        onLinks(rest);
      } else {
        const link = await audioApi.link(campaignId, trackId, relation, documentId);
        onLinks([...rest, link]);
      }
    } catch (e) {
      setError(audioError(e));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={manual ? "Выбрать трек" : "Подбор под сцену"} onClose={onClose} className="audio-modal">
    {!manual && suggestion ? <>
      {!playerView && <>
        <strong>{AUDIO_SCENES[suggestion.scene.scene]} · Энергия {suggestion.scene.energy}/5</strong>
        <p>{suggestion.scene.reason}</p>
      </>}
      <button className="btn-ghost" onClick={() => setManual(true)}>Выбрать вручную</button>
    </> : <div className="audio-tools">
      {!playerView && <button className="btn-ghost" aria-pressed={themes}
        onClick={() => { setThemes(!themes); setText(""); setEditing(undefined); }}>Темы</button>}
      <input autoFocus type="search" aria-label={themes ? "Поиск по карточке" : "Поиск трека"}
        placeholder={themes ? "Имя персонажа, место или сцена" : "Трек, исполнитель или альбом"} value={text} onChange={(e) => setText(e.target.value)} />
      {!themes && <select aria-label="Сцена" value={scene} onChange={(e) => setScene(e.target.value as AudioScene | "")}>
        <option value="">Все сцены</option>
        {Object.entries(AUDIO_SCENES).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {!options.length && <p className="muted">Нет подходящих треков. Измените фильтры или добавьте музыку в фонотеку.</p>}
    <div className="audio-options">
      {options.slice(0, limit).map(({ track, reason }) => {
        const { id, title } = track;
        const assigned = links.filter((l) => l.trackId === id && (!l.documentId || cards.some((d) => d.id === l.documentId)));
        const pinned = assigned.some((l) => !l.documentId && l.relation === "pinned");
        return <div key={id} className="audio-choice">
          <div className="audio-row">
            <button disabled={blocked.has(id)} className="audio-name btn-ghost" onClick={() => onPlay(track)}>
              {current?.id === id && "▶ "}{title}{track.artist && " — " + track.artist}{track.source === "youtube" && " · YouTube"}
              <small className="muted">{manual && !blocked.has(id) ? tagsText(track) : !playerView && reason}</small>
              {titles.has(id) && <small>Тема · {titles.get(id)?.join(", ")}</small>}
            </button>
            {!playerView && <button className="btn-ghost" aria-expanded={editing === id} onClick={() => setEditing(editing === id ? undefined : id)}>
              {blocked.has(id) ? "Исключён" : pinned ? "Закреплён" : "Связи"} {assigned.length || ""}
            </button>}
          </div>
          {!playerView && editing === id && <div className="audio-tools">
            <button disabled={busy} className="btn-ghost" onClick={() => toggle(id, "pinned")}>{pinned ? "Открепить" : "Закрепить за кампанией"}</button>
            <button disabled={busy} className="btn-ghost" onClick={() => toggle(id, "excluded")}>{blocked.has(id) ? "Вернуть в подбор" : "Исключить"}</button>
            <select disabled={busy} aria-label="Закрепить за карточкой" value="" onChange={(e) => toggle(id, "pinned", e.target.value)}>
              <option value="" disabled>Закрепить за карточкой…</option>
              {cards.filter((d) => !assigned.some((l) => l.documentId === d.id)).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
            {assigned.filter((l) => l.documentId).map((l) => <button disabled={busy} key={l.id} className="btn-ghost"
              onClick={() => toggle(id, "pinned", l.documentId)}>Открепить · {documents.find((d) => d.id === l.documentId)?.title}</button>)}
          </div>}
        </div>;
      })}
      {options.length > limit && <button className="btn-ghost" onClick={() => setLimit(limit + 40)}>Показать ещё</button>}
    </div>
    <div className="modal-actions"><button onClick={onClose}>Закрыть</button></div>
  </Modal>;
}
