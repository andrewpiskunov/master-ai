import { useState } from "react";
import { Link } from "react-router-dom";
import { AudioLines, BookOpen, CalendarDays, ChevronRight, Play, Plus } from "lucide-react";
import { Badge, Button, EmptyState, Row } from "../../ui/Controls.js";
import { getDocumentType, statusLabel, type Document, type GameSystemSummary } from "@master-ai/shared";
import { useBookmarks } from "../../hooks/useBookmarks.js";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { prepareMentions, matchMentions } from "../../lib/mentions.js";
import { DocCard, docSnippet, docSummary, typeColor, useCampaign } from "./shared.js";
import { docText } from "../documents/docText.js";
import { relTime } from "../../lib/format.js";
import { CampaignOnboarding, foundationDoneCount } from "./CampaignOnboarding.js";
import { ConsistencyCheck } from "./ConsistencyCheck.js";
import { GameReadiness } from "../play/GameReadiness.js";
import "./CampaignHome.css";

// Сначала показываем героев, персонажей и места, затем материалы игры.
const SECTION_ORDER = ["pc", "npc", "location", "faction", "arc", "scene", "encounter", "secret", "item", "lore", "reference", "note"];
// Порядок в «Быстром создании» (сессия — первой).
const CREATE_ORDER = ["session", ...SECTION_ORDER];

function sessionNum(d: Document): number {
  return typeof d.fields?.sessionNumber === "number" ? d.fields.sessionNumber : 0;
}

function fmtSessionDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }).format(d);
}

function sessionTitle(doc: Document) {
  return sessionNum(doc) && !/^сессия\s/i.test(doc.title) ? "Сессия " + sessionNum(doc) + " · " + doc.title : doc.title;
}

function sessionInfo(doc: Document) {
  const date = typeof doc.fields?.sessionDate === "string" ? fmtSessionDate(doc.fields.sessionDate) : "";
  const status = doc.status === "played" ? "Сыграна" : doc.status === "planned" ? "Запланирована" : doc.status && statusLabel(doc.status);
  return [date, status].filter(Boolean).join(" · ") || "Без даты";
}

function cardLabel(doc: Document, recent: boolean) {
  if (!recent && (doc.type === "pc" || doc.type === "npc")) {
    const text = docSnippet(doc.contentJson);
    if (text && text.length <= 40) return text;
  }
  return getDocumentType(doc.type)?.label ?? doc.type;
}

function Cards({ documents, recent = false }: { documents: Document[]; recent?: boolean }) {
  return <div className="ui-panel campaign-cards">
    {documents.map((doc) => <Link key={doc.id} to={"documents/" + doc.id} className="ui-row">
      <span className="ui-dot" style={{ color: typeColor(doc.type) }} />
      <span className="ui-col">{doc.title}{recent && <small>Обновлено {relTime(doc.updatedAt)}</small>}</span>
      <small>{cardLabel(doc, recent)}</small>
      <ChevronRight size={14} />
    </Link>)}
  </div>;
}

function SessionsBoard({ campaignId, sessions: sorted, documents, onNew }: {
  campaignId: string; sessions: Document[]; documents: Document[]; onNew: () => void;
}) {
  const current = sorted[0];
  const docHref = (id: string) => `/campaigns/${campaignId}/documents/${id}`;
  const playHref = (id: string) => `/campaigns/${campaignId}/sessions/${id}/play`;
  const [selectedId, setSelectedId] = useState(current?.id);
  const [showAllLinked, setShowAllLinked] = useState(false);
  const selected = sorted.find((s) => s.id === selectedId) ?? current;
  // Документы, упомянутые (@) в выбранной сессии — её «связанные документы».
  const linked = (() => {
    if (!selected) return [] as Document[];
    const prepared = prepareMentions(documents.filter((d) => d.id !== selected.id).map((d) => ({ title: d.title, type: d.type, href: d.id })));
    // Неоднозначное название (несколько документов с одним именем) связывает все совпадения.
    const ids = new Set(matchMentions(docText(selected), prepared).flatMap((m) => m.hrefs ?? (m.href ? [m.href] : [])));
    return documents.filter((d) => ids.has(d.id));
  })();

  return <section className="ui-stack">
    <div className="ui-between">
      <h2>Все сессии · {sorted.length}</h2>
      <Button variant="link" onClick={onNew}><Plus size={16} />Новая</Button>
    </div>
    <div className="ui-panel campaign-sessions">
      {sorted.map((s) => <Row key={s.id} className={s.id === selected.id ? "current" : ""}>
        <button type="button" className="session-choice ui-col" aria-pressed={s.id === selected.id}
          onClick={() => { setSelectedId(s.id); setShowAllLinked(false); }}>
          <strong>{sessionTitle(s)}</strong><small>{sessionInfo(s)} · Изменено {relTime(s.updatedAt)}</small>
        </button>
        <Link className="ui-button ui-link" to={docHref(s.id)}>Открыть</Link>
        <Link className="ui-button ui-link" to={playHref(s.id)}>Запустить</Link>
        <Link className="ui-button ui-link" to={"sessions/" + s.id + "/review"}>Разобрать запись</Link>
      </Row>)}
    </div>
    <div className="ui-between">
      <h3>Связанные документы · {selected.title}</h3>
      <Link to={docHref(selected.id)} className="ui-button ui-link">Открыть сессию</Link>
    </div>
    {linked.length ? <>
      <Cards documents={showAllLinked ? linked : linked.slice(0, 6)} />
      {linked.length > 6 && <Button variant="link" aria-expanded={showAllLinked} onClick={() => setShowAllLinked(!showAllLinked)}>
        {showAllLinked ? "Свернуть" : "Показать все (" + linked.length + ")"}
      </Button>}
    </> : <small>Упомяните документы через @ в тексте сессии, и они появятся здесь.</small>}
  </section>;
}

