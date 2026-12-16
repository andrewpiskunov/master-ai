import { useEffect, useId, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { tableSystem, type GameSystem, type GameSystemDetails, type RuleHeading, type RuleHit } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Markdown } from "../../ui/Markdown.js";
import { BookOpen, ChevronRight, LockKeyhole } from "lucide-react";
import { Button, Disclosure, EmptyState, ErrorMessage, Loading, Row, SearchField, Tabs } from "../../ui/Controls.js";
import { Modal } from "../../ui/Modal.js";
import { FullRule, RuleList, RuleTree } from "./RuleTree.js";
import { BookManager } from "./BookManager.js";
import { SystemActions } from "./SystemEditor.js";

function RuleSearch({ id, query, play }: { id: string; query: string; play: boolean }) {
  const [hits, setHits] = useState<RuleHit[] | null>();
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      systemsApi.search(id, query).then((results) => { if (active) setHits(results); })
        .catch(() => { if (active) setHits(null); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [id, query]);
  if (hits === undefined) return <Loading>Ищем правила…</Loading>;
  if (!hits) return <ErrorMessage>Поиск не удался. Повторите запрос или откройте оглавление.</ErrorMessage>;
  if (!hits.length) return <EmptyState>Совпадений нет. Попробуйте другое слово.</EmptyState>;
  return <><small>Найдено · {hits.length}</small>{play ? <RuleList items={hits} /> : <RuleLinks items={hits} results />}</>;
}

function CombatRow({ label, value, children, open }: {
  label: string; value: string; children?: ReactNode; open?: boolean;
}) {
  if (!children) return <Row>{label}<span className="muted">{value}</span></Row>;
  return <Disclosure defaultOpen={open} title={<span className="ui-between">{label}<span className="muted">{value}</span></span>}>
    {children}
  </Disclosure>;
}

function Combat({ system, play }: { system: GameSystem; play?: boolean }) {
  const { turnOrder, checks, tracks } = system;
  const Heading = play ? "h3" : "h2";
  return <>
    <section className="ui-stack">
      <Heading>Бой</Heading>
      <div className="ui-panel combat-rows">
        <CombatRow label="Порядок ходов" value={order[turnOrder.kind]} open={play}>
          {turnOrder.description}
        </CombatRow>
      </div>
    </section>
    {!!tracks.length && <section className="ui-stack">
      <Heading>Шкалы</Heading>
      <div className="ui-panel combat-rows">{tracks.map((t) => {
        const kind = t.kind === "number" ? "Число" : t.kind === "boxes" ? "Клетки" : "Часы";
        const range = t.direction === "down" ? `от ${t.max ?? "максимума"} до нуля` : `до\u00a0${t.max ?? "максимума"}`;
        return <CombatRow key={t.id} label={t.name} value={kind + " · " + range} open={play}>{t.atLimit}</CombatRow>;
      })}</div>
    </section>}
    {!!checks.length && <section className="ui-stack">
      <Heading>Проверки</Heading>
      <div className="ui-panel combat-rows">{checks.map((check) => {
        const dice = check.kind === "pool" ? `пул d${check.die}, успех с ${check.successAt}`
          : check.kind === "under" ? check.dice + " не выше значения" : check.dice;
        return <CombatRow key={check.id} label={check.name} value={dice} open={play}>
          <p>{check.when} {check.basis}</p>
          <ul>{check.outcomes.map((o) => (
            <li key={o.id}>
              {check.kind === "bands" && check.bands.filter((b) => b.outcome === o.id).map((b) => `${b.min ?? "−∞"}…${b.max ?? "+∞"} · `)}
              <strong>{o.name}</strong> {o.description}
            </li>
          ))}</ul>
        </CombatRow>;
      })}</div>
    </section>}
  </>;
}

const order = { initiative: "По инициативе", sides: "По сторонам", free: "Свободный" };
const tabs = { overview: "Обзор", rules: "Правила", books: "Книги", sheet: "Лист и бой" };

function ruleSource(rule: RuleHeading) {
  return [...rule.path.slice(0, -1), rule.bookTitle ?? "Комплект системы",
    rule.page === null ? "" : "стр. " + rule.page].filter(Boolean).join(" · ");
}

function RuleLinks({ items, results }: { items: (RuleHeading | RuleHit)[]; results?: boolean }) {
  const [rule, setRule] = useState<RuleHeading>();
  const suggestions = results ? [] : items.filter((r) => /^(Инициатива|Ловкость)$/i.test(r.path.at(-1) ?? ""));
  const links = results ? items : (suggestions.length ? suggestions : items).slice(0, 2);
  return <div className={results ? "ui-panel rule-matches" : "book-actions"}>
    {links.map((item) => "snippet" in item
      ? <button type="button" className="ui-row" key={item.id} aria-haspopup="dialog" onClick={() => setRule(item)}>
        <span className="ui-stack"><strong>{item.path.at(-1)}</strong>{item.snippet}<small>{ruleSource(item)}</small></span>
        <ChevronRight size={16} />
      </button>
      : <Button key={item.id} variant="link" aria-haspopup="dialog" onClick={() => setRule(item)}>
        <BookOpen size={16} />{item.path.at(-1)}
      </Button>)}
    {rule && <Modal title={rule.path.at(-1)!} className="system-modal" onClose={() => setRule(undefined)}>
      <FullRule {...rule} />
      <small>{ruleSource(rule)}</small>
    </Modal>}
  </div>;
}

export function SystemView({ id, play = false, copied, revision, onChange, onEdit, onCopy }: {
  onEdit?: (details: GameSystemDetails) => void; onCopy?: (id: string) => void;
  id: string; play?: boolean; copied?: boolean; revision?: number; onChange?: (id: string) => void;
}) {
  const [details, setDetails] = useState<GameSystemDetails | null>();
  const panelId = useId();
  const [tab, setTab] = useState<keyof typeof tabs>(copied ? "books" : "overview");
  const campaign = useLocation().state?.campaign as { id: string; systemId: string; name: string } | undefined;
  const [query, setQuery] = useState("");
  useEffect(() => {
    let active = true;
    systemsApi.get(id).then((result) => { if (active) setDetails(result); })
      .catch(() => { if (active) setDetails(null); });
    return () => { active = false; };
  }, [id, revision]);
  if (details === undefined) return <Loading>Загружаем систему…</Loading>;
  if (!details) return <ErrorMessage>Система недоступна. Обновите страницу или выберите другую систему.</ErrorMessage>;
  const { definition, toc } = details;
  const { name, edition, license, attribution } = definition.meta;
  const q = query.trim();
  const manual = !details.builtin && !definition.core && !definition.checks.length;
  const systemUrl = `/systems?system=${encodeURIComponent(id)}`;
  const source = (license || attribution) && <footer className="system-source muted">
    {license && <strong>Лицензия {license}</strong>}
    {attribution && <p>{attribution}</p>}
  </footer>;
  const search = !toc.length ? <EmptyState icon={<BookOpen size={24} />} action={play
    ? <Link to={systemUrl} target="_blank" rel="noopener">«Системы»</Link>
    : <Button variant="link" onClick={() => setTab("books")}>Открыть книги</Button>}>
    У этой системы нет разделов правил. Добавьте книгу.
  </EmptyState> : <>
    <SearchField label="Поиск по правилам" placeholder={play || tab === "rules" ? undefined : "Найти правило, например «ловкость»"}
      value={query} onChange={setQuery} maxLength={500} />
    {q ? <RuleSearch key={q} id={id} query={q} play={play} />
      : !play && tab === "overview" ? <RuleLinks items={toc} /> : <><h3>Оглавление</h3><small>Разделов · {toc.length}</small><RuleTree items={toc} /></>}
  </>;

  if (play) return <section className="system-view ui-stack">
    <h2>{name} {edition && <small className="muted">{edition}</small>}</h2>
    <Disclosure title="Краткие правила" defaultOpen={!toc.length}>
      <small className="muted">Из описания системы</small>
      {definition.core && <Markdown>{definition.core}</Markdown>}
      <Combat system={definition} play />
    </Disclosure>
    {manual && <Link to={systemUrl + "&edit=1"} target="_blank" rel="noopener">Описать вручную</Link>}
    {search}
    {source}
  </section>;

  return <section className="system-view ui-stack">
    <div className="ui-between">
      <div className="system-name">
        <h2 className="page-title">{name}</h2>
        <small className="ui-line">{details.builtin ? <><LockKeyhole size={14} />Встроенная · Только чтение</> : "Своя система"}</small>
      </div>
      {onChange && <SystemActions system={details} onChange={onChange} books={tab === "books"} onEdit={() => onEdit?.(details)} onCopy={onCopy} />}
    </div>
    <Tabs label="Разделы системы" options={tabs} value={tab} onChange={setTab} panelId={panelId} />
    <div role="tabpanel" aria-label={tabs[tab]} id={panelId} className={"ui-stack system-tab system-" + tab} tabIndex={0}>
      {tab === "overview" && <>
        <div className="ui-stack">
          <h2>О системе</h2>
          <div className="ui-panel">
            {edition.trim() && <Row>Редакция<span>{edition}</span></Row>}
            <Row>Книги<Button variant="link" onClick={() => setTab("books")}><BookOpen size={16} />
              {details.books.length ? "Открыть · " + details.books.length : "Нет книг"}</Button></Row>
            <Row>Порядок ходов<span title={definition.turnOrder.description}>{order[definition.turnOrder.kind]}</span></Row>
            <Row>Кампания{campaign?.systemId === id
              ? <Link className="ui-button ui-link" to={"/campaigns/" + campaign.id}>{campaign.name}</Link>
              : <Link className="ui-button ui-link" to="/">Выбрать кампанию</Link>}</Row>
          </div>
          <small className="muted">{tableSystem(id).description}</small>
          {manual && <Button variant="link" onClick={() => onEdit?.(details)}>Описать вручную</Button>}
        </div>
        <div className="ui-stack"><h2>Правила</h2>{search}</div>
        {definition.core && <Disclosure title="Коротко о правилах"><Markdown>{definition.core}</Markdown></Disclosure>}
        {definition.lexicon.length > 0 && <Disclosure title={"Словарик поиска · " + definition.lexicon.length}>
          <ul>{definition.lexicon.map(({ term, words }, i) => <li key={i}><strong>{term}</strong> — {words.join(", ")}</li>)}</ul>
        </Disclosure>}
        {source}
      </>}
      {tab === "rules" && <div className="ui-stack">{search}</div>}
      {tab === "books" && onChange && <>
        {copied && <small role="status">Копия создана. Чтобы играть по ней, выберите её в настройках кампании.</small>}
        <BookManager id={id} books={details.books} toc={toc} refresh={() => onChange(id)} />
      </>}
      {tab === "sheet" && <>
        {(["pc", "npc"] as const).map((kind) => <div key={kind} className="ui-stack">
          <h2>{kind === "pc" ? "Лист персонажа" : "Лист NPC"}</h2>
          {!definition.sheets[kind].length ? <small>Поля не заданы.</small> : <div className="ui-panel">
            {definition.sheets[kind].map((section, i) => <Row key={i}>{section.title}
              <span className="muted">{section.fields.map((field) => field.label).join(", ")}</span></Row>)}
          </div>}
        </div>)}
        <Combat system={definition} />
      </>}
    </div>
  </section>;
}
