import { useState } from "react";
import type { GameImageReview } from "@master-ai/shared";
import { Button } from "../../ui/Controls.js";
import { imageError } from "../images/useImageDraft.js";

export function GameImageActions({ messageId, review, documents, version, decide }: {
  messageId: string; review: GameImageReview; version?: string;
  documents: { id?: string; title: string }[];
  decide(id: string, approve: boolean): Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { requests } = review;
  const stale = version && version !== review.version;
  const count = requests.filter((r) => r.prompt).length;
  async function respond(approve: boolean) {
    setPending(true);
    setError("");
    try { await decide(messageId, approve); }
    catch (err) { setError(imageError(err)); }
    finally { setPending(false); }
  }
  return <section aria-label="Действия с изображениями" className="table-actions ui-panel">
    <strong>Проверить действия с изображениями</strong>
    <div className="game-image-requests">
      {requests.map((r, i) => <div key={i} className="ui-col">
        <b>{documents.find((doc) => doc.id === r.documentId)?.title || "Карточка недоступна"}
          {r.setAsAvatar && " · сделать главным"}</b>
        <span>{r.prompt ?? (r.path ? "Прикрепить созданный файл" : "Прикрепить готовое изображение")}</span>
        {!!r.referenceImageIds?.length && <small>Исходных изображений · {r.referenceImageIds.length}</small>}
      </div>)}
    </div>
    {!!count && <small>Запросов к генератору · {count}. Генератор получит данные карточек. Возможны расходы.</small>}
    {stale && <small>Сессия изменилась. Попросите новое предложение.</small>}
    {error && <small role="alert">{error}</small>}
    {pending ? <span role="status">Обрабатываю запрос…</span> : <div className="live-row">
      {!stale && <Button variant="primary" onClick={() => void respond(true)}>Подтвердить действия</Button>}
      <Button variant="link" onClick={() => void respond(false)}>Пропустить</Button>
    </div>}
  </section>;
}
