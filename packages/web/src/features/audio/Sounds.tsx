import { useEffect, useMemo, useRef, useState } from "react";
import { AudioLines } from "lucide-react";
import type { AudioTrack } from "@master-ai/shared";
import { Modal } from "../../ui/Modal.js";
import { SoundLayer } from "./sound-layer.js";
import { AudioSearch, SearchHeading, useAudioSearch } from "./AudioSearch.js";
import { kindNames } from "./track-info.js";

const volumeKey = "master-ai.sounds.volume";

export function useSounds() {
  const layer = useRef<SoundLayer>();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [volume, setVolume] = useState(() => {
    const value = Number(localStorage.getItem(volumeKey) ?? "0.5");
    return value >= 0 && value <= 1 ? value : 0.5;
  });

  useEffect(() => {
    const sounds = new SoundLayer(volume, setActive, setError);
    layer.current = sounds;
    return () => sounds.destroy();
  }, []);

  return { layer, active, volume, setVolume, error, setError, open, setOpen };
}

export function Sounds({ tracks, sounds, campaignId, onMusic }: {
  tracks: AudioTrack[]; sounds: ReturnType<typeof useSounds>; campaignId: string; onMusic: (track: AudioTrack) => void;
}) {
  const { layer, active, volume, setVolume, error, setError, open, setOpen } = sounds;
  const available = useMemo(() => tracks.filter((t) => t.kind !== "music" && t.source !== "youtube"), [tracks]);
  const search = useAudioSearch(tracks, { campaignId, active: open });
  return <>
    <button className="btn-ghost" onClick={() => setOpen(true)}>
      <AudioLines size={16} /> Звуки{active.length ? ` (${active.length})` : ""}
    </button>
    {!open && error && <span role="alert">{error}</span>}
    {open && <Modal title="Звуки" className="audio-modal" onClose={() => setOpen(false)}>
      <AudioSearch search={search} label="Поиск звука" autoFocus />
      <div className="audio-tools">
        <label>Громкость звуков
          <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => {
            const value = e.target.valueAsNumber;
            layer.current?.setVolume(value);
            setVolume(value);
            localStorage.setItem(volumeKey, String(value));
          }} />
        </label>
        <button className="btn-ghost" disabled={!active.length} onClick={() => {
          layer.current?.stopAll();
          setError("");
        }}>Выключить все звуки</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!available.length && !search.text.trim() && <p className="muted">Добавьте фон или эффект на странице «Музыка».</p>}
      <div className="audio-options">
        {search.text.trim() ? search.items.map((track) => <div key={track.id}>
          <SearchHeading search={search} id={track.id} />
          <button className="btn-ghost" aria-pressed={track.kind === "ambient" ? active.includes(track.id) : undefined}
            onClick={() => track.kind === "music" ? onMusic(track) : layer.current?.toggle(track)}>{track.title} · {kindNames[track.kind]}</button>
          <small>{search.reasons.get(track.id)}</small>
        </div>) : (["ambient", "effect"] as const).map((kind) => {
          const items = available.filter((t) => t.kind === kind);
          return items.length > 0 && <fieldset key={kind}>
            <legend>{kind === "ambient" ? "Фон · до трёх одновременно" : "Эффекты · один раз"}</legend>
            <div className="audio-tools">
              {items.map((track) => <button key={track.id} className="btn-ghost"
                aria-pressed={kind === "ambient" ? active.includes(track.id) : undefined}
                onClick={() => layer.current?.toggle(track)}>{track.title}</button>)}
            </div>
          </fieldset>;
        })}
      </div>
      <div className="modal-actions"><button onClick={() => setOpen(false)}>Закрыть</button></div>
    </Modal>}
  </>;
}
