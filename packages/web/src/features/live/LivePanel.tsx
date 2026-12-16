import { memo, useState, type Dispatch, type SetStateAction } from "react";
import { BookOpen, Trash2 } from "lucide-react";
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

export const Transcript = memo(function Transcript({ sessionId, lines, setLines, documents, stop }: {
  sessionId: string; lines: Utterance[]; setLines: Dispatch<SetStateAction<Utterance[]>>;
  documents: Document[]; stop: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const characters = [...new Set(documents.filter((d) => d.type === "pc" || d.type === "npc").map((d) => d.title.slice(0, 120)))];

  async function edit(id?: string, speaker?: string | null) {
    if (!id && !window.confirm("Остановить микрофоны и удалить всю расшифровку сессии? Записи журнала останутся.")) return;
    setBusy(true);
    setError("");
    try {
      if (!id) {
        stop();
        await liveApi.clear(sessionId);
        setLines([]);
      } else if (speaker === undefined) {
        await liveApi.remove(sessionId, id);
        setLines((prev) => prev.filter((line) => line.id !== id));
      } else {
        await liveApi.speaker(sessionId, id, speaker);
        setLines((prev) => prev.map((line) => line.id === id ? { ...line, speaker } : line));
      }
    } catch {
      setError("Не удалось изменить расшифровку. Повторите попытку.");
    } finally { setBusy(false); }
  }

  return <>
    <button type="button" className="btn-ghost" disabled={busy || !lines.length} onClick={() => void edit()}>Удалить расшифровку</button>
    {error && <span role="alert">{error}</span>}
    {!lines.length && <span className="muted">Реплик пока нет.</span>}
    {lines.slice().reverse().map((line) => {
      const time = new Date(line.startedAt).toLocaleTimeString("ru-RU");
      const source = roles[line.source];
      return (
        <article className={line.relevant === false ? "live-line muted" : "live-line"} key={line.id}>
          <div className="live-row">
            <time dateTime={line.startedAt}>{time}</time>
            <select disabled={busy} aria-label={`Кто говорит в ${time} · ${source}`} value={line.speaker ?? ""}
              onChange={(e) => void edit(line.id, e.target.value || null)}>
              <option value="">{source}</option>
              {line.speaker && !characters.includes(line.speaker) && <option>{line.speaker}</option>}
              {characters.map((name) => <option key={name}>{name}</option>)}
            </select>
            <button type="button" className="btn-ghost" disabled={busy} aria-label={`Удалить реплику в ${time} · ${source}`} onClick={() => void edit(line.id)}><Trash2 size={14} /></button>
          </div>
          {line.text}
        </article>
      );
    })}
  </>;
});
