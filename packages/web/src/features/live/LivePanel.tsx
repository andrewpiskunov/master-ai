import { memo, useState, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { BookOpen, ChevronDown, Pencil, Sparkles, Trash2, X } from "lucide-react";
import type { ActiveSystem, Document, LiveHint, Utterance } from "@master-ai/shared";
import { HintCheck } from "../play/HintCheck.js";
import { liveApi } from "../../api/live.js";
import { systemsApi } from "../../api/systems.js";
import { Button, IconButton, Switch } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import { reviewApi, type Page } from "./TranscriptReviewApi.js";
import { roles } from "./capture/devices.js";

export type AddNote = (text: string, logTitle?: string) => Promise<boolean>;

function HintCard({ hint, systemId, system, actor, addNote, hide, latest }: {
  latest: boolean;
  system?: ActiveSystem; actor?: Document;
  hint: LiveHint; systemId?: string | null; addNote?: AddNote; hide: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [rule, setRule] = useState("");
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [fact, setFact] = useState<string>();
  const [recorded, setRecorded] = useState("");

  async function viewRule() {
    if (!hint.rule || !systemId) return;
    if (rule) { setRule(""); return; }
    setBusy(true);
    setMessage("");
    try {
      const section = await systemsApi.rule(systemId, hint.rule.id);
      setSource([section.bookTitle, section.path.join(" → ")].filter(Boolean).join(" · "));
      setRule(section.text);
    } catch { setMessage("Раздел не открылся. Повторите попытку."); }
    finally { setBusy(false); }
  }

  async function save(journal: boolean) {
    if (!addNote || busy) return;
    const text = journal ? (fact ?? hint.title).trim() : [hint.title, hint.check, ...hint.outcomes.map((o) => `**${o.name}** — ${o.text}`)].filter(Boolean).join("\n\n");
    if (journal && (!text || text.length > 160 || recorded)) return;
    setBusy(true);
    const ok = await addNote(text, journal ? text : undefined);
    if (journal && ok) { setRecorded(text); setFact(undefined); }
    setMessage(ok ? (journal ? "Добавлено в журнал" : "Добавлено в чат") : "Не удалось записать. Повторите попытку, когда чат свободен.");
    setBusy(false);
  }

  return (
    <article className="live-hint ui-panel">
      {!latest && <Button variant="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <ChevronDown size={16} />{hint.title}
      </Button>}
      <div className="ui-stack live-hint-body" hidden={!latest && !expanded}>
        <div className="ui-line live-hint-head">
          <Sparkles size={16} />Подсказка ИИ
          <Button variant="link" disabled={busy || !addNote} onClick={() => void save(false)}>В чат</Button>
          {fact === undefined && !recorded && hint.outcomes.length < 2 &&
            <Button variant="link" disabled={busy || !addNote} onClick={() => void save(true)}>В журнал</Button>}
          <IconButton label="Скрыть" onClick={hide}><X size={16} /></IconButton>
        </div>
        <HintCheck hint={hint} system={system} actor={actor} disabled={busy || !!recorded || !addNote}
          choose={(text) => { setMessage(""); setFact(text); }}>
          {hint.check && <p>{hint.title}</p>}
          {hint.rule && <Button variant="link" onClick={viewRule} aria-expanded={!!rule} disabled={busy || !systemId}>
            <BookOpen size={16} />{system && system.definition.meta.name + " · "}{hint.rule.title}{hint.rule.page != null && ` · с. ${hint.rule.page}`}
          </Button>}
          {rule && <div className="live-rule"><strong>{source}</strong><p>{rule}</p></div>}
          {hint.rule === null && <small className="muted">Раздел правил не найден</small>}
        </HintCheck>
        {fact !== undefined && <form className="live-stack" onSubmit={(e) => { e.preventDefault(); void save(true); }}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); if (!busy) setFact(undefined); } }}>
          <input aria-label="Факт для журнала" autoFocus value={fact} disabled={busy} onChange={(e) => setFact(e.target.value)} />
          {fact.trim().length > 160 && <small role="alert">Сократите запись до 160 знаков. Сейчас {fact.trim().length}.</small>}
          <div className="live-row">
            <Button type="submit" disabled={busy || !fact.trim() || fact.trim().length > 160}>В журнал</Button>
            <Button variant="link" disabled={busy} onClick={() => setFact(undefined)}>Отмена</Button>
          </div>
        </form>}
        {recorded && <strong>{recorded}</strong>}
        {message && <small role="status">{message}</small>}
      </div>
    </article>
  );
}

