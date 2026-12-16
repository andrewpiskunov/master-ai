import { useEffect, useState } from "react";
import type { ActiveSystem, CombatState, Document, RuleHit, Utterance } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { matchMentions, prepareMentions } from "../../lib/mentions.js";
import { cardNames, cardTracks } from "./SceneCombat.js";
import { relevantRules, type SpeechCue } from "./speech-cue.js";

function mentions(text: string, cards: Document[]) {
  const names = prepareMentions(cards.map(({ title, type, id }) => ({ title, type, href: id })));
  const ids = matchMentions(text, names).flatMap((m) => m.hrefs ?? (m.href ? [m.href] : []));
  // Для коротких русских имён и названий допускаем падежное окончание.
  const tokens = text.toLowerCase().match(/[а-яё]+/g) ?? [];
  const matches = cards.filter((card) => {
    const title = card.title.toLowerCase().trim();
    if (ids.includes(card.id)) return true;
    if (!/^[а-яё]{4,}$/.test(title)) return false;
    const stem = title.replace(/[аяьй]$/, "");
    return tokens.some((w) => w.startsWith(stem) && /^(а|у|е|ы|и|ю|ом|ем|ой|ей)$/.test(w.slice(stem.length)));
  });
  const twin = matches.find((card, i) => matches.some((d, j) => j !== i && d.title.toLowerCase() === card.title.toLowerCase()));
  return (twin ? matches.filter((d) => d.title.toLowerCase() === twin.title.toLowerCase()) : matches).slice(0, 2);
}

export function LocalHint({ line, cue, expires, documents, combat, system, openCard }: {
  line: Utterance; cue: SpeechCue; expires: number; documents: Document[]; combat: CombatState;
  system?: ActiveSystem; openCard?: (id: string) => void;
}) {
  const [hits, setHits] = useState<RuleHit[]>([]);
  const [expired, setExpired] = useState(() => Date.now() >= expires);
  const [expanded, setExpanded] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);
  useEffect(() => {
    if (expired || !system || !cue.query) return;
    let active = true;
    systemsApi.search(system.id, cue.query).then((rules) => {
      if (active) setHits(relevantRules(rules, cue).slice(0, 2));
    }).catch(() => { /* При недоступной книге остаются карточки. */ });
    return () => { active = false; };
  }, [system, cue, expired]);
  if (expired) return null;
  const cards = documents.filter((d) => ["pc", "npc", "location", "item", "scene"].includes(d.type));
  const found = mentions(line.text, cards);
  const actor = cards.find((d) => d.id === line.characterId);
  if (!found.length && actor && cue.query) found.push(actor);
  const term = !hits.length && cue.terms[0];
  if (!found.length && !hits.length && !term) return null;
  const nameOf = cardNames(cards);
  const twins = found.length === 2 && found[0].title.toLowerCase() === found[1].title.toLowerCase();
  const rules = hits.slice(0, twins ? 0 : found.length ? 1 : 2);
  return <div className="live-row live-local" role="status" title={line.text}>
    <strong>Возможно подходит</strong>
    <span className="muted live-phrase">«{line.text}»</span>
    {!twins && term && <span>Словарик · {term}</span>}
    {rules.map((hit) => <button key={hit.id} type="button" className="btn-ghost"
      title={hit.path.join(" → ")} aria-expanded={expanded === hit.id} onClick={() => setExpanded(expanded === hit.id ? "" : hit.id)}>
      {hit.bookTitle || system?.definition.meta.name} · {hit.path.at(-1)}{hit.page != null && " · с. " + hit.page}
    </button>)}
    {found.slice(0, !twins && term ? 1 : 2 - rules.length).map((doc) => {
      const { source, values } = cardTracks(doc, combat, system);
      return <button key={doc.id} type="button" className="btn-ghost" onClick={() => openCard?.(doc.id)}>
        {[source, nameOf(doc), values[0]].filter(Boolean).join(" · ")}
      </button>;
    })}
    {rules.map((hit) => expanded === hit.id && <div className="live-rule" key={hit.id}>{hit.snippet}</div>)}
  </div>;
}
