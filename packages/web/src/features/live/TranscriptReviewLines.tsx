import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pencil, Trash2 } from "lucide-react";
import type { Utterance } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import { Modal } from "../../ui/Modal.js";
import { reviewApi, reviewError, type Cursor, type Filters, type JournalEntry, type Page } from "./TranscriptReviewApi.js";

export type View = { filters: Filters; cursor?: Cursor; event?: JournalEntry };
type Props = {
  sessionId: string; view: View; setView: (view: View) => void;
  selected: Utterance[]; setSelected: (lines: Utterance[]) => void;
  canRecord: boolean; addRecord: (event: JournalEntry) => void;
};
type Action = { kind: "edit" | "delete"; line: Utterance } | { kind: "record" | "clear" };

const time = (line: Utterance) => new Date(line.startedAt).toLocaleTimeString("ru-RU");
const source = (line: Utterance) => line.source === "gm" ? "Мастер" : "Игроки";
const speaker = (line: Utterance) => line.speaker || source(line);
const compare = (a: Utterance, b: Utterance) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id);

export function TranscriptReviewLines(props: Props) {
  const { sessionId, view, setView, selected, setSelected, canRecord } = props;
  const { filters, cursor, event } = view;
  const [page, setPage] = useState<Page>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<Action>();
  const list = useRef<HTMLDivElement>(null);
  const near = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      reviewApi.page(sessionId, filters, cursor, signal).then((next) => {
        if (signal.aborted) return;
        if (!next.lines.length && cursor) { setView({ filters, event }); return; }
        setPage(next);
        setLoading(false);
      }).catch((e) => {
        if (!signal.aborted) { setError(reviewError(e)); setLoading(false); }
      });
    }, filters.q && !cursor ? 220 : 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId, view, setView]);

  useLayoutEffect(() => {
    if (!page?.lines.length || !list.current || !event || cursor) return;
    const distance = (line: Utterance) => Math.abs(Date.parse(line.startedAt) - Date.parse(event.at));
    const nearest = page.lines.reduce((a, b) => distance(a) <= distance(b) ? a : b);
    const row = list.current.children[page.lines.indexOf(nearest)];
    list.current.scrollTop = row.getBoundingClientRect().top - list.current.getBoundingClientRect().top
      - Math.max(0, (list.current.clientHeight - row.clientHeight) / 2);
    near.current?.scrollIntoView?.({ block: "nearest" });
  }, [page]);

  function filter(changes: Filters) {
    setView({ filters: { ...filters, around: undefined, ...changes } });
  }

  function turn(direction: Cursor["direction"]) {
    const edge = direction === "before" ? page?.lines[0] : page?.lines.at(-1);
    if (edge) setView({ ...view, cursor: { direction, at: edge.startedAt, cursorId: edge.id } });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(selected.map((u) => `[${time(u)}] ${speaker(u)}: ${u.text}`).join("\n"));
      setNotice("Реплики скопированы.");
    } catch { setNotice("Не удалось скопировать. Разрешите браузеру доступ к буферу обмена."); }
  }

  const speakers = new Set(page?.speakers);
  if (filters.speaker) speakers.add(filters.speaker);
  return (
    <section className="panel review-lines" aria-label="Расшифровка">
      <div className="review-row">
        <h2>Расшифровка</h2>
        <button type="button" className="btn-ghost" disabled={!page?.speakers.length || loading} onClick={() => setAction({ kind: "clear" })}>
          Удалить расшифровку
        </button>
      </div>
      <div className="review-filters">
        <input type="search" aria-label="Поиск по расшифровке" placeholder="Найти фразу" value={filters.q ?? ""}
          maxLength={4000} onChange={(e) => filter({ q: e.target.value })} />
        <select aria-label="Кто говорит" value={filters.speaker ?? ""} onChange={(e) => filter({ speaker: e.target.value })}>
          <option value="">Все говорящие</option>
          {[...speakers].map((name) => <option key={name}>{name}</option>)}
        </select>
        <select aria-label="Отношение к игре" value={filters.relevance ?? ""} onChange={(e) => filter({ relevance: e.target.value })}>
          <option value="">Все реплики</option>
          <option value="game">Скрыть вне игры</option>
          <option value="outside">Вне игры</option>
        </select>
      </div>
      {event && !cursor && <div className="review-near" ref={near}>
        <strong>Реплики рядом</strong> · {new Date(event.at).toLocaleTimeString("ru-RU")} · {event.title}
      </div>}
      <div className="review-row">
        <button type="button" className="btn-ghost" disabled={loading || !page?.earlier} onClick={() => turn("before")}><ChevronLeft size={15} /> Раньше</button>
        <button type="button" className="btn-ghost" disabled={loading || !page?.later} onClick={() => turn("after")}>Позже <ChevronRight size={15} /></button>
        {(cursor || event || filters.q || filters.speaker || filters.relevance) &&
          <button type="button" className="btn-ghost" onClick={() => setView({ filters: {} })}>К последним репликам</button>}
      </div>
      {!!selected.length && <div className="review-actions review-row">
        <span>Выбрано · {selected.length}</span>
        <button type="button" className="btn-ghost" onClick={copy}>Скопировать со временем</button>
        <button type="button" disabled={!canRecord} onClick={() => setAction({ kind: "record" })}>Сделать запись журнала</button>
        <button type="button" className="btn-ghost" onClick={() => { setSelected([]); setNotice(""); }}>Снять выбор</button>
      </div>}
      {notice && <span role="status">{notice}</span>}
      {error ? <div role="alert">{error} <button type="button" onClick={() => setView({ ...view })}>Повторить</button></div>
        : loading ? <p role="status">Загружаем реплики…</p>
        : !page?.lines.length ? <p className="muted">{page?.speakers.length ? "Совпадений нет. Измените фильтры." : "Реплик пока нет."}</p>
        : <div className="review-scroll" ref={list}>
          {page.lines.map((line) => {
            const checked = selected.some((u) => u.id === line.id);
            const label = `${time(line)} · ${speaker(line)}`;
            return (
              <article key={line.id} className={checked ? "review-entry current" : "review-entry"}>
                <label>
                  <input type="checkbox" checked={checked} aria-label={`Выбрать реплику ${label}`} onChange={() => {
                    setNotice("");
                    setSelected(checked ? selected.filter((u) => u.id !== line.id) : [...selected, line].sort(compare));
                  }} />
                  <span>
                    <span className="review-meta">
                      <time dateTime={line.startedAt}>{time(line)}</time>
                      <strong>{speaker(line)}</strong>
                      {line.speaker && <span>· {source(line)}</span>}
                      {line.relevant === false ? "Вне игры" : line.missed ? "Не анализировалось" : ""}
                    </span>
                    {line.text}
                  </span>
                </label>
                <button type="button" className="btn-ghost" aria-label={`Изменить реплику ${label}`} onClick={() => setAction({ kind: "edit", line })}><Pencil size={15} /></button>
                <button type="button" className="btn-ghost" aria-label={`Удалить реплику ${label}`} onClick={() => setAction({ kind: "delete", line })}><Trash2 size={15} /></button>
              </article>
            );
          })}
        </div>}
      {action && <LineDialog {...props} action={action} close={(result) => { setAction(undefined); setNotice(result ?? ""); }} />}
    </section>
  );
}

