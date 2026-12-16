import { useEffect, useState } from "react";
import { BookOpen, Mic, X } from "lucide-react";
import type { Utterance } from "@master-ai/shared";
import { Button, IconButton } from "../../ui/Controls.js";
import { roles } from "./capture/devices.js";
import type { AddNote } from "./LivePanel.js";

// Одна сменяемая строка за пределами истории. Начатую правку удерживаем,
// даже если за столом уже произнесли следующую фразу.
export function RecentSpeech({ line, hidden, busy, ask, add }: {
  line?: Utterance; hidden: boolean; busy: boolean; ask(): void; add: AddNote;
}) {
  const [draft, setDraft] = useState<{ id: string; text: string }>();
  const [dismissed, setDismissed] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!line) return;
    const timeout = setTimeout(() => setDismissed(line.id), 20_000);
    return () => clearTimeout(timeout);
  }, [line?.id]);

  if (hidden) return null;
  if (draft) return <form className="table-actions ui-panel" onSubmit={async (event) => {
    event.preventDefault();
    const text = draft.text.trim();
    if (saving || !text) return;
    setSaving(true);
    setError(false);
    try {
      if (await add(text, text)) {
        setDismissed(draft.id);
        setDraft(undefined);
      } else setError(true);
    } finally { setSaving(false); }
  }}>
    <label>Факт из речи
      <input value={draft.text} disabled={saving} maxLength={160} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
    </label>
    <div className="live-row">
      <Button type="submit" variant="primary" disabled={saving || !draft.text.trim()}>Сохранить факт</Button>
      <Button variant="link" disabled={saving} onClick={() => { setError(false); setDraft(undefined); }}>Отмена</Button>
    </div>
    {error && <small role="alert">Не удалось записать событие. Повторите попытку.</small>}
  </form>;

  if (!line || line.id === dismissed) return null;
  return <section className="live-heard" aria-label="Последняя реплика">
    <span className="live-heard-text"><Mic size={13} /> <b>{line.speaker || roles[line.source]}</b> · {line.text}</span>
    <div className="ui-line">
      <Button variant="link" onClick={ask} disabled={busy}>{busy ? "Идёт разбор…" : "Разобрать сейчас"}</Button>
      <IconButton label="Записать реплику в журнал" onClick={() => setDraft({ id: line.id, text: line.text.slice(0, 160) })}>
        <BookOpen size={15} />
      </IconButton>
      <IconButton label="Скрыть реплику" onClick={() => setDismissed(line.id)}><X size={14} /></IconButton>
    </div>
  </section>;
}
