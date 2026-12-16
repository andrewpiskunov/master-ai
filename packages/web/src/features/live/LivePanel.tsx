import { memo, useState, type Dispatch, type SetStateAction } from "react";
import { BookOpen, Pencil, Trash2 } from "lucide-react";
import type { Document, LiveHint, Utterance } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { systemsApi } from "../../api/systems.js";
import { roles } from "./capture/microphones.js";

export type AddNote = (text: string, logTitle?: string) => Promise<boolean>;

function HintCard({ hint, systemId, addNote, hide }: {
  hint: LiveHint; systemId?: string | null; addNote?: AddNote; hide: () => void;
}) {
  const [rule, setRule] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function viewRule() {
    if (!hint.rule || !systemId) return;
    if (rule) { setRule(""); return; }
    setBusy(true);
    setMessage("");
    try {
      setRule((await systemsApi.rule(systemId, hint.rule.id)).text);
    } catch { setMessage("Раздел не открылся. Повторите попытку."); }
    finally { setBusy(false); }
  }

  async function save(journal: boolean) {
    if (!addNote) return;
    const text = journal ? hint.title : [hint.title, hint.check, ...hint.outcomes.map((o) => `**${o.name}** — ${o.text}`)].filter(Boolean).join("\n\n");
    setBusy(true);
    const ok = await addNote(text, journal ? hint.title : undefined);
    setMessage(ok ? (journal ? "Добавлено в журнал" : "Добавлено в чат") : "Не удалось записать. Повторите попытку, когда чат свободен.");
    setBusy(false);
  }

  return (
    <article className="live-hint live-stack">
      <strong>{hint.title}</strong>
      {hint.check && <div className="live-check">{hint.check}</div>}
      {hint.outcomes.map((outcome, i) => <div key={i}><b>{outcome.name}</b> — {outcome.text}</div>)}
      {hint.rule === null && <small className="muted">Раздел правил не найден</small>}
      {hint.rule && <button type="button" className="btn-ghost" onClick={viewRule} aria-expanded={!!rule} disabled={busy || !systemId}>
        <BookOpen size={14} /> {hint.rule.title}{hint.rule.page != null && ` · с. ${hint.rule.page}`}
      </button>}
      {rule && <div className="live-rule">{rule}</div>}
      <div className="live-row">
        <button type="button" className="btn-ghost" disabled={busy || !addNote} onClick={() => void save(false)}>В чат</button>
        <button type="button" className="btn-ghost" disabled={busy || !addNote} onClick={() => void save(true)}>В журнал</button>
        <button type="button" className="btn-ghost" onClick={hide}>Скрыть</button>
      </div>
      {message && <small role="status">{message}</small>}
    </article>
  );
}

export function Hints({ hints, systemId, addNote, hide }: {
  hints: LiveHint[]; systemId?: string | null; addNote?: AddNote; hide: (id: string) => void;
}) {
  return hints.length
    ? hints.map((hint) => <HintCard key={hint.id} hint={hint} systemId={systemId} addNote={addNote} hide={() => hide(hint.id)} />)
    : <p className="muted">Подсказки появятся в ключевые моменты игры.</p>;
}

function TextEditor({ initial, save, cancel, busy }: {
  initial: string; save: (text: string) => void; cancel: () => void; busy: boolean;
}) {
  const [text, setText] = useState(initial);
  return <form className="live-stack" onSubmit={(e) => {
    e.preventDefault();
    if (text.trim() && !busy) save(text.trim());
  }} onKeyDown={(e) => {
    if (e.key === "Escape") { e.stopPropagation(); if (!busy) cancel(); }
  }}>
    <input autoFocus aria-label="Текст реплики" value={text} required maxLength={4000} disabled={busy}
      onChange={(e) => setText(e.target.value)} />
    <small>Правка реплики не меняет готовые события журнала.</small>
    <div className="live-row">
      <button type="submit" disabled={busy || !text.trim()}>Сохранить</button>
      <button type="button" className="btn-ghost" disabled={busy} onClick={cancel}>Отмена</button>
    </div>
  </form>;
}

