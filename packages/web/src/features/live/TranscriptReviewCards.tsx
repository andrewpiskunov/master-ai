import { useEffect, useRef, useState } from "react";
import { Modal } from "../../ui/Modal.js";
import { useWorkshopChat } from "../assistant/WorkshopChatContext.js";
import { WorkshopProposals } from "../assistant/WorkshopPanel.js";
import { reviewApi, reviewError, type Preview } from "./TranscriptReviewApi.js";

type Selection = { eventIds: string[]; utteranceIds: string[] };

export function TranscriptReviewCards({ sessionId, eventIds, utteranceIds }: Selection & { sessionId: string }) {
  const { addProposals, proposals } = useWorkshopChat();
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
    <div className="review-request">
      <strong>Правки карточек</strong>
      <span className="muted">Модель кампании получит отмеченные события и тексты карточек.</span>
      {!!utteranceIds.length && (
        <label className="review-check">
          <input type="checkbox" checked={includeLines} disabled={busy} onChange={(e) => setInclude(e.target.checked)} />
          Добавить выбранные реплики ({utteranceIds.length})
        </label>
      )}
      <div className="review-row">
        <button type="button" disabled={busy || !eventIds.length} onClick={run}>Проверить текст запроса ({eventIds.length})</button>
        {busy && !preview && <button type="button" className="btn-ghost" onClick={cancel}>Отменить</button>}
      </div>
      {message && <span role="status">{message}</span>}
      {!message && proposals.some((p) => p.target?.review?.sessionId === sessionId) && <span role="status">Проверьте предложения ниже.</span>}
      {error && <span role="alert">{error}</span>}
    </div>
    {preview && <Modal title="Текст запроса к модели кампании" className="review-modal review-preview" onClose={cancel}>
      <p>{preview.selection.utteranceIds.length
        ? `Включены выбранные реплики (${preview.selection.utteranceIds.length}).`
        : "Расшифровка не отправляется."}</p>
      <div className="review-prompt" tabIndex={0}>
        <strong>Задание</strong>
        <pre>{preview.system}</pre>
        <strong>Данные</strong>
        <pre>{preview.text}</pre>
      </div>
      {busy && <p role="status">Модель сверяет события с карточками…</p>}
      <div className="modal-actions">
        <button type="button" disabled={busy} onClick={run}>Предложить правки карточек</button>
        <button type="button" autoFocus className="btn-ghost" onClick={cancel}>{busy ? "Отменить запрос" : "Отмена"}</button>
      </div>
    </Modal>}
    <WorkshopProposals sessionId={sessionId} />
  </>;
}
