import { Fragment, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button, EmptyState, ErrorMessage, Loading, Row, Switch } from "../../ui/Controls.js";
import { ArrowLeft, Star } from "lucide-react";
import { useCampaign } from "../campaigns/shared.js";
import { reviewApi, reviewError, type JournalEntry } from "./TranscriptReviewApi.js";
import { TranscriptReviewCards } from "./TranscriptReviewCards.js";
import { dayDividers, ReviewStar, TranscriptReviewLines, type View } from "./TranscriptReviewLines.js";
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
  const { campaign } = useCampaign();
  const [only, setOnly] = useState(false);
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

  const visible = journal?.filter((item) => !only || eventIds.includes(item.id));
  const dates = dayDividers(visible?.map((e) => e.at) ?? []);
  return (
    <main className="ui-page transcript-review">
      <header className="ui-stack">
        <Link to={"/campaigns/" + campaignId} className="review-back ui-line"><ArrowLeft size={14} />{campaign?.name ?? "К обзору кампании"}</Link>
        <h1 className="page-title">Разбор записи</h1>
        <Link className="muted" to={"/campaigns/" + campaignId + "/documents/" + sessionId}>{title}</Link>
      </header>
      <TranscriptReviewCards sessionId={sessionId} eventIds={eventIds} utteranceIds={selected.map((line) => line.id)}>
        <section className="ui-stack" aria-label="Журнал событий">
          <div className="ui-between review-head">
            <h2>Журнал событий</h2>
            <small className="ui-line">Только важное<Switch label="Только важное" checked={only} onChange={setOnly} /></small>
          </div>
          {error ? <ErrorMessage>{error}</ErrorMessage> : !journal ? <Loading>Загружаем журнал…</Loading>
            : !journal.length ? <EmptyState icon={<Star size={24} />}>Выберите реплику, чтобы добавить первое событие.</EmptyState>
            : <>
              <div className="ui-panel review-journal">
                {visible?.length ? visible.map((entry, i) => {
                  const { id, title, source, at } = entry;
                  const selected = eventIds.includes(id);
                  const label = <span className="ui-col">
                    <small>{at && <time dateTime={at}>{new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>}
                      {source !== "live" && (source === "chat" ? " · Чат" : " · Запись")}
                    </small>
                    {title}
                  </span>;
                  return <Fragment key={id}>
                    {dates[i]}
                    <Row className={view.event?.id === id ? "current" : ""}>
                      <ReviewStar label={"Для правок — " + title} checked={selected}
                        toggle={() => setEventIds(selected ? eventIds.filter((key) => key !== id) : [...eventIds, id])} />
                      {source === "live"
                        ? <button type="button" className="review-event" title="Показать реплики рядом"
                          onClick={() => setView({ filters: { around: at }, event: entry })}>{label}</button>
                        : label}
                    </Row>
                  </Fragment>;
                }) : <EmptyState action={<Button variant="link" onClick={() => setOnly(false)}>Показать все</Button>}>
                  Отметьте важные события звездой.
                </EmptyState>}
              </div>
              {journal.some((e) => eventIds.includes(e.id) !== e.important) &&
                <Button variant="link" onClick={() => setEventIds(journal.filter((e) => e.important).map((e) => e.id))}>
                  Вернуть исходные отметки
                </Button>}
            </>}
        </section>
        <TranscriptReviewLines sessionId={sessionId} view={view} setView={setView} selected={selected}
          setSelected={setSelected} addRecord={addRecord} canRecord={!!journal} />
      </TranscriptReviewCards>
    </main>
  );
}
