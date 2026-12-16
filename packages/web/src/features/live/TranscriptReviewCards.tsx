import { useEffect, useRef, useState, type ReactNode } from "react";
import { getDocumentType } from "@master-ai/shared";
import { plural } from "../../lib/format.js";
import { Modal } from "../../ui/Modal.js";
import { useWorkshopChat } from "../assistant/WorkshopChatContext.js";
import { ArrowLeft, Check, Sparkles } from "lucide-react";
import { Button, Disclosure, ErrorMessage, Switch } from "../../ui/Controls.js";
import { Menu } from "../../ui/Popover.js";
import { typeColor } from "../campaigns/shared.js";
import { reviewApi, reviewError, type Preview } from "./TranscriptReviewApi.js";

type Selection = { eventIds: string[]; utteranceIds: string[] };

// Список берём из подписанного запроса, чтобы показать ровно те карточки, которые получит модель.
function previewCards(text: string): { title: string; type: string }[] | null {
  try {
    const cards = JSON.parse(text)?.cards;
    return Array.isArray(cards) && cards.every((c) => typeof c?.title === "string" && typeof c.type === "string")
      ? cards : null;
  } catch { return null; }
}

function ReviewSummary({ preview }: { preview: Preview & { selection: Selection } }) {
  const count = preview.selection.eventIds.length;
  const lines = preview.selection.utteranceIds.length;
  const cards = previewCards(preview.text);
  return <div className="ui-stack">
    <p>Модель кампании получит {count} {plural(count, ["событие", "события", "событий"])} из журнала.</p>
    {cards === null ? <p>Список карточек не удалось прочитать. Проверьте полный текст запроса.</p>
      : !cards.length ? <p>В запросе нет карточек.</p> : <div className="ui-col">
        <strong>Тексты карточек · {cards.length}</strong>
        <ul className="review-card-list" aria-label="Карточки в запросе">
          {cards.map(({ title, type }, i) => <li className="ui-line" key={i}>
            <span className="ui-dot" style={{ color: typeColor(type) }} />
            {title}<small>{getDocumentType(type)?.label ?? type}</small>
          </li>)}
        </ul>
      </div>}
    <p>{lines ? "Включены только выбранные реплики (" + lines + ")." : "Расшифровка не отправляется."}</p>
    <Disclosure title="Показать запрос целиком">
      <div className="review-prompt" tabIndex={0}>
        <strong>Задание</strong>
        <pre>{preview.system}</pre>
        <strong>Данные</strong>
        <pre>{preview.text}</pre>
      </div>
    </Disclosure>
  </div>;
}

