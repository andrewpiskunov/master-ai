import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { IconButton } from "./Controls.js";
import { useOverlay } from "./overlay.js";

export function Modal({ title, onClose, children, className = "", footer, role = "dialog" }: {
  role?: "dialog" | "alertdialog";
  title: string; onClose: () => void; children: ReactNode; className?: string; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // В старых окнах галереи уже есть собственные кнопки, ловушка фокуса и блокировка прокрутки.
  const ownControls = className === "entity-image-picker" || className === "campaign-cover-picker";
  useOverlay(ref, onClose, undefined, ownControls);
  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} tabIndex={-1} className={("modal " + className).trim()} role={role} aria-modal="true"
        aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="modal-heading">
          <h2 className="modal-title">{title}</h2>
          {!ownControls && <IconButton label="Закрыть" onClick={onClose}><X size={16} /></IconButton>}
        </header>
        {children}
        {footer && <footer className="modal-actions">{footer}</footer>}
      </div>
    </div>
  );
}
