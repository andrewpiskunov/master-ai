import { useEffect, useMemo, useState } from "react";
import { docToMarkdown, type AudioLink, type AudioTrack, type Document } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, kindNames, matchesSearch } from "./track-info.js";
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
    {items.map((track) => <button key={track.id} className="btn-ghost"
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
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [links, setLinks] = useState<AudioLink[]>([]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(40);

  useEffect(() => {
    let active = true;
    Promise.all([audioApi.list(), audioApi.links(campaignId)]).then(([list, assigned]) => {
      if (!active) return;
      setTracks(list ?? []);
      setLinks(assigned ?? []);
    }).catch((e) => { if (active) setError(audioError(e)); });
    return () => { active = false; };
  }, [campaignId]);

  const available = useMemo(() => {
    const excluded = new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId));
    return tracks.filter((t) => !excluded.has(t.id));
  }, [tracks, links]);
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
  const options = open ? available.filter((t) => matchesSearch(t, text) || themes.get(t.id)?.toLowerCase().includes(text.trim().toLowerCase()))
    .sort((a, b) => Number(themes.has(b.id)) - Number(themes.has(a.id))) : [];

  async function toggle(trackId: string) {
    setBusy(true);
    setError("");
    try {
      const current = links.find((l) => l.trackId === trackId && l.documentId === sessionId);
      if (current) {
        await audioApi.unlink(campaignId, current.id);
        setLinks(links.filter((l) => l !== current));
      } else {
        const link = await audioApi.link(campaignId, trackId, "pinned", sessionId);
        setLinks([...links, link]);
      }
    } catch (e) {
      setError(audioError(e));
    } finally {
      setBusy(false);
    }
  }

  return <section className="audio-session audio-tools" aria-label="Звук встречи">
    <strong>Звук встречи</strong>
    {chosen.map((t) => <span key={t.id} className="muted">{t.title}</span>)}
    <button type="button" className="btn-ghost" onClick={() => { setText(""); setOpen(true); }}>Выбрать звуки</button>
    {!open && error && <span role="alert">{error}</span>}
    {open && <Modal title="Звук встречи" className="audio-modal" onClose={() => setOpen(false)}>
      <input type="search" autoFocus aria-label="Поиск звука" placeholder="Название, исполнитель или карточка из плана"
        value={text} onChange={(e) => setText(e.target.value)} />
      {error && <p role="alert">{error}</p>}
      <div className="audio-options">
        {!options.length && <p className="muted">Измените запрос или добавьте записи в фонотеку.</p>}
        {options.slice(0, limit).map((track) => <label key={track.id} className="audio-row">
          <input type="checkbox" disabled={busy} checked={chosen.some((t) => t.id === track.id)} onChange={() => toggle(track.id)} />
          <span>{track.title} <small className="muted">{kindNames[track.kind]}
            {themes.has(track.id) && ` · Тема из плана «${themes.get(track.id)}»`}</small></span>
        </label>)}
        {options.length > limit && <button className="btn-ghost" onClick={() => setLimit(limit + 40)}>Показать ещё</button>}
      </div>
      <div className="modal-actions"><button onClick={() => setOpen(false)}>Закрыть</button></div>
    </Modal>}
  </section>;
}
