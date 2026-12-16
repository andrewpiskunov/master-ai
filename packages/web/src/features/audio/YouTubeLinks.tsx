import { useState } from "react";
import type { AudioTrack } from "@master-ai/shared";
import { Button, ErrorMessage } from "../../ui/Controls.js";
import { audioApi } from "../../api/audio.js";
import { audioError } from "./track-info.js";

export function YouTubeLinks({ onAdd }: { onAdd: (track: AudioTrack) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [errors, setErrors] = useState<string[]>([]);

  async function add() {
    const urls = text.split("\n").map((line) => line.trim()).filter(Boolean);
    const failed: string[] = [];
    const messages: string[] = [];
    let added = 0, duplicates = 0, missing = 0;
    setBusy(true);
    setErrors([]);
    for (const url of urls) {
      setStatus(`Обработано ${added + duplicates + failed.length} из ${urls.length}`);
      try {
        const result = await audioApi.youtube(url);
        if (result.created) {
          onAdd(result.track);
          added++;
          if (result.needsTitle) missing++;
        } else duplicates++;
      } catch (e) {
        failed.push(url);
        messages.push(audioError(e));
      }
    }
    setErrors([...new Set(messages)]);
    setText(failed.join("\n"));
    setStatus(`Добавлено — ${added}. Уже в фонотеке — ${duplicates}.` +
      (missing ? " Название получить не удалось. Откройте «Изменить» в меню трека «YouTube» и впишите его сами." : ""));
    setBusy(false);
  }

  return <div className="ui-stack">
    <label>Ссылки на видео, по одной в строке
      <textarea rows={3} placeholder="https://youtu.be/…" value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
    </label>
    <div className="ui-between">
      <small>Нужен интернет. Возможна реклама.</small>
      <Button variant="primary" disabled={busy || !text.trim()} onClick={add}>Добавить</Button>
    </div>
    {status && <span role="status">{status}</span>}
    {errors.map((error) => <ErrorMessage key={error}>{error}</ErrorMessage>)}
  </div>;
}
