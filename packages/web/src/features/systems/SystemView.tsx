import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { GameSystem, GameSystemDetails, RuleHit } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Markdown } from "../../ui/Markdown.js";
import { RuleList, RuleTree } from "./RuleTree.js";
import { BookManager } from "./BookManager.js";
import { SystemActions } from "./SystemEditor.js";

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

function Description({ system, play }: { system: GameSystem; play?: boolean }) {
  return (
    <>
      {system.core && <><h3>Выжимка</h3><Markdown>{system.core}</Markdown></>}
      <h3>Порядок ходов</h3>
      <p>{system.turnOrder.description || { initiative: "По инициативе", sides: "По сторонам", free: "Свободный" }[system.turnOrder.kind]}</p>
      {system.checks.length > 0 && <h3>Проверки</h3>}
      {system.checks.map((check) => (
        <details key={check.id} open={play}>
          <summary>{check.name} · {check.kind === "pool" ? `пул d${check.die}, успех с ${check.successAt}` : check.kind === "under" ? `${check.dice} не выше значения` : check.dice}</summary>
          <p>{check.when} {check.basis}</p>
          <ul>{check.outcomes.map((o) => (
            <li key={o.id}>
              {check.kind === "bands" && check.bands.filter((b) => b.outcome === o.id).map((b) => `${b.min ?? "−∞"}…${b.max ?? "+∞"} · `)}
              <strong>{o.name}</strong> {o.description}
            </li>
          ))}</ul>
        </details>
      ))}
      {!play && system.lexicon.length > 0 && <details>
        <summary>Словарик поиска · {system.lexicon.length}</summary>
        <ul>{system.lexicon.map(({ term, words }, i) => <li key={i}><strong>{term}</strong> — {words.join(", ")}</li>)}</ul>
      </details>}
      {system.tracks.length > 0 && <h3>Шкалы</h3>}
      {system.tracks.map((t) => (
        <p key={t.id}><strong>{t.name}</strong> · {t.kind === "number" ? "число" : t.kind === "boxes" ? "клетки" : "часы"} · {t.direction === "down" ? `от ${t.max ?? "максимума"} до нуля` : t.max ? `до ${t.max}` : "до максимума"}<br />{t.atLimit}</p>
      ))}
    </>
  );
}

export function SystemView({ id, play = false, revision, onChange, onEdit, onCopy }: {
  onEdit?: (details: GameSystemDetails) => void; onCopy?: (id: string) => void;
  id: string; play?: boolean; revision?: number; onChange?: (id: string) => void;
}) {
  const [details, setDetails] = useState<GameSystemDetails | null>();
  const [query, setQuery] = useState("");
  useEffect(() => {
    let active = true;
    systemsApi.get(id).then((result) => { if (active) setDetails(result); })
      .catch(() => { if (active) setDetails(null); });
    return () => { active = false; };
  }, [id, revision]);
  if (details === undefined) return <p role="status">Загружаем систему…</p>;
  if (!details) return <p role="alert">Система недоступна. Обновите страницу или выберите другую систему.</p>;
  const { definition, toc } = details;
  const { name, edition, license, attribution } = definition.meta;
  const q = query.trim();
  const manual = !details.builtin && !definition.core && !definition.checks.length;
  const systemUrl = `/systems?system=${encodeURIComponent(id)}`;
  return (
    <section className="system-view">
      <h2>{name} {edition && <small className="muted">{edition}</small>}</h2>
      {onChange && <SystemActions system={details} onChange={onChange} onEdit={() => onEdit?.(details)} onCopy={onCopy} />}
      {onChange && <BookManager id={id} books={details.books} refresh={() => onChange(id)} />}
      {play ? <details className="quick-rules" open={!toc.length}>
        <summary>Краткие правила</summary>
        <small className="muted">Из описания системы</small>
        <Description system={definition} play />
      </details> : <Description system={definition} />}
      {manual && (play
        ? <Link to={systemUrl + "&edit=1"} target="_blank" rel="noopener">Описать вручную</Link>
        : <button className="btn-ghost" onClick={() => onEdit?.(details)}>Описать вручную</button>)}
      {!toc.length ? <p className="muted">У этой системы нет разделов правил. Добавьте книгу
        {play && <> на странице <Link to={systemUrl} target="_blank" rel="noopener">«Системы»</Link></>}.</p> : (
        <>
          {play && <input type="search" aria-label="Поиск по правилам" placeholder="Поиск по правилам" maxLength={500} value={query} onChange={(e) => setQuery(e.target.value)} />}
          {q ? <RuleSearch key={q} id={id} query={q} /> : <><h3>Оглавление</h3><RuleTree items={toc} /></>}
        </>
      )}
      {(license || attribution) && <footer className="system-source muted">
        {license && <strong>Лицензия {license}</strong>}
        {attribution && <p>{attribution}</p>}
      </footer>}
    </section>
  );
}
