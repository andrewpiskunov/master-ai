import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { RuleHeading, RuleHit, SystemRule } from "@master-ai/shared";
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
  return <Markdown textOnly={!!rule.bookId}>{rule.text}</Markdown>;
}

export type Selection = {
  excluded: Set<string>;
  toggle: (items: RuleHeading[], checked: boolean) => void;
};

function Check({ items, label, selection }: { items: RuleHeading[]; label: string; selection: Selection }) {
  const count = items.filter((r) => !selection.excluded.has(r.id)).length;
  return <input type="checkbox" aria-label={label} checked={count === items.length}
    ref={(el) => { if (el) el.indeterminate = count > 0 && count < items.length; }}
    onChange={(e) => selection.toggle(items, e.target.checked)} />;
}

// inChapter — список внутри раскрытой главы, её название уже стоит выше.
export function RuleList({ items, selection, inChapter = false }: {
  items: (RuleHeading | RuleHit)[]; selection?: Selection; inChapter?: boolean;
}) {
  const [opened, setOpened] = useState("");
  return <ul className="rules-list">
    {items.map((item) => {
      const expanded = item.id === opened;
      const title = item.path.slice(inChapter && item.path.length > 1 ? 1 : 0).join(" → ");
      const Icon = expanded ? ChevronDown : ChevronRight;
      return <li key={item.id}>
        <div className="rule-row">
          {selection && <Check items={[item]} label={title} selection={selection} />}
          <button type="button" className="btn-ghost rule-heading" aria-expanded={expanded} onClick={() => setOpened(expanded ? "" : item.id)}>
            <Icon size={16} aria-hidden="true" />
            <span>{"snippet" in item && item.bookTitle && <small className="rule-book">{item.bookTitle}</small>}
              {title}</span>
            {item.page !== null && <span className="muted rule-page">стр. {item.page}</span>}
          </button>
        </div>
        {expanded ? <FullRule {...item} /> : "snippet" in item && <p className="muted rule-snippet">{item.snippet}</p>}
      </li>;
    })}
  </ul>;
}

function group(items: RuleHeading[], by: (r: RuleHeading) => string) {
  const groups = new Map<string, RuleHeading[]>();
  for (const item of items) {
    const key = by(item);
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return [...groups];
}

function Group({ title, items, children, selection }: {
  title: string; items: RuleHeading[]; children: ReactNode; selection?: Selection;
}) {
  const [open, setOpen] = useState(false);
  const Icon = open ? ChevronDown : ChevronRight;
  return <div className="rule-group">
    <div className="rule-row">
      {selection && <Check items={items} label={`Глава «${title}»`} selection={selection} />}
      <button type="button" className="btn-ghost rule-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon size={16} aria-hidden="true" />{title}<span className="muted rule-page">{items.length}</span>
      </button>
    </div>
    {open && <div className="rule-children">{children}</div>}
  </div>;
}

export function Chapters({ items, selection }: { items: RuleHeading[]; selection?: Selection }) {
  const chapters = useMemo(() => group(items, (r) => r.path[0]), [items]);
  return <div className="rules-list">
    {chapters.map(([title, rules]) => rules.length === 1 && rules[0].path.length === 1
      ? <RuleList key={title} items={rules} selection={selection} />
      : <Group key={title} title={title} items={rules} selection={selection}>
        <RuleList items={rules} selection={selection} inChapter />
      </Group>)}
  </div>;
}

export function RuleTree({ items }: { items: RuleHeading[] }) {
  const books = useMemo(() => group(items, (r) => r.bookId ?? ""), [items]);
  return <div className="rules-list">
    {books.map(([key, rules]) => <Group key={key} title={rules[0].bookTitle ?? "Комплект системы"} items={rules}>
      <Chapters items={rules} />
    </Group>)}
  </div>;
}