export const Transcript = memo(function Transcript({ sessionId, lines, setLines, documents, clear }: {
  sessionId: string; lines: Utterance[]; setLines: Dispatch<SetStateAction<Utterance[]>>;
  documents: Document[]; clear: (scene: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [scene, setScene] = useState(false);
  const [error, setError] = useState("");
  // Пока мастер редактирует, реплика может выйти за пределы последних 200 или оказаться эхом.
  const hasEditor = !!editing && lines.some((line) => line.id === editing);
  const disabled = busy || hasEditor || confirm;
  const characters = [...new Set(documents.filter((d) => d.type === "pc" || d.type === "npc").map((d) => d.title.slice(0, 120)))];

  async function edit(id?: string, patch?: Partial<Pick<Utterance, "speaker" | "text" | "relevant">>) {
    setBusy(true);
    setError("");
    try {
      if (!id) {
        await clear(scene);
        setConfirm(false);
        setScene(false);
      } else if (!patch) {
        await liveApi.remove(sessionId, id);
        setLines((prev) => prev.filter((line) => line.id !== id));
      } else {
        const updated = await liveApi.edit(sessionId, id, patch);
        setLines((prev) => prev.map((line) => line.id === id ? updated : line));
      }
      setEditing("");
    } catch {
      setError("Не удалось изменить расшифровку. Повторите попытку.");
    } finally { setBusy(false); }
  }

  return <>
    {confirm ? <div className="live-stack live-privacy">
      Остановить микрофоны и удалить всю расшифровку? Сводка сцены и события журнала останутся.
      <label><input type="checkbox" checked={scene} disabled={busy} onChange={(e) => setScene(e.target.checked)} /> Очистить и сводку сцены</label>
      <div className="live-row">
        <button type="button" disabled={busy} onClick={() => void edit()}>Удалить все реплики</button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>
      </div>
    </div> : <button type="button" className="btn-ghost" disabled={disabled}
      onClick={() => { setScene(false); setConfirm(true); }}>Удалить расшифровку</button>}
    {error && <span role="alert">{error}</span>}
    {!lines.length && <span className="muted">Реплик пока нет.</span>}
    {lines.slice().reverse().map((line) => {
      const time = new Date(line.startedAt).toLocaleTimeString("ru-RU");
      const source = roles[line.source];
      return (
        <article className={line.missed || line.relevant === false ? "live-line muted" : "live-line"} key={line.id}>
          <div className="live-row">
            <time dateTime={line.startedAt}>{time}</time>
            <select disabled={disabled} aria-label={`Кто говорит в ${time} · ${source}`} value={line.speaker ?? ""}
              onChange={(e) => void edit(line.id, { speaker: e.target.value || null })}>
              <option value="">{source}</option>
              {line.speaker && !characters.includes(line.speaker) && <option>{line.speaker}</option>}
              {characters.map((name) => <option key={name}>{name}</option>)}
            </select>
            <button type="button" className="btn-ghost" disabled={disabled} aria-label={`Изменить реплику в ${time} · ${source}`}
              onClick={() => { setEditing(line.id); setError(""); }}><Pencil size={14} /></button>
            <button type="button" className="btn-ghost" disabled={disabled} aria-label={`Удалить реплику в ${time} · ${source}`} onClick={() => void edit(line.id)}><Trash2 size={14} /></button>
          </div>
          {line.missed ? <div><small>Не анализировалось</small></div> : line.relevant === false && <div className="live-row">
            <small>Вне игры</small>
            <button type="button" className="btn-ghost" disabled={disabled} onClick={() => void edit(line.id, { relevant: true })}>Вернуть в игру</button>
          </div>}
          {editing === line.id ? <TextEditor initial={line.text} busy={busy} cancel={() => { setEditing(""); setError(""); }}
            save={(text) => void edit(line.id, { text })} /> : line.text}
        </article>
      );
    })}
  </>;
});
