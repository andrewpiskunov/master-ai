import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Ellipsis } from "lucide-react";
import { useOverlay } from "./overlay.js";

type Kind = "dialog" | "menu" | "listbox";

export function Flyout({ anchor, children, role, label, id, close }: {
  anchor: RefObject<HTMLElement>; children: ReactNode; role: Kind; label: string; id: string; close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const typed = useRef({ prefix: "", at: 0 });
  useLayoutEffect(() => {
    const popup = ref.current!;
    const trigger = anchor.current!;
    function place() {
      const rect = trigger.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      const below = height - rect.bottom - 20;
      const above = rect.top - 20;
      if (role === "listbox") popup.style.minWidth = Math.min(rect.width, width - 24) + "px";
      popup.style.maxHeight = Math.max(100, below, above) + "px";
      const top = below < popup.offsetHeight && above > below ? rect.top - popup.offsetHeight - 8 : rect.bottom + 8;
      popup.style.left = Math.max(12, Math.min(rect.left, width - popup.offsetWidth - 12)) + "px";
      popup.style.top = Math.max(12, Math.min(top, height - popup.offsetHeight - 12)) + "px";
    }
    place();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    observer?.observe(popup);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [anchor, role]);
  useOverlay(ref, close, anchor);

  return createPortal(<div ref={ref} tabIndex={-1} role={role} aria-label={label} id={id} className="ui-flyout"
    onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
      if (role === "dialog") return;
      const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
      if (!items.length) return;
      const index = items.findIndex((el) => el === document.activeElement);
      let next: number;
      switch (e.key) {
        case "ArrowUp": case "ArrowLeft": next = (index + items.length - 1) % items.length; break;
        case "ArrowDown": case "ArrowRight": next = (index + 1) % items.length; break;
        case "Home": next = 0; break;
        case "End": next = items.length - 1; break;
        default: {
          if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return;
          const now = Date.now();
          const prefix = (now - typed.current.at < 650 ? typed.current.prefix : "") + e.key.toLowerCase();
          typed.current = { prefix, at: now };
          next = items.findIndex((el) => el.textContent?.trim().toLowerCase().startsWith(prefix));
        }
      }
      e.preventDefault();
      items[next]?.focus();
    }}>{children}</div>, document.body);
}

type TriggerProps = { label: string; trigger?: ReactNode; disabled?: boolean };
function Popup({ label, trigger, disabled, children, role }: TriggerProps & {
  role: "menu" | "dialog"; children: (close: () => void) => ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  function close() {
    // Действие может открыть окно с автофокусом до размонтирования меню.
    ref.current?.focus({ preventScroll: true });
    setOpen(false);
  }
  return <>
    <button ref={ref} type="button" className={trigger ? "ui-button ui-outline" : "ui-button ui-icon"}
      aria-label={label} title={label} aria-haspopup={role} aria-controls={open ? id : undefined}
      aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}
      onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}>
      {trigger ?? <Ellipsis size={16} />}
    </button>
    {open && <Flyout anchor={ref} role={role} label={label} close={() => setOpen(false)} id={id}>{children(close)}</Flyout>}
  </>;
}

export function Popover({ children, ...props }: TriggerProps & { children: ReactNode | ((close: () => void) => ReactNode) }) {
  return <Popup {...props} role="dialog">{(close) => typeof children === "function" ? children(close) : children}</Popup>;
}

export function Menu({ items, ...props }: TriggerProps & {
  items: { label: string; onClick: () => void; icon?: ReactNode; danger?: boolean; disabled?: boolean }[];
}) {
  return <Popup {...props} role="menu">{(close) => items.map((item) =>
    <button type="button" role="menuitem" className={item.danger ? "ui-danger" : ""} key={item.label}
      disabled={item.disabled} onClick={() => { close(); item.onClick(); }}>{item.icon}{item.label}</button>)}</Popup>;
}