function LineDialog({ sessionId, selected, setSelected, view, setView, addRecord, action, close }: Props & {
  action: Action; close: (result?: string) => void;
}) {
  const { kind } = action;
  const line = "line" in action ? action.line : selected[0];
  const [text, setText] = useState(kind === "record" ? selected.map((u) => u.text).join(" ") : line?.text ?? "");
  const [name, setName] = useState(line?.speaker ?? "");
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const title = { edit: "Изменить реплику", delete: "Удалить реплику?", record: "Сделать запись журнала", clear: "Удалить расшифровку?" }[kind];
  const remove = kind === "clear" || kind === "delete";
  const limit = kind === "record" ? 200 : 4000;

  async function save() {
    setBusy(true);
    try {
      if (kind === "record") {
        const entry = await reviewApi.record(sessionId, line.id, text.trim(), checked);
        addRecord({ ...entry, source: "live" });
        setSelected([]);
        close("Событие добавлено в журнал.");
        return;
      }
      if (kind === "clear") {
        await liveApi.clear(sessionId, checked);
        setSelected([]);
        setView({ filters: {} });
      } else {
        if (kind === "delete") {
          await liveApi.remove(sessionId, line.id);
          setSelected(selected.filter((u) => u.id !== line.id));
        } else {
          const updated = await liveApi.edit(sessionId, line.id, { speaker: name.trim() || null, text: text.trim() });
          setSelected(selected.map((u) => u.id === updated.id ? updated : u));
        }
        setView({ ...view });
      }
      close();
    } catch (e) { setError(reviewError(e)); setBusy(false); }
  }

  return (
    <Modal title={title} className="review-modal" onClose={() => { if (!busy) close(); }}>
      {kind === "clear" ? <>
        <p>Все реплики этой встречи будут удалены. События журнала и заметки останутся. Сводка сцены сохранится, если не очистить её отдельно.</p>
        <label className="checkbox"><input type="checkbox" disabled={busy} checked={checked} onChange={(e) => setChecked(e.target.checked)} /> Очистить и сводку сцены</label>
      </> : kind === "delete" ? <p>{time(line)} · {speaker(line)} — {line.text}</p> : <>
        {kind === "edit" ? <label>Подпись
          <input value={name} placeholder={source(line)} disabled={busy} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </label> : <p>Время первой выбранной реплики · {time(line)}</p>}
        <label>{kind === "record" ? "Запись журнала" : "Текст реплики"}
          <textarea rows={5} autoFocus disabled={busy} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <small>{text.trim().length > limit ? "Сократите текст — " : ""}{text.trim().length} / {limit}</small>
        {kind === "record" && <label className="checkbox">
          <input type="checkbox" disabled={busy} checked={checked} onChange={(e) => setChecked(e.target.checked)} /> Отметить звездой
        </label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className={remove ? "btn-danger" : ""} onClick={save}
          disabled={busy || (!remove && (!text.trim() || text.trim().length > limit))}>
          {kind === "clear" ? "Удалить все реплики" : kind === "delete" ? "Удалить" : "Сохранить"}
        </button>
        <button type="button" className="btn-ghost" autoFocus={remove} disabled={busy} onClick={() => close()}>Отмена</button>
      </div>
    </Modal>
  );
}
