import { useState } from "react";
import {
  AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES, AudioBatchSchema, AudioTagsSchema, type AudioTrack, type Campaign,
} from "@master-ai/shared";
import { Modal } from "../../ui/Modal.js";
import { audioApi } from "../../api/audio.js";
import { audioError, kindNames } from "./track-info.js";
import { TrackLinks } from "./TrackLinks.js";

const groups = [
  ["scenes", "Сцены", AUDIO_SCENES],
  ["moods", "Настроения", AUDIO_MOODS],
  ["genres", "Жанры мира", AUDIO_GENRES],
] as const;
type Change = "add" | "remove";

export function TrackEditor({ tracks, campaigns, onSave, onClose }: {
  campaigns: Campaign[];
  tracks: AudioTrack[]; onSave: (updated: AudioTrack[]) => void; onClose: () => void;
}) {
  const track = tracks.length === 1 ? tracks[0] : undefined;
  const [title, setTitle] = useState(track?.title ?? "");
  const [artist, setArtist] = useState(track?.artist ?? "");
  const [album, setAlbum] = useState(track?.album ?? "");
  const [kind, setKind] = useState(track?.kind ?? "music");
  const [energy, setEnergy] = useState(track ? String(track.tags.energy ?? "") : "keep");
  const [vocals, setVocals] = useState(track ? String(track.tags.vocals ?? "") : "keep");
  const [changes, setChanges] = useState<Record<string, Change | undefined>>(() => {
    const initial: Record<string, Change> = {};
    if (track) for (const [key] of groups) for (const tag of track.tags[key]) initial[tag] = "add";
    return initial;
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function toggle(tag: string) {
    const prev = changes[tag];
    setChanges({ ...changes, [tag]: !prev ? "add" : prev === "add" && !track ? "remove" : undefined });
  }

  function lists(mode: Change) {
    return Object.fromEntries(groups.map(([key, , dict]) => [key, Object.keys(dict).filter((tag) => changes[tag] === mode)]));
  }

  async function save() {
    const values = {
      energy: energy === "keep" ? undefined : energy ? Number(energy) : null,
      vocals: vocals === "keep" ? undefined : vocals ? vocals === "true" : null,
    };
    setSaving(true);
    try {
      if (track) {
        const parsed = AudioTagsSchema.safeParse({ ...lists("add"), ...values });
        if (!parsed.success) return setError("Можно выбрать до 6 сцен, до 6 настроений и до 4 жанров.");
        const changed = groups.some(([key]) => parsed.data[key].length !== track.tags[key].length ||
          track.tags[key].some((tag) => !changes[tag])) || values.energy !== track.tags.energy || values.vocals !== track.tags.vocals;
        onSave([await audioApi.patch(track.id, {
          title: title.trim(), artist: artist.trim() || null, album: album.trim() || null, kind,
          ...(changed ? { tags: parsed.data } : {}),
        })]);
      } else {
        const parsed = AudioBatchSchema.safeParse({
          ids: tracks.map((t) => t.id), add: lists("add"), remove: lists("remove"), ...values,
        });
        if (!parsed.success) return setError("Укажите изменения. За раз можно выбрать до 6 сцен, до 6 настроений и до 4 жанров.");
        onSave(await audioApi.batch(parsed.data));
      }
    } catch (e) {
      setError(audioError(e));
    } finally {
      setSaving(false);
    }
  }

  return <Modal title={track ? "Изменить трек" : `Разметить треки (${tracks.length})`} onClose={onClose} className="audio-modal">
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {track && <div className="audio-fields">
        <label>Название<input autoFocus required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Вид<select disabled={track.source === "youtube"} value={kind} onChange={(e) => setKind(e.target.value as AudioTrack["kind"])}>
          {Object.entries(kindNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>Исполнитель<input maxLength={300} value={artist} onChange={(e) => setArtist(e.target.value)} /></label>
        <label>Альбом<input maxLength={300} value={album} onChange={(e) => setAlbum(e.target.value)} /></label>
      </div>}
      {!track && <small className="muted">Одно нажатие добавит метку (+), второе уберёт (−), третье оставит без изменений.</small>}
      {groups.map(([key, label, dict]) => <fieldset key={key}>
        <legend>{label}</legend>
        <div className="audio-tools">
          {Object.entries(dict).map(([tag, name]) => <button type="button" className="btn-ghost" key={tag}
            aria-pressed={!!changes[tag]} data-change={changes[tag]} onClick={() => toggle(tag)}>
            {!track && (changes[tag] === "add" ? "+ " : changes[tag] === "remove" ? "− " : "")}{name}
          </button>)}
        </div>
      </fieldset>)}
      <div className="audio-fields">
        <label>Энергия<select value={energy} onChange={(e) => setEnergy(e.target.value)}>
          {!track && <option value="keep">Не менять</option>}
          <option value="">Не указана</option>
          {[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}
        </select></label>
        <label>Вокал<select value={vocals} onChange={(e) => setVocals(e.target.value)}>
          {!track && <option value="keep">Не менять</option>}
          <option value="">Не указан</option><option value="true">Есть</option><option value="false">Нет</option>
        </select></label>
      </div>
      <small className="muted">Изменённые метки будут подтверждены.</small>
      {track && <TrackLinks track={track} campaigns={campaigns} />}
      {error && <span role="alert">{error}</span>}
      <div className="modal-actions">
        <button disabled={saving || (!!track && !title.trim())}>Сохранить</button>
        <button type="button" className="btn-ghost" onClick={onClose}>Отмена</button>
      </div>
    </form>
  </Modal>;
}
