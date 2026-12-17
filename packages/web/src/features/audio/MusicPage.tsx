import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, FileText, Link2, Pencil, Plus, Sparkles, Tags, Trash2 } from "lucide-react";
import { AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES, type AudioTrack, type Campaign } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { api } from "../../api/client.js";
import { Badge, Button, EmptyState, ErrorMessage, Loading, Row, Segments, Switch } from "../../ui/Controls.js";
import { Menu } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { TrackRow } from "../../ui/TrackRow.js";
import { Modal } from "../../ui/Modal.js";
import { audioError, kindNames, tagsText } from "./track-info.js";
import { sources, type Source } from "./track-groups.js";
import { MusicFilters, type Filters } from "./MusicFilters.js";
import { duration, TrackList, usePreview } from "./TrackList.js";
import { TrackLinks, TrackSource } from "./TrackLinks.js";
import { useAudioSearch } from "./AudioSearch.js";
import { TrackEditor } from "./TrackEditor.js";
import { UploadTracks } from "./UploadTracks.js";
import "./audio.css";

const pageSize = 40;
const kindOrder = { music: 0, ambient: 1, effect: 2 };
const kinds = { "": "Вся", music: "Музыка", ambient: "Фоны", effect: "Эффекты" };

export function MusicPage() {
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [filters, setFilters] = useState<Filters>({});
  const [kind, setKind] = useState<keyof typeof kinds>("");
  const [source, setSource] = useState<"" | Source>("");
  const { scene, mood, genre, pending, energy } = filters;
  const [hidden, setHidden] = useState(0);
  const [adding, setAdding] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [suggested, setSuggested] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<string[]>();
  const [info, setInfo] = useState<{ track: AudioTrack; links: boolean }>();
  const [page, setPage] = useState(0);
  const preview = usePreview();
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

  const todo = tracks.filter((t) => !t.tagsConfirmed && !skipped?.includes(t.id));
  const review = skipped && todo[0];
  const { start } = preview;
  useEffect(() => {
    if (review) start(review);
  }, [review, start]);

  const visible = useMemo(() => tracks.filter((t) =>
    (!kind || t.kind === kind) && (!source || t.source === source) && (!energy || t.tags.energy === Number(energy)) && (!pending || !t.tagsConfirmed) &&
    (!scene || t.tags.scenes.some((s) => s === scene)) &&
    (!mood || t.tags.moods.some((m) => m === mood)) &&
    (!genre || t.tags.genres.some((g) => g === genre))
  ), [tracks, pending, scene, mood, genre, kind, source, energy]);
  const search = useAudioSearch(visible, { active: !skipped });
  const filtered = useMemo(() => search.text.trim() || kind ? search.items
    : [...search.items].sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind]), [search.text, search.items, kind]);
  const pages = Math.ceil(filtered.length / pageSize);
  const currentPage = Math.max(0, Math.min(page, pages - 1));
  const checked = new Set(selected);
  const chosen = tracks.filter((t) => checked.has(t.id));
  const unchecked = chosen.filter((t) => !t.tagsConfirmed);

  function add(track: AudioTrack) {
    setTracks((prev) => [track, ...prev.filter((t) => t.id !== track.id)]);
    setPage(0);
    search.setText("");
    setKind("");
    setSource("");
    setFilters({});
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
      setSuggested((prev) => new Set([...prev, ...updated.map((t) => t.id)]));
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

  function checkTags(ids?: string[]) {
    preview.close();
    setError("");
    setStatus("");
    setSkipped(ids);
  }

  function confirm(track: AudioTrack) {
    void perform(async () => {
      update([await audioApi.patch(track.id, { tagsConfirmed: true })]);
      if (review) preview.close();
    });
  }

  function edit(items: AudioTrack[]) {
    if (!review || preview.track?.source === "youtube") preview.close();
    setEditing(items);
  }

  function row(track: AudioTrack) {
    const { id, title, artist, album, tags, source } = track;
    const reason = search.reasons.get(id);
    const labels = [
      tags.scenes.length && AUDIO_SCENES[tags.scenes[0]],
      tags.moods.length && AUDIO_MOODS[tags.moods[0]],
      track.kind !== "music" && kindNames[track.kind],
      tags.genres.length && AUDIO_GENRES[tags.genres[0]],
      !reason && tags.energy && "Энергия " + tags.energy,
      tags.scenes[1] && AUDIO_SCENES[tags.scenes[1]],
    ].filter((label): label is string => typeof label === "string").slice(0, 3);
    return <TrackRow key={id} title={title} artist={[artist, album, source === "youtube" && "YouTube"].filter(Boolean).join(" · ")}
      playing={preview.playing === id} stop={source === "youtube"} onPlay={() => preview.listen(track)}
      duration={duration(track)} current={selecting && !skipped && checked.has(id)}
      selection={selecting && !skipped && <Switch label={"Выбрать " + title} checked={checked.has(id)} disabled={busy}
        onChange={(on) => setSelected(on ? [...selected, id] : selected.filter((item) => item !== id))} />}
      meta={<>
        <div className="audio-chips" title={tagsText(track)}>
          {labels.length ? labels.map((label) => <Badge key={label}>{label}</Badge>) : <small>Без меток</small>}
        </div>
        {reason && <small>{reason}</small>}
      </>}
      actions={<Menu label={"Действия · " + title} disabled={busy} items={[
        { label: "Изменить", icon: <Pencil size={16} />, onClick: () => edit([track]) },
        { label: "Где звучит", icon: <Link2 size={16} />, onClick: () => { preview.close(); setInfo({ track, links: true }); } },
        { label: "Источник и лицензия", icon: <FileText size={16} />, onClick: () => { preview.close(); setInfo({ track, links: false }); } },
        ...(!track.tagsConfirmed && !skipped ? [{ label: "Подтвердить метки", icon: <Check size={16} />, onClick: () => confirm(track) }] : []),
        { label: source === "bundle" ? "Скрыть" : "Удалить", icon: <Trash2 size={16} />, danger: true,
          onClick: () => { preview.close(); setError(""); setDeleting(track); } },
      ]} />} />;
  }

  const pageItems = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const isBundle = deleting?.source === "bundle";
  return <main className={"ui-page music-page" + (skipped ? " checking-tags" : "")}>
    {skipped ? <>
      <Button variant="link" className="music-back" onClick={() => checkTags()}><ArrowLeft size={14} />Фонотека</Button>
      <h1 className="page-title">Проверить метки{review && " · " + todo.length}</h1>
      {review ? <div className="ui-panel">
        <div role="list">{row(review)}</div>
        <Row className="review-tags">
          <div className="ui-col">
            <strong>{suggested.has(review.id) ? "Метки от ИИ" : "Метки трека"}</strong>
            <Button variant="link" disabled={busy} onClick={() => edit([review])}>
              {kindNames[review.kind]} · {tagsText(review)}
            </Button>
          </div>
        </Row>
        <Row className="review-actions">
          <Button disabled={busy} onClick={() => edit([review])}>Исправить</Button>
          <Button variant="primary" disabled={busy} onClick={() => confirm(review)}><Check size={16} />Подтвердить и дальше</Button>
          <Button variant="link" disabled={busy} onClick={() => checkTags([...skipped, review.id])}>Пропустить</Button>
        </Row>
      </div> : <EmptyState icon={<Check size={24} />} action={<Button variant="primary" onClick={() => checkTags()}>К трекам</Button>}>
        {skipped.length ? "Пропущено треков · " + skipped.length : "Все метки проверены"}
      </EmptyState>}
    </> : <>
      <div className="ui-between music-title">
        <h1 className="page-title">Фонотека</h1>
        <div className="ui-line">
          {!!todo.length && <Button variant="link" disabled={busy} onClick={() => checkTags([])}>
            <Tags size={16} />Проверить метки · {todo.length}
          </Button>}
          <Button variant="primary" disabled={loading} onClick={() => { preview.close(); setAdding(true); }}><Plus size={16} />Добавить</Button>
        </div>
      </div>
      <MusicFilters filters={filters} search={search} onSearch={() => setPage(0)} onOpen={preview.close}
        onApply={(value) => { setFilters(value); setPage(0); }} />
      {selecting && <div className="audio-batch">
        <Button disabled={!filtered.length || busy} onClick={() => setSelected(filtered.map((t) => t.id))}>Выбрать все ({filtered.length})</Button>
        {!!selected.length && <>
          <Button variant="link" disabled={busy} onClick={() => setSelected([])}>Снять выбор ({selected.length})</Button>
          <Button variant="primary" disabled={busy} onClick={() => edit(chosen)}>Разметить</Button>
          {!!campaigns.length && <Select ariaLabel="Нейросеть для разметки" value={campaignId} onChange={setCampaignId}
            options={[{ value: "", label: "ИИ по умолчанию" }, ...campaigns.map((c) => ({ value: c.id, label: c.name }))]} />}
          <Button disabled={busy || !unchecked.length} onClick={suggest}><Sparkles size={16} />Предложить метки</Button>
        </>}
        <Button variant="link" disabled={busy} onClick={() => { setSelecting(false); setSelected([]); }}>Готово</Button>
      </div>}
    </>}
    {busy && <small role="status">Обработка…</small>}
    {status && <small role="status">{status}</small>}
    {error && !deleting && <ErrorMessage>{error}</ErrorMessage>}
      {!loading && <UploadTracks open={adding} tracks={tracks} onClose={() => setAdding(false)} onUpload={add} />}
    {!skipped && <>
      {!loading && !!tracks.length && <Segments label="Откуда трек" value={source} onChange={(v) => { setSource(v); setPage(0); }}
        options={{ "": "Все", ...Object.fromEntries((Object.keys(sources) as Source[])
          .map((key) => [key, `${sources[key]} · ${tracks.filter((t) => t.source === key).length}`])) as Record<Source, string> }} />}
      {loading ? <Loading>Загружаем треки…</Loading> : <TrackList tracks={pageItems} search={search} offset={currentPage * pageSize}
        heading={<>{search.text.trim() || Object.values(filters).some(Boolean) ? "Результаты" : "Все треки"} <small>· {filtered.length}</small></>}
        tools={!!tracks.length && <>
          <Segments label="Вид трека" options={kinds} value={kind} onChange={(v) => { setKind(v); setPage(0); }} />
          {!selecting && !!filtered.length && <Button variant="link" className="select-tracks"
            onClick={() => setSelecting(true)}>Выбрать несколько</Button>}
        </>}
        empty={tracks.length ? <EmptyState action={<Button onClick={() => { search.setText(""); setKind(""); setSource(""); setFilters({}); setPage(0); }}>Сбросить поиск</Button>}>
          Ничего не нашли. Попробуйте другую сцену.
        </EmptyState> : <EmptyState>Добавьте первый трек или перетащите файлы сюда.</EmptyState>}>
        {row}
      </TrackList>}
      {pages > 1 && <div className="ui-between">
        <Button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Назад</Button>
        {currentPage + 1} из {pages}
        <Button disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>Дальше</Button>
      </div>}
      {hidden > 0 && <Button variant="link" disabled={busy} onClick={() => perform(async () => {
        setTracks(await audioApi.restore());
        setHidden(0);
      })}>Вернуть треки комплекта ({hidden})</Button>}
    </>}
    {preview.bar}
    {editing && <TrackEditor tracks={editing} campaigns={campaigns} onClose={() => setEditing(undefined)} onSave={(updated) => {
      if (review) preview.close();
      update(updated);
      setEditing(undefined);
      setError("");
      setStatus("");
    }} />}
    {info && <Modal title={info.track.title} onClose={() => setInfo(undefined)} className="audio-modal">
      {info.links ? <TrackLinks track={info.track} campaigns={campaigns} /> : <TrackSource track={info.track} />}
    </Modal>}
    {deleting && <Modal title={isBundle ? "Скрыть трек?" : "Удалить трек?"} onClose={() => setDeleting(undefined)}>
      {isBundle ? <p>«{deleting.title}» будет скрыт. Вернуть треки комплекта можно в фонотеке.</p> :
        <p>{deleting.source === "youtube" ? "Ссылка" : "Файл"} «{deleting.title}» и связи со всеми кампаниями будут удалены.</p>}
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <div className="modal-actions">
        <Button autoFocus variant="link" onClick={() => setDeleting(undefined)}>Отмена</Button>
        <Button disabled={busy} className="ui-danger" onClick={() => remove(deleting)}>{isBundle ? "Скрыть" : "Удалить"}</Button>
      </div>
    </Modal>}
  </main>;
}