export function CampaignHome() {
  const { campaignId, campaign, documents, createDocument } = useCampaign();
  const [system, setSystem] = useState<GameSystemSummary>();
  const systemName = system && system.id === campaign?.systemId
    ? [system.name, system.edition?.split(" · ")[0]].filter(Boolean).join(" · ") : "";
  const bookmarks = useBookmarks(campaignId);
  const bookmarked = bookmarks
    .map((b) => documents.find((d) => d.id === b.id))
    .filter((d): d is Document => Boolean(d));
  const recent = [...documents].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  const sessions = documents.filter((d) => d.type === "session")
    .sort((a, b) => (sessionNum(b) - sessionNum(a)) || b.updatedAt.localeCompare(a.updatedAt));
  const next = sessions.find((d) => d.status !== "played");
  const summary = next && docSummary(next.contentJson);
  const previous = sessions.find((d) => d.status === "played") ?? sessions.find((d) => d !== next && !d.status);
  const cards = SECTION_ORDER.flatMap((type) => documents.filter((d) => d.type === type));
  const onboard = foundationDoneCount(campaign, documents) < 3 && !sessions.length;
  const createSession = () => createDocument("session");
  const compact = useMediaQuery("(max-width: 1280px)");
  const campaignCards = cards.length > 0 ? <section className="ui-stack">
    <h2>Карточки кампании</h2><Cards documents={cards} />
  </section> : <EmptyState action={<div className="campaign-buttons">
    <Link className="ui-button ui-outline" to="workshop">Открыть Мастерскую</Link>
    <Link className="ui-button ui-link" to="knowledge">База знаний</Link>
  </div>}>Опишите идею в Мастерской, чтобы создать первые карточки.</EmptyState>;

  const sessionColumn = <div className="campaign-column">
    {!onboard && <section className="ui-panel campaign-next">
      <div className="ui-line"><CalendarDays size={16} />Следующая сессия</div>
      {next ? <>
        <div className="ui-between">
          <div className="ui-col">
            <h2 className="page-title"><Link to={"documents/" + next.id}>{sessionTitle(next)}</Link></h2>
            <span className="muted">{sessionInfo(next)}</span>
          </div>
          <Link to={"sessions/" + next.id + "/play"} className="ui-button ui-primary"><Play size={16} />Начать игру</Link>
        </div>
        {summary && <p>{summary}</p>}
      </> : <>
        {!sessions.length && <>
          <h2>Основа кампании готова</h2>
          <div className="campaign-buttons">{["pc", "npc", "location", "faction", "arc", "lore"].map((type) => {
            const count = documents.filter((d) => d.type === type).length;
            return count ? <Badge key={type}>{getDocumentType(type)?.label} · {count}</Badge> : null;
          })}</div>
        </>}
        <Button variant="primary" onClick={createSession}><Plus size={16} />{sessions.length ? "Создать сессию" : "Создать первую сессию"}</Button>
      </>}
    </section>}
    {campaign && <GameReadiness key={campaign.id} onSystem={setSystem} campaign={campaign} documents={documents} createHero={() => createDocument("pc")} />}
    {onboard ? <CampaignOnboarding campaignId={campaignId} campaign={campaign} documents={documents} createDocument={createDocument} /> : <>
      {previous && <section className="ui-stack">
        <h2>В прошлый раз</h2>
        <div className="ui-panel"><Row className="campaign-previous">
          <Link to={"documents/" + previous.id} className="ui-col">
            <strong>{sessionTitle(previous)}</strong><small>{sessionInfo(previous)}</small>
          </Link>
          <Link to={"sessions/" + previous.id + "/review"} className="ui-button ui-link"><AudioLines size={16} />Разобрать запись</Link>
        </Row></div>
      </section>}
      {compact && campaignCards}
      {!!sessions.length && <SessionsBoard campaignId={campaignId} sessions={sessions} documents={documents} onNew={createSession} />}
    </>}
  </div>;

  const cardColumn = !onboard && (
    <div className="campaign-column">
      {!compact && campaignCards}
      {!!bookmarked.length && <section className="ui-stack">
        <h2>Закладки · {bookmarked.length}</h2>
        <ul className="doc-cards grid">
          {bookmarked.map((d) => <li key={d.id}><DocCard doc={d} variant="tile" /></li>)}
        </ul>
      </section>}
      {documents.length >= 2 && <ConsistencyCheck campaignId={campaignId} documents={documents} />}
      <section className="ui-stack">
        <h2>Недавно изменённые</h2>
        {recent.length ? <Cards documents={recent} recent /> : <small>Пока нет документов.</small>}
      </section>
      <section className="ui-stack">
        <h2>Быстрое создание</h2>
        <div className="campaign-buttons">{CREATE_ORDER.map((key) => (
          <Button key={key} variant="link" onClick={() => createDocument(key)}><Plus size={14} />{getDocumentType(key)?.label}</Button>
        ))}</div>
      </section>
    </div>
  );

  return <main className="ui-page campaign-home">
    <header className="ui-between">
      <h1 className="page-title">{campaign?.name ?? "…"}</h1>
      {campaign && <Link className="ui-button campaign-system" to={campaign.systemId
        ? "/systems?system=" + encodeURIComponent(campaign.systemId) : "manage"}
        state={{ campaign: { id: campaign.id, name: campaign.name, systemId: campaign.systemId } }}>
        <BookOpen size={16} />{systemName || (campaign.systemId ? "Правила системы" : "Выбрать систему")}
      </Link>}
    </header>
    <div className="campaign-board">
      {sessionColumn}
      {cardColumn}
    </div>
  </main>;
}