export function Hints({ hints, systemId, system, documents, addNote, hide }: {
  system?: ActiveSystem; documents?: Document[];
  hints: LiveHint[]; systemId?: string | null; addNote?: AddNote; hide: (id: string) => void;
}) {
  if (!hints.length) return <p className="muted">Подсказки появятся в ключевые моменты игры.</p>;
  // Новые подсказки приходят первыми. При скрытии убираем и повторы, чтобы старый вариант не всплыл снова.
  const groups = new Map<string, { hint: LiveHint; ids: string[] }>();
  for (const hint of hints) {
    const key = JSON.stringify([hint.title, hint.check || hint.checkId]);
    const group = groups.get(key);
    if (group) group.ids.push(hint.id);
    else groups.set(key, { hint, ids: [hint.id] });
  }
  return [...groups.values()].reverse().map(({ hint, ids }) =>
    <HintCard latest={hint === hints[0]} key={hint.id} hint={hint} systemId={systemId} system={system}
      actor={documents?.find((d) => d.id === hint.characterId)} addNote={addNote} hide={() => ids.forEach((id) => hide(id))} />);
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
      <Button type="submit" disabled={busy || !text.trim()}>Сохранить</Button>
      <Button variant="link" disabled={busy} onClick={cancel}>Отмена</Button>
    </div>
  </form>;
}

export const Transcript = memo(function Transcript({ sessionId, lines, setLines, documents, clear }: {
  sessionId: string; lines: Utterance[]; setLines: Dispatch<SetStateAction<Utterance[]>>;
  documents: Document[]; clear: (scene: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [archive, setArchive] = useState<Page>();
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const shown = archive?.lines ?? lines;
  async function earlier() {
    const first = shown[0];
    if (!first || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const page = await reviewApi.page(sessionId, {}, { direction: "before", at: first.startedAt, cursorId: first.id }, controller.signal);
      setArchive(page);
    } catch { setError("Не удалось загрузить реплики. Повторите попытку."); }
    finally { setBusy(false); }
  }
  const [editing, setEditing] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [scene, setScene] = useState(false);
  const [error, setError] = useState("");
  // Пока мастер редактирует, реплика может выйти за пределы последних 200 или оказаться эхом.
  const hasEditor = !!editing && shown.some((line) => line.id === editing);
  const disabled = busy || hasEditor || confirm;
  const characters = [...new Set(documents.filter((d) => d.type === "pc" || d.type === "npc").map((d) => d.title.slice(0, 120)))];

  async function edit(id?: string, patch?: Partial<Pick<Utterance, "speaker" | "text" | "relevant">>) {
    setBusy(true);
    setError("");
    try {
      if (!id) {
        await clear(scene);
        setArchive(undefined);
        setConfirm(false);
        setScene(false);
      } else if (!patch) {
        await liveApi.remove(sessionId, id);
        setArchive((page) => page && { ...page, lines: page.lines.filter((line) => line.id !== id) });
        setLines((prev) => prev.filter((line) => line.id !== id));
      } else {
        const updated = await liveApi.edit(sessionId, id, patch);
        setArchive((page) => page && { ...page, lines: page.lines.map((line) => line.id === id ? updated : line) });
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
      <div className="ui-between">Очистить и сводку сцены<Switch label="Очистить и сводку сцены" checked={scene} disabled={busy} onChange={setScene} /></div>
      <div className="live-row">
        <Button className="ui-danger" disabled={busy} onClick={() => void edit()}>Удалить все реплики</Button>
        <Button variant="link" disabled={busy} onClick={() => setConfirm(false)}>Отмена</Button>
      </div>
    </div> : <button type="button" className="btn-ghost" disabled={disabled}
      onClick={() => { setScene(false); setConfirm(true); }}>Удалить расшифровку</button>}
    {error && <span role="alert">{error}</span>}
    {archive && <Button variant="link" disabled={disabled} onClick={() => setArchive(undefined)}>К последним репликам</Button>}
    {!shown.length && <span className="muted">{archive ? "Начало расшифровки" : "Реплик пока нет."}</span>}
    {shown.slice().reverse().map((line) => {
      const time = new Date(line.startedAt).toLocaleTimeString("ru-RU");
      const source = roles[line.source];
      return (
        <article className={line.missed || line.relevant === false ? "live-line muted" : "live-line"} key={line.id}>
          <div className="live-row">
            <time dateTime={line.startedAt}>{time}</time>
            <Select disabled={disabled} ariaLabel={`Кто говорит в ${time} · ${source}`} value={line.speaker ?? ""}
              onChange={(value) => void edit(line.id, { speaker: value || null })}
              options={[{ value: "", label: source }, ...[...new Set([line.speaker, ...characters])].flatMap((name) =>
                name ? [{ value: name, label: name }] : [])]} />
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
    {(archive ? archive.earlier : lines.length >= 200) && <Button variant="link" disabled={disabled} onClick={earlier}>Раньше</Button>}
  </>;
});
