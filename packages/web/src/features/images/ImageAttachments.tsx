import { useId, useRef } from "react";
import { ImagePlus, X } from "lucide-react";
import type { ImageAttachment } from "@master-ai/shared";
import { IconButton } from "../../ui/Controls.js";
import type { ImageDraft } from "./useImageDraft.js";
import { ImagePreview } from "./ImageViewer.js";

export function MessageImages({ images }: { images?: ImageAttachment[] }) {
  if (!images?.length) return null;
  return <div className="message-images">{images.map((image, index) => (
    <ImagePreview key={image.id} images={images} index={index} />
  ))}</div>;
}

export function ImageAttachments({ draft, disabled = false, compact = false }: { draft: ImageDraft; disabled?: boolean; compact?: boolean }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const hint = "или вставьте ⌘V / Ctrl+V · до 4 × 10 МБ";
  const choose = () => fileRef.current?.click();
  return <div className="image-attachments">
    {draft.items.length > 0 && <ul className="image-draft" aria-label="Прикреплённые изображения">
      {draft.items.map((image) => <li key={image.key}>
        {image.dataUrl ? <img src={image.dataUrl} alt={image.name} /> : <span className="image-reading">Читаю…</span>}
        <span className="image-draft-name" title={image.name}>{image.name}</span>
        <button type="button" className="image-remove" aria-label={`Убрать ${image.name}`} disabled={disabled} onClick={() => draft.remove(image.key)}><X size={13} /></button>
      </li>)}
    </ul>}
    <div className="image-attach-bar">
      {compact
        ? <IconButton label="Добавить изображение" title={"Выберите изображение " + hint} disabled={disabled}
            aria-describedby={hintId} onClick={choose}><ImagePlus size={16} /></IconButton>
        : <button type="button" className="btn-ghost image-attach-button" disabled={disabled}
            aria-describedby={hintId} onClick={choose}><ImagePlus size={14} /> Изображение</button>}
      <span id={hintId} className={compact ? "sr-only" : "image-paste-hint"}>{hint}</span>
      <input ref={fileRef} tabIndex={compact ? -1 : undefined} className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" multiple aria-label="Выбрать изображения" disabled={disabled} onChange={(e) => {
        if (e.target.files) draft.addFiles(e.target.files);
        e.target.value = "";
      }} />
    </div>
    {draft.error && <p className="image-error" role="alert">{draft.error}</p>}
  </div>;
}
