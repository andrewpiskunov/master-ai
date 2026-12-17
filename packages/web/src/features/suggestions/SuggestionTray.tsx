import { useEffect, useState } from "react";
import { Clock, Settings2, Sparkles } from "lucide-react";
import type { CombatState, LiveSettings, Suggestion } from "@master-ai/shared";
import { Button, IconButton } from "../../ui/Controls.js";
import { Modal } from "../../ui/Modal.js";
import { Popover } from "../../ui/Popover.js";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { SuggestionSettings } from "./SuggestionSettings.js";
import { awaits, describe } from "./suggestion-text.js";

// Управление помощником, которое нужно и без микрофона.
export type Helper = {
  settings: LiveSettings; saving: boolean; save(next: LiveSettings): void;
  busy: boolean; error: string; ask(): void;
  // Пустой ответ на просьбу «Подсказать». Без него кажется, что кнопка не сработала.
  nothing: boolean;
};

function find(id: string) {
  const card = document.querySelector<HTMLElement>(`[data-offer="${CSS.escape(id)}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.add("msg-flash");
  setTimeout(() => card.classList.remove("msg-flash"), 1600);
  card.querySelector<HTMLElement>("button, textarea, input")?.focus({ preventScroll: true });
}

function Chip({ item, go }: { item: Suggestion; go?(): void }) {
  const { icon: Icon, kind, title } = describe(item);
  return <button type="button" className="offer-chip" title={kind + " · " + title} onClick={() => { go?.(); find(item.id); }}>
    <Icon size={14} /><span className="sr-only">{kind} · </span><span>{title}</span>
  </button>;
}

// all — вместе со скрытыми из ленты: по ним считается, что пригодилось за сессию.
export function SuggestionTray({ items, all, combat, helper }: {
  items: Suggestion[]; all: Suggestion[]; combat?: CombatState; helper?: Helper | null;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const narrow = useMediaQuery("(max-width: 799px)");
  const waiting = items.filter((item) => awaits(item, Math.max(now, Date.parse(item.at)), combat)).reverse();
  const later = items.filter((item) => item.status === "later").reverse();
  if (!helper && !waiting.length && !later.length) return null;
  // Строка не растёт вместе с игрой: последние на виду, остальные — по нажатию.
  const room = narrow ? 2 : 3;
  const shown = waiting.slice(0, room);
  const rest = waiting.slice(room);
  const list = (title: string, rows: Suggestion[]) => (close: () => void) => <div className="ui-stack offer-list"><strong>{title}</strong>
    {rows.map((item) => <Chip key={item.id} item={item} go={close} />)}</div>;
  return <section className="offer-tray" aria-label="Предложения помощника">
    {!!waiting.length && <>
      <strong>Ждут решения · {waiting.length}</strong>
      <div className="offer-chips">{shown.map((item) => <Chip key={item.id} item={item} />)}</div>
      {!!rest.length && <Popover label={"Показать ещё · " + rest.length} trigger={"Ещё " + rest.length}>{list("Ждут решения", rest)}</Popover>}
    </>}
    {!!later.length && <Popover label={"Отложено · " + later.length} trigger={<><Clock size={14} />{later.length}</>}>
      {list("Отложено", later)}
    </Popover>}
    {helper && <div className="offer-helper">
      {helper.error ? <small role="alert">{helper.error}</small> : helper.nothing && !helper.busy && <small role="status">Пока добавить нечего</small>}
      <Button variant="link" disabled={helper.busy} onClick={helper.ask}><Sparkles size={14} />{helper.busy ? "Думаю…" : "Подсказать"}</Button>
      <IconButton label="Настройки помощника" onClick={() => setOpen(true)}><Settings2 size={16} /></IconButton>
    </div>}
    {open && helper && <Modal title="Настройки помощника" className="offer-modal" onClose={() => setOpen(false)}>
      <SuggestionSettings settings={helper.settings} saving={helper.saving} save={helper.save} items={all} />
    </Modal>}
  </section>;
}
