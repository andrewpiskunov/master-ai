import { useMemo, useState } from "react";
import { docToMarkdown, type AudioTrack, type Document } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { Modal } from "../../ui/Modal.js";
import { AudioSearch, SearchHeading, useAudioSearch } from "./AudioSearch.js";
import { changeLink, supportsTheme, useAudioLibrary } from "./useAudioLibrary.js";
import { audioError } from "./track-info.js";
import { YouTubePreview } from "./YouTubePreview.js";
import "./audio.css";

type Card = Pick<Document, "campaignId" | "id" | "type" | "title" | "contentJson">;

export function CardMusic({ card }: { card: Card }) {
  return supportsTheme(card.type) ? <Themes key={card.id} card={card} /> : null;
}

function Themes({ card }: { card: Card }) {
  const { visible, links, error: loadError, ready } = useAudioLibrary(card.campaignId);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(40);
  const music = useMemo(() => visible.filter((t) => t.kind === "music"), [visible]);
  const assigned = new Map(links.filter((l) => l.documentId === card.id).map((l) => [l.trackId, l]));
  const chosen = music.filter((t) => assigned.has(t.id));
  const hint = useMemo(() => open ? card.title + " " + docToMarkdown(card.contentJson).slice(0, 4000) : "",
    [open, card.title, card.contentJson]);
  const search = useAudioSearch(music, { campaignId: card.campaignId, hint, active: open });

  async function toggle(id: string) {
    setBusy(true);
    setError("");
    try {
      await changeLink(card.campaignId, id, "pinned", card.id, assigned.get(id));
      if (!open) setPreview(undefined);
    } catch (e) {
      setError(audioError(e));
    } finally { setBusy(false); }
  }

  function row(track: AudioTrack, picker: boolean) {
    const { id, title } = track;
    const playing = picker === open && preview === id;
    const action = assigned.has(id) ? "Убрать" : "Добавить";
    return <div key={id} className="audio-choice">
      {picker && <SearchHeading search={search} id={id} />}
      <div className="audio-row">
        <button type="button" className="btn-ghost" aria-label={(playing ? "Остановить " : "Слушать ") + title}
          onClick={() => setPreview(playing ? undefined : id)}>{playing ? "■" : "▶"}</button>
        <span className="audio-name">{title}{track.artist && " — " + track.artist}
          {picker && <small className="muted">{search.reasons.get(id)}</small>}
        </span>
        <button type="button" className="btn-ghost" disabled={busy} aria-label={action + " " + title}
          onClick={() => void toggle(id)}>{action}</button>
      </div>
      {playing && (track.source === "youtube" ? <YouTubePreview id={track.externalId!} onError={setError} /> :
        <audio autoPlay controls src={audioApi.file(id)} aria-label="Прослушивание" onEnded={() => setPreview(undefined)}
          onError={() => setError("Не удалось воспроизвести трек.")} />)}
    </div>;
  }

  const alert = (error || loadError) && <small role="alert">{error || loadError}</small>;
  const close = () => { setOpen(false); setPreview(undefined); };
  return <section className="audio-session audio-card" aria-label="Музыка">
    <strong>Музыка</strong>
    {ready && !chosen.length && <p className="muted">Добавьте тему. Она заиграет, когда карточка появится в сцене</p>}
    {chosen.map((t) => row(t, false))}
    <button type="button" className="btn-ghost" onClick={() => {
      setPreview(undefined); search.setText(""); setLimit(40); setOpen(true);
    }}>Выбрать музыку</button>
    {!open && alert}
    {open && <Modal title="Выбрать музыку" className="audio-modal" onClose={close}>
      <AudioSearch search={search} autoFocus />
      {alert}
      <div className="audio-options">
        {ready && !music.length && <p className="muted">Добавьте треки на странице «Музыка».</p>}
        {search.items.slice(0, limit).map((t) => row(t, true))}
        {search.items.length > limit && <button className="btn-ghost" onClick={() => setLimit(limit + 40)}>Показать ещё</button>}
      </div>
      <div className="modal-actions"><button onClick={close}>Готово</button></div>
    </Modal>}
  </section>;
}
