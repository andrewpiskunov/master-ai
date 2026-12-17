import { useEffect, useRef, useState } from "react";
import type { Voice } from "../live/useVoice.js";
import type { Suggestions } from "./useSuggestions.js";

// Мастер разрешил рисовать без нажатия. Генерация платная, поэтому берём только кадры, появившиеся
// после разрешения, и ждём конца описания вместе с ещё не распознанным хвостом. Частоту ограничивает сервер.
export function useAutoImages(suggestions: Suggestions | undefined, voice: Voice, hidden: boolean) {
  const allowed = !!voice.settings?.autoImages && !hidden;
  const seen = useRef<Set<string>>();
  const [ready, setReady] = useState<string[]>([]);
  const items = suggestions?.items;
  useEffect(() => {
    if (!items || !suggestions?.loaded || !voice.settings) return;
    const images = items.filter((item) => item.data.kind === "image");
    const fresh = seen.current && images.filter((item) => !seen.current!.has(item.id));
    seen.current = new Set(images.map((item) => item.id));
    if (allowed && fresh?.length) setReady((prev) => [...prev, ...fresh.map((item) => item.id)]);
  }, [items, suggestions?.loaded, voice.settings, allowed]);

  const next = allowed ? items?.find((item) => ready.includes(item.id) && item.status === "new" && !item.result.image &&
    !suggestions!.held(item.id)) : undefined;
  const text = next?.data.kind === "image" ? next.data.text : undefined;
  useEffect(() => {
    if (!suggestions) return;
    suggestions.setWaiting(next?.id);
    if (!next || voice.sending || voice.retrying) return;
    function afterPause() {
      if (voice.speaking) timeout = setTimeout(afterPause, 850);
      else void suggestions!.accept(next!.id, { automatic: true });
    }
    let timeout = setTimeout(afterPause, 850);
    return () => clearTimeout(timeout);
  // Новая часть описания меняет текст и начинает ожидание заново.
  }, [next?.id, text, voice.sending, voice.retrying]);
}
