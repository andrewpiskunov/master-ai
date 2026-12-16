import { useState } from "react";
import {
  AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES, AudioBatchSchema, AudioTagsSchema, type AudioTrack, type Campaign,
} from "@master-ai/shared";
import { Button, ErrorMessage, Segments } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import { Modal } from "../../ui/Modal.js";
import { audioApi } from "../../api/audio.js";
import { audioError, kindNames } from "./track-info.js";
import { TrackLinks, TrackSource } from "./TrackLinks.js";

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
          ...(changed ? { tags: parsed.data } : {}), tagsConfirmed: true,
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
    <form className="ui-stack track-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {track && <div className="audio-fields">
        <label>Название<input autoFocus required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Исполнитель<input maxLength={300} value={artist} onChange={(e) => setArtist(e.target.value)} /></label>
        <label>Альбом<input maxLength={300} value={album} onChange={(e) => setAlbum(e.target.value)} /></label>
        <div className="ui-col">Вид
          <Select ariaLabel="Вид" disabled={track.source === "youtube"} value={kind}
            onChange={(v) => setKind(v as AudioTrack["kind"])}
            options={Object.entries(kindNames).map(([value, label]) => ({ value, label }))} />
        </div>
      </div>}
      {!track && <small>Нажмите один раз, чтобы добавить метку (+), второй — убрать (−), третий — оставить без изменений.</small>}
      {groups.map(([key, label, dict]) => <div key={key} role="group" aria-label={label} className="ui-col">
        <h3>{label}</h3>
        <div className="audio-chips">
          {Object.entries(dict).map(([tag, name]) => <Button variant="link" key={tag}
            aria-pressed={!!changes[tag]} data-change={changes[tag]} onClick={() => toggle(tag)}>
            {!track && (changes[tag] === "add" ? "+ " : changes[tag] === "remove" ? "− " : "")}{name}
          </Button>)}
        </div>
      </div>)}
      <div className="audio-fields">
        <div className="ui-col">Энергия
          <Segments label="Энергия" value={energy} onChange={setEnergy}
            options={{ 1: "1", 2: "2", 3: "3", 4: "4", 5: "5", "": "Нет оценки", ...(!track && { keep: "Не менять" }) }} />
        </div>
        <div className="ui-col">Вокал
          <Select ariaLabel="Вокал" value={vocals} onChange={setVocals} options={[
            ...(!track ? [{ value: "keep", label: "Не менять" }] : []),
            { value: "", label: "Не указан" }, { value: "true", label: "Есть" }, { value: "false", label: "Нет" },
          ]} />
        </div>
      </div>
      {track && <>
        <TrackLinks track={track} campaigns={campaigns} />
        <TrackSource track={track} />
      </>}
      {!track?.tagsConfirmed && <small>При сохранении метки будут подтверждены.</small>}
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <div className="modal-actions">
        <Button variant="link" onClick={onClose}>Отмена</Button>
        <Button variant="primary" type="submit" disabled={saving || (!!track && !title.trim())}>{saving ? "Сохраняем…" : "Сохранить"}</Button>
      </div>
    </form>
  </Modal>;
}
