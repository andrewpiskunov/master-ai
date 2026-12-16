import { useEffect, useRef, useState, type RefObject } from "react";
import type { MusicPlayer } from "./music-player.js";
import { musicScene } from "./music-scene.js";
import type { SoundLayer } from "./sound-layer.js";

const key = "master-ai.music.quietOnSpeech";

export function QuietControls({ player, layer }: {
  player: RefObject<MusicPlayer | undefined>; layer: RefObject<SoundLayer | undefined>;
}) {
  const [manual, setManual] = useState(false);
  const [enabled, setEnabled] = useState(() => localStorage.getItem(key) === "true");
  const [speech, setSpeech] = useState(false);
  const level = useRef(1);
  const automatic = enabled && speech;
  const quiet = manual || automatic;

  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || e.defaultPrevented ||
        (e.code !== "KeyM" && e.key.toLowerCase() !== "m")) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable], [role=textbox]")) return;
      e.preventDefault();
      setManual((active) => !active);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let active = false;
    const disconnect = musicScene.connectSpeech((speaking) => {
      if (active === speaking) return;
      active = speaking;
      clearTimeout(timer);
      if (speaking) setSpeech(true);
      else timer = setTimeout(() => setSpeech(false), 2000);
    });
    return () => { disconnect(); clearTimeout(timer); };
  }, []);

  useEffect(() => {
    const target = quiet ? 0.25 : 1;
    const from = level.current;
    if (from === target) return;
    const start = Date.now();
    const timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - start) / (quiet ? 300 : 1500));
      level.current = from + (target - from) * t;
      player.current?.setDuck(level.current);
      layer.current?.setDuck(level.current);
      if (t === 1) clearInterval(timer);
    }, 25);
    return () => clearInterval(timer);
  }, [quiet, player, layer]);

  return <>
    <button className="btn-ghost" aria-pressed={manual} aria-keyshortcuts="Alt+M" title="Тише · Alt+M"
      onClick={() => setManual(!manual)}>Тише</button>
    <label className="audio-quiet">
      <input type="checkbox" checked={enabled} onChange={(e) => {
        setEnabled(e.target.checked);
        localStorage.setItem(key, String(e.target.checked));
      }} />
      Тише, когда говорят
    </label>
    {quiet && <span className="muted" role="status">Тише · {manual && automatic ? "вручную и из-за речи" : manual ? "вручную" : "из-за речи"}</span>}
  </>;
}
