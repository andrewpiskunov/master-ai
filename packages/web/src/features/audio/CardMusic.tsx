import { useMemo, useState } from "react";
import { docToMarkdown, type AudioTrack, type Document } from "@master-ai/shared";
import { Music2, Plus, Unlink } from "lucide-react";
import { Button, EmptyState, ErrorMessage, Loading, Row } from "../../ui/Controls.js";
import { Menu } from "../../ui/Popover.js";
import { PreviewRow, TrackList, usePreview } from "./TrackList.js";
import { Modal } from "../../ui/Modal.js";
import { AudioSearch, useAudioSearch } from "./AudioSearch.js";
import { changeLink, supportsTheme, useAudioLibrary } from "./useAudioLibrary.js";
import { audioError } from "./track-info.js";
import "./audio.css";

type Card = Pick<Document, "campaignId" | "id" | "type" | "title" | "contentJson">;

export function CardMusic({ card }: { card: Card }) {
  return supportsTheme(card.type) ? <Themes key={card.id} card={card} /> : null;
}

function Themes({ card }: { card: Card }) {
  const { visible, links, error: loadError, ready } = useAudioLibrary(card.campaignId);
  const [open, setOpen] = useState(false);
  const preview = usePreview();
  const [replacing, setReplacing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(40);
  const music = useMemo(() => visible.filter((t) => t.kind === "music"), [visible]);
  const assigned = new Map(links.filter((l) => l.documentId === card.id).map((l) => [l.trackId, l]));
  const chosen = music.filter((t) => assigned.has(t.id));
  const hint = useMemo(() => open ? card.title + " " + docToMarkdown(card.contentJson).slice(0, 4000) : "",
    [open, card.title, card.contentJson]);
  const search = useAudioSearch(music, { campaignId: card.campaignId, hint, active: open });

  function pick(id?: string) {
    preview.close();
    setError("");
    setReplacing(id);
    search.setText("");
    setLimit(40);
    setOpen(true);
  }

  function close() {
    preview.close();
    setOpen(false);
  }

  async function toggle(id: string) {
    setBusy(true);
    setError("");
    const previous = open && replacing ? assigned.get(replacing) : undefined;
    try {
      // Две независимые связи. Снимаем старую тему только после успешного добавления.
      await changeLink(card.campaignId, id, "pinned", card.id, assigned.get(id));
      close();
      if (previous) {
        try {
          await changeLink(card.campaignId, previous.trackId, "pinned", card.id, previous);
        } catch {
          setError("Новая тема добавлена. Прежнюю снять не удалось. Выберите «Снять тему» в её меню.");
        }
      }
    } catch (e) {
      setError(audioError(e));
    } finally { setBusy(false); }
  }

  const alert = (error || loadError) && <ErrorMessage>{error || loadError}</ErrorMessage>;
  const when = card.type === "location" ? "герои окажутся здесь" : card.type === "scene" ? "начнётся сцена" : "персонаж появится в сцене";
  const count = search.suggestedCount ?? 0;
  return <section className="ui-stack card-music" aria-label="Музыка">
    <div className="ui-between">
      <h2>Музыка</h2>
      {!!chosen.length && <Button variant="link" disabled={busy} onClick={() => pick()}><Plus size={16} />Добавить тему</Button>}
    </div>
    {!ready && !loadError && <Loading>Загружаем музыку…</Loading>}
    {ready && <div className="ui-panel" role={chosen.length ? "list" : undefined}>
      {!chosen.length && <Row className="theme-empty">
        <span className="muted">Тема заиграет, когда {when}.</span>
        <Button variant="primary" onClick={() => pick()}><Plus size={16} />Добавить тему</Button>
      </Row>}
      {chosen.map((t) => <PreviewRow key={t.id} track={t} preview={preview}>
        <Menu label={"Действия с темой · " + t.title} disabled={busy} items={[
          { label: "Сменить тему", icon: <Music2 size={16} />, onClick: () => pick(t.id) },
          { label: "Снять тему", icon: <Unlink size={16} />, onClick: () => void toggle(t.id), danger: true },
        ]} />
      </PreviewRow>)}
    </div>}
    {!open && <>{alert}{preview.bar}</>}
    {open && <Modal title="Выбрать тему" className="audio-modal track-picker" onClose={close}>
      <div className="ui-stack picker-body">
        <AudioSearch search={search} autoFocus />
        {alert}
        <TrackList tracks={search.items.slice(0, limit)} search={search}
          top={{ title: "Подходит к карточке «" + card.title + "»", count }}
          empty={<EmptyState>Добавьте музыку в фонотеку.</EmptyState>}
          more={search.items.length > limit ? () => setLimit(limit + 40) : undefined}>
          {(track, index) => {
            const selected = assigned.has(track.id);
            const action = selected ? replacing ? "Выбрано" : "Убрать" : "Выбрать";
            return <PreviewRow key={track.id} track={track} preview={preview}
              reason={search.text.trim() || index < count ? search.reasons.get(track.id) : undefined}>
              <Button variant="link" disabled={busy || (!!replacing && selected)}
                aria-label={action + " " + track.title} onClick={() => void toggle(track.id)}>{action}</Button>
            </PreviewRow>;
          }}
        </TrackList>
      </div>
      {preview.bar}
    </Modal>}
  </section>;
}
