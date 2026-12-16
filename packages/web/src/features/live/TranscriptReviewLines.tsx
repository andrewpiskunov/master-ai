import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, EmptyState, ErrorMessage, IconButton, Loading, Row, SearchField, Switch } from "../../ui/Controls.js";
import { Menu, Popover } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { ChevronLeft, ChevronRight, Pencil, Star, Trash2 } from "lucide-react";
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

const dayFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });

export function dayDividers(times: string[]) {
  // Дата должна сменяться в том же часовом поясе, в котором показано время.
  const days = times.map((at) => {
    const timestamp = Date.parse(at);
    return Number.isNaN(timestamp) ? "" : dayFormat.format(timestamp);
  });
  if (new Set(days.filter(Boolean)).size < 2) return [];
  return days.map((day, i) => day && day !== days[i - 1]
    ? <div className="review-day" role="separator" aria-label={day}>{day}</div> : null);
}

export function ReviewStar({ label, checked, toggle }: { label: string; checked: boolean; toggle: () => void }) {
  return <IconButton label={label} aria-pressed={checked} className="review-star" onClick={toggle}>
    <Star size={16} fill={checked ? "currentColor" : "none"} />
  </IconButton>;
}

export function TranscriptReviewLines(props: Props) {
  const { sessionId, view, setView, selected, setSelected, canRecord } = props;
  const { filters, cursor, event } = view;
  const [page, setPage] = useState<Page & { view: View }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<Action>();
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      reviewApi.page(sessionId, filters, cursor, signal).then((next) => {
        if (signal.aborted) return;
        if (!next.lines.length && cursor) { setView({ filters, event }); return; }
        setPage({ ...next, view });
        setLoading(false);
      }).catch((e) => {
        if (!signal.aborted) { setError(reviewError(e)); setLoading(false); }
      });
    }, filters.q && !cursor ? 220 : 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId, view, setView]);

  const at = event && Date.parse(event.at);
  const distance = (line: Utterance) => Math.abs(Date.parse(line.startedAt) - (at ?? 0));
  const nearest = event && !cursor && page?.view === view && page.lines.length
    ? page.lines.reduce((a, b) => distance(a) <= distance(b) ? a : b) : null;
  useLayoutEffect(() => {
    if (!page || !list.current || !nearest) return;
    const row = list.current.querySelector(".ui-row.current");
    if (!row) return;
    list.current.scrollTop += row.getBoundingClientRect().top - list.current.getBoundingClientRect().top
      - Math.max(0, (list.current.clientHeight - row.clientHeight) / 2);
    row.scrollIntoView?.({ block: "nearest" });
  }, [page, nearest]);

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

  const dates = dayDividers(page?.lines.map((line) => line.startedAt) ?? []);
  const speakers = new Set(page?.speakers);
  if (filters.speaker) speakers.add(filters.speaker);
  const filtered = !!(filters.speaker || filters.relevance);
  return (
    <section className="ui-stack review-lines" aria-label="Расшифровка">
      <div className="ui-between review-head">
        <h2>Расшифровка</h2>
        <div className="ui-line">
          <SearchField label="Поиск по расшифровке" placeholder="Найти реплику" value={filters.q ?? ""}
            maxLength={4000} onChange={(q) => filter({ q })} />
          <Popover label="Фильтры и действия">{(close) =>
            <div className="ui-stack">
              <label>Кто говорит<Select ariaLabel="Кто говорит" value={filters.speaker ?? ""} onChange={(speaker) => filter({ speaker })}
                options={[{ value: "", label: "Все говорящие" }, ...[...speakers].map((name) => ({ value: name, label: name }))]} /></label>
              <label>Отношение к игре<Select ariaLabel="Отношение к игре" value={filters.relevance ?? ""}
                onChange={(relevance) => filter({ relevance })} options={[
                  { value: "", label: "Все реплики" }, { value: "game", label: "Скрыть вне игры" }, { value: "outside", label: "Вне игры" },
                ]} /></label>
              <Button variant="link" className="ui-danger" disabled={!page?.speakers.length || loading} onClick={() => { close(); setAction({ kind: "clear" }); }}>
                Удалить расшифровку
              </Button>
            </div>
          }</Popover>
        </div>
      </div>
      {error ? <ErrorMessage>{error} <Button onClick={() => setView({ ...view })}>Повторить</Button></ErrorMessage>
        : loading ? <Loading>Загружаем реплики…</Loading>
        : !page?.lines.length ? <EmptyState>{page?.speakers.length ? "Совпадений нет. Измените фильтры." : "Реплик пока нет."}</EmptyState>
        : <div className="ui-panel review-scroll" ref={list}>
          {page.lines.map((line, i) => {
            const checked = selected.some((u) => u.id === line.id);
            const label = time(line) + " · " + speaker(line);
            return <Fragment key={line.id}>
              {dates[i]}
              <Row className={line === nearest ? "current" : ""}>
                <div className="ui-col">
                  <div className="ui-line">
                    <strong>{speaker(line)}</strong>
                    <time dateTime={line.startedAt}>{time(line).slice(0, 5)}</time>
                    {line.speaker && <small>· {source(line)}</small>}
                    {line.relevant === false ? "Вне игры" : line.missed ? "Не анализировалось" : ""}
                  </div>
                  <p>{line.text}</p>
                </div>
                <Menu label={"Действия с репликой " + label} items={[
                  { label: "Изменить реплику", icon: <Pencil size={16} />, onClick: () => setAction({ kind: "edit", line }) },
                  { label: "Удалить реплику", danger: true, icon: <Trash2 size={16} />, onClick: () => setAction({ kind: "delete", line }) },
                ]} />
                <ReviewStar checked={checked} label={"Выбрать реплику " + label} toggle={() => {
                  setNotice("");
                  setSelected(checked ? selected.filter((u) => u.id !== line.id) : [...selected, line].sort(compare));
                }} />
              </Row>
            </Fragment>;
          })}
        </div>}
      {event && !cursor && <small><strong>Реплики рядом</strong> · {new Date(event.at).toLocaleTimeString("ru-RU")} · {event.title}</small>}
      {filtered && <small>{[filters.speaker, filters.relevance === "game" ? "Скрыть вне игры" : filters.relevance && "Вне игры"].filter(Boolean).join(" · ")}</small>}
      {(page?.earlier || page?.later || cursor || event || filters.q || filtered) && <div className="ui-between">
        {page?.earlier && <Button variant="link" disabled={loading} onClick={() => turn("before")}><ChevronLeft size={15} /> Раньше</Button>}
        {(cursor || event || filters.q || filtered) && <Button variant="link" onClick={() => setView({ filters: {} })}>К последним репликам</Button>}
        {page?.later && <Button variant="link" disabled={loading} onClick={() => turn("after")}>Позже <ChevronRight size={15} /></Button>}
      </div>}
      {!!selected.length && <div className="ui-between">
        <small>Выбрано · {selected.length}</small>
        <Button variant="link" onClick={copy}>Скопировать со временем</Button>
        <Button disabled={!canRecord} onClick={() => setAction({ kind: "record" })}>Сделать запись журнала</Button>
        <Button variant="link" onClick={() => { setSelected([]); setNotice(""); }}>Снять выбор</Button>
      </div>}
      {notice && <span role="status">{notice}</span>}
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
      <div className="ui-stack">
        {kind === "clear" ? <>
          <p>Все реплики этой встречи будут удалены. События журнала и заметки останутся. Сводка сцены сохранится, если не очистить её отдельно.</p>
          <Row>Очистить и сводку сцены<Switch label="Очистить и сводку сцены" disabled={busy} checked={checked} onChange={setChecked} /></Row>
        </> : kind === "delete" ? <p>{time(line)} · {speaker(line)} — {line.text}</p> : <>
          {kind === "edit" ? <label>Подпись
            <input value={name} placeholder={source(line)} disabled={busy} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </label> : <p>Время первой выбранной реплики · {time(line)}</p>}
          <label>{kind === "record" ? "Запись журнала" : "Текст реплики"}
            <textarea rows={5} disabled={busy} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <small>{text.trim().length > limit ? "Сократите текст — " : ""}{text.trim().length} / {limit}</small>
          {kind === "record" && <Row>Отметить звездой<Switch label="Отметить звездой" disabled={busy} checked={checked} onChange={setChecked} /></Row>}
        </>}
        {error && <ErrorMessage>{error}</ErrorMessage>}
      </div>
      <div className="modal-actions">
        <Button variant="link" autoFocus={remove} disabled={busy} onClick={() => close()}>Отмена</Button>
        <Button variant={remove ? "outline" : "primary"} className={remove ? "ui-danger" : ""} onClick={save}
          disabled={busy || (!remove && (!text.trim() || text.trim().length > limit))}>
          {kind === "clear" ? "Удалить все реплики" : kind === "delete" ? "Удалить" : "Сохранить"}
        </Button>
      </div>
    </Modal>
  );
}
