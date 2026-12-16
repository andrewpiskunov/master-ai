import { useMemo, useState } from "react";
import { docToMarkdown, type AudioLink, type AudioTrack, type Document } from "@master-ai/shared";
import { changeLink, useAudioLibrary } from "./useAudioLibrary.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, kindNames } from "./track-info.js";
import { AudioSearch, SearchHeading, useAudioSearch } from "./AudioSearch.js";
import "./audio.css";

type SessionList = { tracks: AudioTrack[]; links: AudioLink[]; sessionId: string };

function assigned({ tracks, links, sessionId }: SessionList) {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  return links.flatMap((link) => {
    const track = byId.get(link.trackId);
    return track && link.documentId === sessionId && link.relation === "pinned" ? [track] : [];
  });
}

export function SessionButtons({ tracks, links, sessionId, active, onPlay }: SessionList & {
  active: string[]; onPlay: (track: AudioTrack) => void;
}) {
  const items = useMemo(() => assigned({ tracks, links, sessionId }), [tracks, links, sessionId]);
  if (!items.length) return null;
  return <div className="audio-session-buttons" role="group" aria-label="Звук встречи">
    <strong>Звук встречи</strong>
    {items.map((track) => <button key={track.id} className="ui-button ui-outline"
      aria-pressed={track.kind === "ambient" ? active.includes(track.id) : undefined}
      onClick={() => onPlay(track)}>
      <span className="muted">{kindNames[track.kind]}</span> {track.title}
    </button>)}
  </div>;
}

export function SessionSounds({ session, documents, content }: {
  session: Pick<Document, "id" | "campaignId">; documents: Pick<Document, "id" | "title" | "type">[]; content: unknown;
}) {
  const { campaignId, id: sessionId } = session;
  const { visible: available, links, error: loadError } = useAudioLibrary(campaignId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(40);

  const chosen = useMemo(() => assigned({ tracks: available, links, sessionId }), [available, links, sessionId]);
  const themes = useMemo(() => {
    if (!open) return new Map<string, string>();
    const plan = docToMarkdown(content).toLowerCase();
    const names = new Map(documents.filter((d) => ["pc", "npc", "location", "scene"].includes(d.type) &&
      d.title && plan.includes(d.title.toLowerCase())).map((d) => [d.id, d.title]));
    const titles = new Map<string, string>();
    for (const link of links) {
      const title = link.documentId && names.get(link.documentId);
      if (title && link.relation === "pinned") titles.set(link.trackId, title);
    }
    return titles;
  }, [open, documents, content, links]);
  const ordered = useMemo(() => [...available].sort((a, b) => Number(themes.has(b.id)) - Number(themes.has(a.id))), [available, themes]);
  const search = useAudioSearch(ordered, { campaignId, active: open, aliases: themes });
  const options = search.items;

  async function toggle(trackId: string) {
    setBusy(true);
    setError("");
    try {
      const current = links.find((l) => l.trackId === trackId && l.documentId === sessionId);
      await changeLink(campaignId, trackId, "pinned", sessionId, current);
    } catch (e) {
      setError(audioError(e));
    } finally {
      setBusy(false);
    }
  }

  return <section className="audio-session audio-tools" aria-label="Звук встречи">
    <strong>Звук встречи</strong>
    {chosen.map((t) => <span key={t.id} className="muted">{t.title}</span>)}
    <button type="button" className="btn-ghost" onClick={() => { search.setText(""); setOpen(true); }}>Выбрать звуки</button>
    {!open && (error || loadError) && <span role="alert">{error || loadError}</span>}
    {open && <Modal title="Звук встречи" className="audio-modal" onClose={() => setOpen(false)}>
      <AudioSearch search={search} label="Поиск звука" autoFocus />
      {(error || loadError) && <p role="alert">{error || loadError}</p>}
      <div className="audio-options">
        {!options.length && <p className="muted">Измените запрос или добавьте записи в фонотеку.</p>}
        {options.slice(0, limit).map((track) => <div key={track.id}>
          <SearchHeading search={search} id={track.id} />
          <label className="audio-row">
          <input type="checkbox" disabled={busy} checked={chosen.some((t) => t.id === track.id)} onChange={() => toggle(track.id)} />
          <span>{track.title} <small className="muted">{kindNames[track.kind]}
            {themes.has(track.id) && ` · Тема из плана «${themes.get(track.id)}»`}</small>
            <small className="audio-match">{search.reasons.get(track.id)}</small></span>
          </label>
        </div>)}
        {options.length > limit && <button className="btn-ghost" onClick={() => setLimit(limit + 40)}>Показать ещё</button>}
      </div>
      <div className="modal-actions"><button onClick={() => setOpen(false)}>Закрыть</button></div>
    </Modal>}
  </section>;
}
