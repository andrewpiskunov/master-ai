import { useEffect, useRef, useState } from "react";
import { AudioLines } from "lucide-react";
import type { AudioTrack } from "@master-ai/shared";
import { Modal } from "../../ui/Modal.js";
import { SoundLayer } from "./sound-layer.js";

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

export function Sounds({ tracks, sounds }: { tracks: AudioTrack[]; sounds: ReturnType<typeof useSounds> }) {
  const { layer, active, volume, setVolume, error, setError, open, setOpen } = sounds;
  const available = tracks.filter((t) => t.kind !== "music" && t.source !== "youtube");
  return <>
    <button className="btn-ghost" onClick={() => setOpen(true)}>
      <AudioLines size={16} /> Звуки{active.length ? ` (${active.length})` : ""}
    </button>
    {!open && error && <span role="alert">{error}</span>}
    {open && <Modal title="Звуки" className="audio-modal" onClose={() => setOpen(false)}>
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
      {!available.length && <p className="muted">Добавьте фон или эффект на странице «Музыка».</p>}
      <div className="audio-options">
        {(["ambient", "effect"] as const).map((kind) => {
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
