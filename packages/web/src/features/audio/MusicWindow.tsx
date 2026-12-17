import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Button } from "../../ui/Controls.js";
import { connectPlayerWindow } from "./youtube-window.js";
import "./audio.css";
import "./MusicWindow.css";

// Отдельное окно плеера YouTube. Управление остаётся в окне игры.
export function MusicWindow() {
  const { windowId = "" } = useParams<{ windowId: string }>();
  const container = useRef<HTMLDivElement>(null);
  const connection = useRef<ReturnType<typeof connectPlayerWindow>>();
  const [state, setState] = useState<"waiting" | "playing" | "blocked" | "invalid">("waiting");
  useEffect(() => {
    document.title = "Музыка · YouTube";
    connection.current = connectPlayerWindow(windowId, container.current!, setState);
    if (!connection.current) setState("invalid");
    return () => connection.current?.disconnect();
  }, [windowId]);
  return <main className="music-window">
    <div ref={container} className="audio-video" hidden={state === "waiting" || state === "invalid"} />
    {state === "waiting" && <p>Здесь играет YouTube. Трек, громкость и пауза остаются в окне игры. Это окно можно отодвинуть или свернуть.</p>}
    {state === "invalid" && <p role="alert">Откройте это окно из игры кнопкой «В отдельное окно».</p>}
    {state === "blocked" && <div className="music-window-allow">
      <Button variant="primary" onClick={() => connection.current?.play()}>Включить звук</Button>
      <small>Браузер просит один щелчок. Следующие треки включатся сами.</small>
    </div>}
  </main>;
}
