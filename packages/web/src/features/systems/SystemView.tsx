import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { GameSystem, GameSystemDetails, RuleHeading, RuleHit, SystemRule } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Markdown } from "../../ui/Markdown.js";

function FullRule({ systemId, id }: RuleHeading) {
  const [rule, setRule] = useState<SystemRule | null>();
  useEffect(() => {
    let active = true;
    systemsApi.rule(systemId, id).then((result) => { if (active) setRule(result); })
      .catch(() => { if (active) setRule(null); });
    return () => { active = false; };
  }, [systemId, id]);
  if (rule === undefined) return <p role="status">Открываем раздел…</p>;
  if (!rule) return <p role="alert">Не удалось загрузить текст. Откройте раздел ещё раз.</p>;
  return <Markdown>{rule.text}</Markdown>;
}

function RuleList({ items }: { items: (RuleHeading | RuleHit)[] }) {
  const [opened, setOpened] = useState("");
  return (
    <ul className="rules-list">
      {items.map((item) => {
        const expanded = item.id === opened;
        const Icon = expanded ? ChevronDown : ChevronRight;
        return (
          <li key={item.id}>
            <button type="button" className="btn-ghost rule-heading" aria-expanded={expanded} onClick={() => setOpened(expanded ? "" : item.id)}>
              <Icon size={16} aria-hidden="true" />
              <span>{item.path.join(" → ")}</span>
              {item.page !== null && <span className="muted rule-page">стр. {item.page}</span>}
            </button>
            {expanded ? <FullRule {...item} /> : "snippet" in item && <p className="muted rule-snippet">{item.snippet}</p>}
          </li>
        );
      })}
    </ul>
  );
}

function RuleSearch({ id, query }: { id: string; query: string }) {
  const [hits, setHits] = useState<RuleHit[] | null>();
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      systemsApi.search(id, query).then((results) => { if (active) setHits(results); })
        .catch(() => { if (active) setHits(null); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [id, query]);
  if (hits === undefined) return <p role="status">Ищем правила…</p>;
  if (!hits) return <p role="alert">Поиск не удался. Повторите запрос или откройте оглавление.</p>;
  if (!hits.length) return <p role="status">Совпадений нет. Попробуйте другое слово.</p>;
  return <RuleList items={hits} />;
}

function Description({ system }: { system: GameSystem }) {
  return (
    <>
      {system.core && <><h3>Выжимка</h3><Markdown>{system.core}</Markdown></>}
      <h3>Порядок ходов</h3>
      <p>{system.turnOrder.description}</p>
      {system.checks.length > 0 && <h3>Проверки</h3>}
      {system.checks.map((check) => (
        <details key={check.id}>
          <summary>{check.name} · {check.kind === "pool" ? `пул d${check.die}, успех с ${check.successAt}` : check.dice}</summary>
          <p>{check.when} {check.basis}</p>
          <ul>{check.outcomes.map((o) => (
            <li key={o.id}>
              {check.kind === "bands" && check.bands.filter((b) => b.outcome === o.id).map((b) => `${b.min ?? "−∞"}…${b.max ?? "+∞"} · `)}
              <strong>{o.name}</strong> {o.description}
            </li>
          ))}</ul>
        </details>
      ))}
      {system.tracks.length > 0 && <h3>Шкалы</h3>}
      {system.tracks.map((t) => (
        <p key={t.id}><strong>{t.name}</strong> · {t.kind === "number" ? "число" : t.kind === "boxes" ? "клетки" : "часы"} · {t.direction === "down" ? "до нуля" : t.max ? `до ${t.max}` : "до максимума"}<br />{t.atLimit}</p>
      ))}
    </>
  );
}

export function SystemView({ id, play = false }: { id: string; play?: boolean }) {
  const [details, setDetails] = useState<GameSystemDetails | null>();
  const [query, setQuery] = useState("");
  useEffect(() => {
    let active = true;
    systemsApi.get(id).then((result) => { if (active) setDetails(result); })
      .catch(() => { if (active) setDetails(null); });
    return () => { active = false; };
  }, [id]);
  if (details === undefined) return <p role="status">Загружаем систему…</p>;
  if (!details) return <p role="alert">Система недоступна. Обновите страницу или выберите другую систему.</p>;
  const { definition, toc } = details;
  const { name, edition, license, attribution } = definition.meta;
  const q = query.trim();
  return (
    <section className="system-view">
      <h2>{name} {edition && <small className="muted">{edition}</small>}</h2>
      {!play && <Description system={definition} />}
      {!toc.length ? <p className="muted">У этой системы нет разделов правил.</p> : (
        <>
          {play && <input type="search" aria-label="Поиск по правилам" placeholder="Поиск по правилам" maxLength={500} value={query} onChange={(e) => setQuery(e.target.value)} />}
          {q ? <RuleSearch key={q} id={id} query={q} /> : <><h3>Оглавление</h3><RuleList items={toc} /></>}
        </>
      )}
      {(license || attribution) && <footer className="system-source muted">
        {license && <strong>Лицензия {license}</strong>}
        {attribution && <p>{attribution}</p>}
      </footer>}
    </section>
  );
}
