import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check as Tick, Minus, ChevronDown, ChevronRight } from "lucide-react";
import type { RuleHeading, RuleHit, SystemRule } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Button, ErrorMessage } from "../../ui/Controls.js";
import { Markdown } from "../../ui/Markdown.js";

export function FullRule({ systemId, id, selection }: RuleHeading & { selection?: Selection }) {
  const [rule, setRule] = useState<SystemRule | null>();
  useEffect(() => {
    let active = true;
    systemsApi.rule(systemId, id).then((result) => { if (active) setRule(result); })
      .catch(() => { if (active) setRule(null); });
    return () => { active = false; };
  }, [systemId, id]);
  if (rule === undefined) return <p role="status">Открываем раздел…</p>;
  if (!rule) return <ErrorMessage>Не удалось загрузить текст. Откройте раздел ещё раз.</ErrorMessage>;
  return <>
    {selection && <Button variant="link" onClick={() => selection.edit(rule)}>Править раздел</Button>}
    <Markdown textOnly={!!rule.bookId}>{rule.text}</Markdown>
  </>;
}

export type Selection = {
  excluded: Set<string>;
  opened: string | null;
  chapter?: string | null;
  open: (id: string | null, chapter?: string | null) => void;
  edit: (rule: SystemRule) => void;
  toggle: (items: RuleHeading[], checked: boolean) => void;
};

function Check({ items, label, selection }: { items: RuleHeading[]; label: string; selection: Selection }) {
  const count = items.filter((r) => !selection.excluded.has(r.id)).length;
  const checked = count === items.length;
  return <button type="button" className="chapter-check" role="checkbox" aria-label={label}
    aria-checked={count && !checked ? "mixed" : checked} onClick={() => selection.toggle(items, !checked)}>
    {checked ? <Tick size={14} /> : count > 0 && <Minus size={14} />}
  </button>;
}

// В черновике могут быть тысячи глав или одна глава с тысячами фрагментов.
function useDraftPage<T>(items: T[], selection: Selection | undefined, contains: (item: T, id: string) => boolean) {
  const size = 100;
  const [offset, setOffset] = useState(() => {
    const id = selection?.opened ?? selection?.chapter;
    const index = id ? items.findIndex((item) => contains(item, id)) : 0;
    return Math.max(0, Math.floor(index / size) * size);
  });
  if (!selection || items.length <= size) return { page: items, controls: null };
  return {
    page: items.slice(offset, offset + size),
    controls: <div className="book-actions">
      <Button variant="link" disabled={!offset} onClick={() => setOffset(offset - size)}>Назад</Button>
      <span>{offset + 1}–{Math.min(items.length, offset + size)} из {items.length}</span>
      <Button variant="link" disabled={offset + size >= items.length} onClick={() => setOffset(offset + size)}>Дальше</Button>
    </div>,
  };
}

// inChapter — список внутри раскрытой главы, её название уже стоит выше.
export function RuleList({ items, selection, inChapter = false }: {
  items: (RuleHeading | RuleHit)[]; selection?: Selection; inChapter?: boolean;
}) {
  const [opened, setOpened] = useState("");
  const { page, controls } = useDraftPage(items, selection, (item, id) => item.id === id);
  return <>{controls}<ul className="rules-list">
    {page.map((item) => {
      const expanded = item.id === (selection ? selection.opened : opened);
      const title = item.path.slice(inChapter && item.path.length > 1 ? 1 : 0).join(" → ");
      const Icon = expanded ? ChevronDown : ChevronRight;
      return <li key={item.id}>
        <div className="rule-row">
          {selection && <Check items={[item]} label={title} selection={selection} />}
          <button type="button" className="btn-ghost rule-heading" aria-expanded={expanded} onClick={() => {
            if (selection) selection.open(expanded ? null : item.id, inChapter ? items[0].id : null);
            else setOpened(expanded ? "" : item.id);
          }}>
            <Icon size={16} aria-hidden="true" />
            <span>{"snippet" in item && item.bookTitle && <small className="rule-book">{item.bookTitle}</small>}
              {title}</span>
            {item.page !== null && <span className="muted rule-page">стр. {item.page}</span>}
          </button>
        </div>
        {expanded ? <FullRule {...item} selection={selection} /> : "snippet" in item && <p className="muted rule-snippet">{item.snippet}</p>}
      </li>;
    })}
  </ul></>;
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
  const [open, setOpen] = useState(() => items.some((item) => item.id === (selection?.opened ?? selection?.chapter)));
  const Icon = open ? ChevronDown : ChevronRight;
  return <div className="rule-group">
    <div className="rule-row">
      {selection && <Check items={items} label={`Глава «${title}»`} selection={selection} />}
      <button type="button" className="btn-ghost rule-heading" aria-expanded={open} onClick={() => {
        setOpen(!open);
        if (!open) selection?.open(null, items[0].id);
        else if (items.some((item) => item.id === (selection?.opened ?? selection?.chapter))) selection?.open(null);
      }}>
        <Icon size={16} aria-hidden="true" />{title}<span className="muted rule-page">{items.length}</span>
      </button>
    </div>
    {open && <div className="rule-children">{children}</div>}
  </div>;
}

export function Chapters({ items, selection }: { items: RuleHeading[]; selection?: Selection }) {
  const chapters = useMemo(() => group(items, (r) => r.path[0]), [items]);
  const { page, controls } = useDraftPage(chapters, selection, ([, rules], id) => rules.some((rule) => rule.id === id));
  return <div className="rules-list">
    {controls}
    {page.map(([title, rules]) => rules.length === 1 && rules[0].path.length === 1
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
