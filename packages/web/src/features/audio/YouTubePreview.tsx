import { useEffect, useRef } from "react";
import { YouTubeDeck } from "./youtube.js";

export function YouTubePreview({ id, onError }: { id: string; onError: (message: string) => void }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const video = new YouTubeDeck(container.current!, { error: onError });
    void video.start(id);
    return () => video.destroy();
  }, [id, onError]);
  return <div ref={container} className="audio-video" />;
}