export function TranscriptReviewCards({ sessionId, eventIds, utteranceIds, children }: Selection & { sessionId: string; children: ReactNode }) {
  const { addProposals, proposals, approve, reject } = useWorkshopChat();
  const pending = proposals.flatMap((p) => p.target?.review?.sessionId === sessionId
    ? [{ ...p, documentId: p.target.documentId, edits: p.target.review.changes }] : []);
  const [showChanges, setShowChanges] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const changes = showChanges && pending.length > 0;
  const accepted = pending.filter((p) => !excluded.includes(p.id));
  const [includeLines, setInclude] = useState(false);
  const [preview, setPreview] = useState<(Preview & { selection: Selection })>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController>();
  useEffect(() => () => active.current?.abort(), []);
  const key = utteranceIds.join(",");
  useEffect(() => setInclude(false), [key]);

  function cancel() {
    active.current?.abort();
    setInclude(false);
    setBusy(false);
    setPreview(undefined);
    setError("");
    setMessage("");
  }

  async function run() {
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setError("");
    setMessage("");
    setBusy(true);
    try {
      if (!preview) {
        const selection = { eventIds, utteranceIds: includeLines ? utteranceIds : [] };
        const data = await reviewApi.preview(sessionId, selection, signal);
        if (!signal.aborted) setPreview({ ...data, selection });
      } else {
        const { proposals, skipped } = await reviewApi.suggest(sessionId, preview.selection, preview.signature, signal);
        if (signal.aborted) return;
        addProposals(proposals);
        if (proposals.length) {
          setExcluded(pending.map((p) => p.id));
          setShowChanges(true);
        }
        setPreview(undefined);
        setInclude(false);
        setMessage(skipped ? `Часть правок не подошла к тексту карточек, пропущено — ${skipped}. Остальные проверьте ниже.`
          : proposals.length ? "" : "Менять в карточках нечего");
      }
    } catch (e) {
      if (!signal.aborted) { setPreview(undefined); setError(reviewError(e)); }
    } finally { if (!signal.aborted) setBusy(false); }
  }

  return <>
    <div className="review-grid" hidden={changes}>{children}</div>
    {message && <span role="status">{message}</span>}
    {error && <ErrorMessage>{error}</ErrorMessage>}
    {changes ? <>
      <section className="ui-stack">
        <h2>Правки карточек</h2>
        <div className="ui-panel">
          {pending.map(({ id, type, title, campaignId, documentId, edits }) =>
            <article key={id} className="ui-row review-change">
              <div className="ui-between">
                <a className="ui-line" href={"/campaigns/" + campaignId + "/documents/" + documentId} target="_blank" rel="noreferrer">
                  <span className="ui-dot" style={{ color: typeColor(type) }} /><strong>{title}</strong>
                </a>
                <div className="ui-line">
                  <Menu label={"Действия с правкой · " + title} items={[
                    { label: "Принять", onClick: () => approve(id) },
                    { label: "Отклонить", onClick: () => reject(id), danger: true },
                  ]} />
                  <Switch label={"Применить · " + title} checked={!excluded.includes(id)}
                    onChange={(on) => setExcluded(on ? excluded.filter((v) => v !== id) : [...excluded, id])} />
                </div>
              </div>
              {edits.map(({ events, before, after }, i) => <div key={i} className="ui-stack">
                {events.map((event) => <small key={event.id}><span>Событие · </span>{event.title}</small>)}
                <div className="review-diff">
                  <div className="ui-col"><small>Было</small>{before}</div>
                  <div className="ui-col"><small>Станет</small>{after}</div>
                </div>
              </div>)}
            </article>)}
        </div>
      </section>
      <footer className="review-bar ui-between">
        <Button variant="link" onClick={() => setShowChanges(false)}><ArrowLeft size={16} />К событиям</Button>
        <strong>Отмечено · {accepted.length}</strong>
        <Button variant="primary" disabled={!accepted.length} onClick={() => accepted.forEach(({ id }) => approve(id))}>
          <Check size={16} />Применить правки
        </Button>
      </footer>
    </> : <footer className="review-bar ui-between">
      <strong>Отмечено · {eventIds.length}</strong>
      {!!pending.length && <Button onClick={() => setShowChanges(true)}>Правки карточек · {pending.length}</Button>}
      {!!utteranceIds.length && <small className="ui-line">
        Добавить выбранные реплики ({utteranceIds.length})
        <Switch label="Добавить выбранные реплики" checked={includeLines} disabled={busy} onChange={setInclude} />
      </small>}
      {busy && !preview && <Button onClick={cancel}>Отменить</Button>}
      <Button variant="primary" disabled={busy || !eventIds.length} onClick={run}>
        <Sparkles size={16} />{busy && !preview ? "Готовим запрос…" : "Предложить правки карточек"}
      </Button>
    </footer>}
    {preview && <Modal title="Что получит модель" className="review-modal review-preview" onClose={cancel}>
      <ReviewSummary preview={preview} />
      {busy && <p role="status">Модель сверяет события с карточками…</p>}
      <div className="modal-actions">
        <Button variant="link" onClick={cancel}>{busy ? "Отменить запрос" : "Отмена"}</Button>
        <Button variant="primary" disabled={busy} onClick={run}>Отправить запрос</Button>
      </div>
    </Modal>}
  </>;
}
