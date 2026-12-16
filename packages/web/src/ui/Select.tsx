import { useId, useRef, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Flyout } from "./Popover.js";

export interface SelectOption { value: string; label: string; disabled?: boolean }

export function Select({
  value, options, onChange, id, ariaLabel, placeholder = "—", tag = false, dotColor, disabled,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  tag?: boolean;
  dotColor?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value);
  return (
    <span className={tag ? "select select-tag" : "select"}>
      <button type="button" ref={ref} id={id} aria-label={ariaLabel} disabled={disabled || !options.length}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        className="ui-button ui-outline select-trigger" title={current?.label} value={value}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); }
        }}>
        {dotColor && <span className="select-dot" style={{ background: dotColor }} />}
        <span className={current ? "select-value" : "select-value muted"}>{current?.label ?? placeholder}</span>
        <ChevronsUpDown size={14} className="muted" />
      </button>
      {open && <Flyout anchor={ref} role="listbox" id={listId} label={ariaLabel ?? current?.label ?? placeholder}
        close={() => setOpen(false)}>
        {options.map((o) => (
          <button type="button" key={o.value} role="option" aria-selected={o.value === value}
            disabled={o.disabled} onClick={() => { setOpen(false); onChange(o.value); }}>
            {o.value === value && <Check size={16} />}{o.label}
          </button>
        ))}
      </Flyout>}
    </span>
  );
}
