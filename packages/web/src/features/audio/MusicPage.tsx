import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Pencil, Play, Sparkles, Trash2, X } from "lucide-react";
import { AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES, type AudioTrack, type Campaign } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { api } from "../../api/client.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, clockTime, kindNames, tagsText } from "./track-info.js";
import { AudioSearch, SearchHeading, useAudioSearch } from "./AudioSearch.js";
import { TrackEditor } from "./TrackEditor.js";
import { UploadTracks } from "./UploadTracks.js";
import { YouTubeLinks } from "./YouTubeLinks.js";
import { YouTubePreview } from "./YouTubePreview.js";
import "./audio.css";

const pageSize = 40;

export function MusicPage() {
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [kind, setKind] = useState("");
  const [hidden, setHidden] = useState(0);
  const [scene, setScene] = useState("");
  const [mood, setMood] = useState("");
  const [genre, setGenre] = useState("");
  const [pending, setPending] = useState(false);
  const [page, setPage] = useState(0);
  const [previewId, setPreviewId] = useState<string>();
  const [editing, setEditing] = useState<AudioTrack[]>();
  const [deleting, setDeleting] = useState<AudioTrack>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([audioApi.list(), audioApi.hidden()]).then(([items, { count }]) => {
      if (!active) return;
      setTracks(items);
      setHidden(count);
    }).catch((e) => { if (active) setError(audioError(e)); })
      .finally(() => { if (active) setLoading(false); });
    api.listCampaigns().then((items) => { if (active) setCampaigns(items); })
      .catch((e) => { if (active) setError(audioError(e)); });
    return () => { active = false; };
  }, []);

  const preview = tracks.find((t) => t.id === previewId);
  const previewError = useCallback((message: string) => {
    setPreviewId(undefined);
    setError(message);
  }, []);
  const visible = useMemo(() => tracks.filter((t) =>
    (!kind || t.kind === kind) && (!pending || !t.tagsConfirmed) &&
    (!scene || t.tags.scenes.some((s) => s === scene)) &&
    (!mood || t.tags.moods.some((m) => m === mood)) &&
    (!genre || t.tags.genres.some((g) => g === genre))
  ), [tracks, pending, scene, mood, genre, kind]);
  const search = useAudioSearch(visible);
  const filtered = search.items;
  const pages = Math.ceil(filtered.length / pageSize);
  const currentPage = Math.max(0, Math.min(page, pages - 1));
  const checked = new Set(selected);
  const chosen = tracks.filter((t) => checked.has(t.id));
  const unchecked = chosen.filter((t) => !t.tagsConfirmed);

  function add(track: AudioTrack) {
    setTracks((prev) => [track, ...prev.filter((t) => t.id !== track.id)]);
    setPage(0);
  }

  function update(items: AudioTrack[]) {
    const byId = new Map(items.map((t) => [t.id, t]));
    setTracks((prev) => prev.map((t) => byId.get(t.id) ?? t));
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
    } catch (e) {
      setError(audioError(e));
    } finally {
      setBusy(false);
    }
  }

  function suggest() {
    void perform(async () => {
      const updated = await audioApi.tags(unchecked.map((t) => t.id), campaignId || undefined);
      update(updated);
      setStatus(`Ответов ИИ — ${updated.length}. Проверьте метки перед подтверждением.`);
    });
  }

  function remove(track: AudioTrack) {
    void perform(async () => {
      await audioApi.delete(track.id);
      if (track.source === "bundle") setHidden((n) => n + 1);
      setTracks((prev) => prev.filter((t) => t.id !== track.id));
      setSelected((prev) => prev.filter((id) => id !== track.id));
      setDeleting(undefined);
    });
  }

  return <main className="music-page">
    {preview && <div className="audio-row audio-preview">
      <strong className="audio-name">{preview.title}</strong>
      {preview.source === "youtube" ?
        <YouTubePreview key={preview.id} id={preview.externalId!} onError={previewError} /> :
        <audio key={preview.id} aria-label="Прослушивание" autoPlay controls src={audioApi.file(preview.id)}
          onError={() => previewError("Не удалось воспроизвести трек. Проверьте файл и поддержку формата в браузере.")} />}
      <button className="btn-ghost" aria-label="Закрыть прослушивание" onClick={() => setPreviewId(undefined)}><X size={16} /></button>
    </div>}
    <h1 className="page-title">Музыка</h1>
    <p className="muted">Общая фонотека для всех кампаний · {tracks.length}</p>
    {!loading && <>
      <UploadTracks onUpload={add} />
      <YouTubeLinks onAdd={add} />
      {hidden > 0 && <button className="btn-ghost" disabled={busy} onClick={() => perform(async () => {
        setTracks(await audioApi.restore());
        setHidden(0);
      })}>Вернуть треки комплекта ({hidden})</button>}
    </>}
    <div className="audio-tools audio-filters" onChange={() => setPage(0)}>
      <AudioSearch search={search} />
      <select aria-label="Вид трека" value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="">Все виды</option>
        {Object.entries(kindNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Сцена" value={scene} onChange={(e) => setScene(e.target.value)}>
        <option value="">Все сцены</option>
        {Object.entries(AUDIO_SCENES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Настроение" value={mood} onChange={(e) => setMood(e.target.value)}>
        <option value="">Все настроения</option>
        {Object.entries(AUDIO_MOODS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Жанр" value={genre} onChange={(e) => setGenre(e.target.value)}>
        <option value="">Все жанры</option>
        {Object.entries(AUDIO_GENRES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <label className="checkbox"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> Непроверенные</label>
    </div>
    <div className="audio-tools">
      <button className="btn-ghost" disabled={!filtered.length || busy} onClick={() => setSelected(filtered.map((t) => t.id))}>Выбрать все ({filtered.length})</button>
      {!!selected.length && <>
        <button className="btn-ghost" onClick={() => setSelected([])}>Снять выбор ({selected.length})</button>
        <button disabled={busy} onClick={() => { setPreviewId(undefined); setEditing(chosen); }}>Разметить</button>
        {!!campaigns.length && <select aria-label="Нейросеть для разметки" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
          <option value="">ИИ по умолчанию</option>
          {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>}
        <button className="btn-ghost" disabled={busy || !unchecked.length} onClick={suggest}><Sparkles size={15} /> Предложить метки</button>
      </>}
      {busy && <span role="status">Обработка…</span>}
    </div>
    {status && <p role="status">{status}</p>}
    {error && !deleting && <p role="alert">{error}</p>}
    {!filtered.length && <p className="muted">{loading ? "Загрузка…" : tracks.length ? "Нет совпадений. Измените фильтры." : "Добавьте первый трек."}</p>}
    <ul className="audio-list">
      {filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((track) => {
        const { id, title, artist, album, durationMs, tagsConfirmed } = track;
        return <li key={id} className="audio-row">
          <SearchHeading search={search} id={id} />
          <input type="checkbox" aria-label={`Выбрать ${title}`} checked={checked.has(id)}
            onChange={() => setSelected(checked.has(id) ? selected.filter((item) => item !== id) : [...selected, id])} />
          <button className="btn-ghost" aria-label={`Слушать ${title}`} onClick={() => { setError(""); setPreviewId(id); }}><Play size={15} /></button>
          <div className="audio-name">
            <strong>{title}</strong>{artist && " — " + artist}{album && <span className="muted"> · {album}</span>}
            <small>{search.reasons.get(id)}</small>
            <small className="muted">{kindNames[track.kind]}{track.source === "youtube" && " · YouTube"} · {!tagsConfirmed && <span className="audio-unchecked">Не проверено · </span>}{tagsText(track)}</small>
            {track.attribution && <small className="muted">Комплект · {track.attribution.replace([title, artist].filter(Boolean).join(" · ") + " · ", "")} · {track.sourceUrl &&
              <a href={track.sourceUrl} target="_blank" rel="noopener noreferrer">Источник</a>}</small>}
          </div>
          <small className="muted">{durationMs ? clockTime(durationMs / 1000) : "—"}</small>
          {!tagsConfirmed && <button className="btn-ghost" disabled={busy}
            aria-label={`Подтвердить метки трека ${title}`} title="Подтвердить метки"
            onClick={() => perform(async () => update([await audioApi.patch(id, { tagsConfirmed: true })]))}>
            <Check size={14} /> Подтвердить
          </button>}
          <button className="btn-ghost" disabled={busy} aria-label={`Изменить ${title}`} onClick={() => { setPreviewId(undefined); setEditing([track]); }}><Pencil size={15} /></button>
          <button className="btn-ghost" disabled={busy} aria-label={`Удалить ${title}`} onClick={() => { setPreviewId(undefined); setError(""); setDeleting(track); }}><Trash2 size={15} /></button>
        </li>;
      })}
    </ul>
    {pages > 1 && <div className="audio-tools">
      <button className="btn-ghost" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Назад</button>
      {currentPage + 1} из {pages}
      <button className="btn-ghost" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>Дальше</button>
    </div>}
    {editing && <TrackEditor tracks={editing} campaigns={campaigns} onClose={() => setEditing(undefined)} onSave={(updated) => {
      update(updated);
      setEditing(undefined);
      setStatus("");
    }} />}
    {deleting && <Modal title="Удалить трек?" onClose={() => setDeleting(undefined)} className="audio-modal">
      {deleting.source === "bundle" ? <p>«{deleting.title}» будет скрыт. Вернуть треки комплекта можно в фонотеке.</p> :
        <p>{deleting.source === "youtube" ? "Ссылка" : "Файл"} «{deleting.title}» и связи со всеми кампаниями будут удалены.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button autoFocus className="btn-ghost" onClick={() => setDeleting(undefined)}>Отмена</button>
        <button disabled={busy} className="btn-danger" onClick={() => remove(deleting)}>Удалить</button>
      </div>
    </Modal>}
  </main>;
}
