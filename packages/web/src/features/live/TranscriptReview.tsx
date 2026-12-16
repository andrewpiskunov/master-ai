import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, MessagesSquare, Star } from "lucide-react";
import { useCampaign } from "../campaigns/shared.js";
import { reviewApi, reviewError, type JournalEntry } from "./TranscriptReviewApi.js";
import { TranscriptReviewCards } from "./TranscriptReviewCards.js";
import { TranscriptReviewLines, type View } from "./TranscriptReviewLines.js";
import type { Utterance } from "@master-ai/shared";
import "./TranscriptReview.css";

export function TranscriptReview() {
  const { documentId } = useParams();
  const { campaignId, documents } = useCampaign();
  const session = documents.find((d) => d.id === documentId && d.campaignId === campaignId && d.type === "session");
  if (!session) return <p className="muted">Сессия недоступна. <Link to={`/campaigns/${campaignId}`}>К обзору кампании</Link></p>;
  return <Review key={session.id} sessionId={session.id} title={session.title} campaignId={campaignId} />;
}

function Review({ sessionId, title, campaignId }: { sessionId: string; title: string; campaignId: string }) {
  const [journal, setJournal] = useState<JournalEntry[]>();
  const [error, setError] = useState("");
  const [eventIds, setEventIds] = useState<string[]>([]);
  const [selected, setSelected] = useState<Utterance[]>([]);
  const [view, setView] = useState<View>({ filters: {} });
  useEffect(() => {
    const controller = new AbortController();
    reviewApi.journal(sessionId, controller.signal).then((entries) => {
      if (controller.signal.aborted) return;
      setJournal(entries);
      setEventIds(entries.filter((e) => e.important).map((e) => e.id));
    }).catch((e) => { if (!controller.signal.aborted) setError(reviewError(e)); });
    return () => controller.abort();
  }, [sessionId]);

  function addRecord(entry: JournalEntry) {
    setJournal((prev) => [...(prev ?? []), entry].sort((a, b) => a.at.localeCompare(b.at)));
    if (entry.important) setEventIds((ids) => [...ids, entry.id]);
  }

  return (
    <div className="view view-wide transcript-review">
      <header className="view-head">
        <Link to={`/campaigns/${campaignId}`} className="btn btn-ghost" aria-label="К обзору кампании"><ArrowLeft size={17} /></Link>
        <div>
          <h1 className="page-title">Разобрать запись</h1>
          <Link to={`/campaigns/${campaignId}/documents/${sessionId}`}>{title}</Link>
        </div>
      </header>
      <div className="review-grid">
        <div className="review-column">
          <section className="panel" aria-label="Журнал событий">
            <div className="review-row">
              <h2>Журнал событий</h2>
              {!!journal?.length && <button type="button" className="btn-ghost"
                onClick={() => setEventIds(journal.filter((e) => e.important).map((e) => e.id))}>Только со звездой</button>}
            </div>
            {error ? <p role="alert">{error}</p> : !journal ? <p role="status">Загружаем журнал…</p>
              : !journal.length ? <p className="muted">Выберите реплику, чтобы добавить первое событие.</p>
              : <>
                <p className="muted">Отметьте события для правок. Нажмите на событие речи, чтобы увидеть реплики рядом.</p>
                <div className="review-journal">
                  {journal.map((entry) => {
                    const { id, title, source, at, important } = entry;
                    const label = <>
                      <span className="review-meta">
                        {important && <Star size={14} fill="currentColor" aria-label="Важное" />}
                        {at && <time dateTime={at}>{new Date(at).toLocaleTimeString("ru-RU")}</time>}
                        {source === "live" ? <><MessagesSquare size={14} /> Речь</> : source === "chat" ? "Чат" : "Запись"}
                      </span>
                      {title}
                    </>;
                    return (
                      <div key={id} className={view.event?.id === id ? "review-entry current" : "review-entry"}>
                        <input type="checkbox" aria-label={`Для правок — ${title}`} checked={eventIds.includes(id)}
                          onChange={(e) => setEventIds(e.target.checked ? [...eventIds, id] : eventIds.filter((key) => key !== id))} />
                        {source === "live"
                          ? <button type="button" className="btn-ghost" onClick={() => setView({ filters: { around: at }, event: entry })}>{label}</button>
                          : <div>{label}</div>}
                      </div>
                    );
                  })}
                </div>
              </>}
            <TranscriptReviewCards sessionId={sessionId} eventIds={eventIds} utteranceIds={selected.map((line) => line.id)} />
          </section>
        </div>
        <TranscriptReviewLines sessionId={sessionId} view={view} setView={setView} selected={selected}
          setSelected={setSelected} addRecord={addRecord} canRecord={!!journal} />
      </div>
    </div>
  );
}
