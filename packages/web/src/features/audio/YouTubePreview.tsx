import { useEffect, useRef } from "react";
import { YouTubeDeck } from "./youtube.js";

export function YouTubePreview({ id, onError, onEnded }: { id: string; onEnded?: () => void; onError: (message: string) => void }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const video = new YouTubeDeck(container.current!, { error: onError, ended: onEnded });
    void video.start(id);
    // Окно поверх видео закрывает официальный плеер, поэтому прекращаем прослушивание.
    function onFocus(e: FocusEvent) {
      const dialog = e.target instanceof Element && e.target.closest('[aria-modal="true"]');
      if (dialog && !dialog.contains(container.current)) onEnded?.();
    }
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("focusin", onFocus);
      video.destroy();
    };
  }, [id, onError, onEnded]);
  return <div ref={container} className="audio-video" />;
}
