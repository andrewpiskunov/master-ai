import { useMemo, useState } from "react";
import { docToMarkdown, type AudioLink, type AudioTrack, type Document } from "@master-ai/shared";
import { changeLink, useAudioLibrary } from "./useAudioLibrary.js";
import { Button, EmptyState, ErrorMessage, Loading } from "../../ui/Controls.js";
import { PreviewRow, TrackList, usePreview } from "./TrackList.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, kindNames } from "./track-info.js";
import { AudioSearch, useAudioSearch } from "./AudioSearch.js";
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
  const { visible: available, links, ready, error: loadError } = useAudioLibrary(campaignId);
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
  const preview = usePreview();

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

  const alert = (error || loadError) && <ErrorMessage>{error || loadError}</ErrorMessage>;
  const close = () => { preview.close(); setOpen(false); };
  return <section className="ui-stack" aria-label="Звук встречи">
    <div className="ui-between">
      <h2>Звук встречи</h2>
      <Button disabled={!ready} onClick={() => { preview.close(); search.setText(""); setLimit(40); setOpen(true); }}>Выбрать звуки</Button>
    </div>
    {!ready && !loadError && <Loading>Загружаем звуки…</Loading>}
    {!!chosen.length && <div className="ui-panel" role="list">
      {chosen.map((t) => <PreviewRow key={t.id} track={t} preview={preview}>
        <Button variant="link" disabled={busy} aria-label={"Убрать " + t.title} onClick={() => void toggle(t.id)}>Убрать</Button>
      </PreviewRow>)}
    </div>}
    {!open && <>{alert}{preview.bar}</>}
    {open && <Modal title="Звук встречи" className="audio-modal track-picker" onClose={close}>
      <div className="ui-stack picker-body">
        <AudioSearch search={search} label="Поиск звука" autoFocus />
        {alert}
        <TrackList tracks={options.slice(0, limit)} search={search}
          top={{ title: "Подходит к плану встречи", count: search.text.trim() ? 0 : ordered.filter((t) => themes.has(t.id)).length }}
          empty={<EmptyState>Измените запрос или добавьте записи в фонотеку.</EmptyState>}
          more={options.length > limit ? () => setLimit(limit + 40) : undefined}>
          {(track) => {
            const selected = chosen.some((t) => t.id === track.id);
            const theme = themes.get(track.id);
            const reason = [theme && `Тема из плана «${theme}»`, search.reasons.get(track.id)].filter(Boolean).join(" · ");
            return <PreviewRow key={track.id} track={track} preview={preview} reason={reason}>
              <Button variant="link" disabled={busy} aria-pressed={selected} aria-label={"Выбрать " + track.title}
                onClick={() => void toggle(track.id)}>{selected ? "Убрать" : "Выбрать"}</Button>
            </PreviewRow>;
          }}
        </TrackList>
      </div>
      {preview.bar}
      <div className="modal-actions"><Button variant="primary" onClick={close}>Готово</Button></div>
    </Modal>}
  </section>;
}
