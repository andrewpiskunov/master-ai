import { useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { ChevronDown, ChevronUp, CircleAlert, Search, X } from "lucide-react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({ variant = "outline", className = "", ...props }: ButtonProps & {
  variant?: "primary" | "outline" | "link";
}) {
  return <button type="button" className={`ui-button ui-${variant} ${className}`} {...props} />;
}

export function IconButton({ label, className = "", ...props }: ButtonProps & { label: string }) {
  return <button type="button" className={"ui-button ui-icon " + className} aria-label={label} title={label} {...props} />;
}

export function Switch({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  return <button type="button" className="ui-switch" role="switch" aria-label={label} aria-checked={checked}
    disabled={disabled} onClick={() => onChange(!checked)} />;
}

type Choices<T extends string> = {
  label: string; options: Record<T, string>; value: T; onChange: (value: T) => void;
};

function Choices<T extends string>({ label, value, options, onChange, tabs, panelId }: Choices<T> & { tabs?: boolean; panelId?: string }) {
  const keys = Object.keys(options) as T[];
  return <div role={tabs ? "tablist" : "group"} aria-label={label} className={tabs ? "ui-tabs" : "ui-segments"}>
    {keys.map((key, index) => <button key={key} type="button" role={tabs ? "tab" : undefined}
      aria-controls={panelId} aria-selected={tabs ? key === value : undefined} aria-pressed={tabs ? undefined : key === value}
      tabIndex={key === value ? 0 : -1} onClick={() => onChange(key)} onKeyDown={(e) => {
        let next: number;
        switch (e.key) {
          case "ArrowRight": case "ArrowDown": next = (index + 1) % keys.length; break;
          case "ArrowLeft": case "ArrowUp": next = (index + keys.length - 1) % keys.length; break;
          case "Home": next = 0; break;
          case "End": next = keys.length - 1; break;
          default: return;
        }
        e.preventDefault();
        e.currentTarget.parentElement?.querySelectorAll("button")[next].focus();
        onChange(keys[next]);
      }}>{options[key]}</button>)}
  </div>;
}

export function Segments<T extends string>(props: Choices<T>) {
  return <Choices {...props} />;
}

export function Tabs<T extends string>(props: Choices<T> & { panelId?: string }) {
  return <Choices {...props} tabs />;
}

export function Row({ children, className = "", ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={"ui-row " + className} {...props}>{children}</div>;
}

export function Badge({ children, tone = "neutral" }: {
  children: ReactNode; tone?: "neutral" | "success" | "warning" | "blue";
}) {
  return <span className={"ui-badge ui-" + tone}>{children}</span>;
}

export function EmptyState({ children, icon = <Search size={24} />, action }: {
  children: ReactNode; icon?: ReactNode; action?: ReactNode;
}) {
  return <div className="ui-empty">{icon}<span>{children}</span>{action}</div>;
}

export function ErrorMessage({ children }: { children: ReactNode }) {
  return <div className="ui-error" role="alert"><CircleAlert size={16} /><div>{children}</div></div>;
}

export function Loading({ children }: { children: ReactNode }) {
  return <div className="ui-loading ui-panel" role="status">{children}<div /><div /></div>;
}

export function SearchField({ label, placeholder, value, onChange, maxLength, ...input }: Pick<InputHTMLAttributes<HTMLInputElement>, "autoFocus" | "aria-describedby" | "onKeyDown"> & {
  label: string; placeholder?: string; value: string; onChange: (value: string) => void; maxLength?: number;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return <div className="ui-search">
    <Search size={18} />
    <input {...input} ref={ref} type="search" aria-label={label} value={value} maxLength={maxLength}
      placeholder={placeholder ?? label} onChange={(e) => onChange(e.target.value)} />
    {value && <IconButton label="Очистить поиск" onClick={() => { onChange(""); ref.current?.focus(); }}><X size={16} /></IconButton>}
  </div>;
}

export function Disclosure({ title, children, defaultOpen = false }: {
  title: ReactNode; children: ReactNode; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return <div className="ui-panel">
    <button className="ui-row" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <strong>{title}</strong>{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
    </button>
    <div hidden={!open} id={id} className="ui-disclosure">{open && children}</div>
  </div>;
}

export function Wave() {
  return <span aria-hidden="true" className="ui-wave">
    {[6, 14, 9, 18, 12, 6, 12].map((height, i) => <i key={i} style={{ height }} />)}
  </span>;
}

export function Slider({ label, value, max = 1, step = 0.01, onChange }: {
  label: string; value: number; max?: number; step?: number | "any"; onChange: (value: number) => void;
}) {
  return <input type="range" className="ui-slider" aria-label={label} disabled={!max} min={0} max={max}
    value={Math.min(max, value)} step={step} onChange={(e) => onChange(e.target.valueAsNumber)}
    style={{ "--filled": (max ? Math.min(value / max, 1) * 100 : 0) + "%" } as React.CSSProperties} />;
}
