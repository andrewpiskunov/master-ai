import { useState } from "react";
import type { SheetPreview } from "@master-ai/shared";
import { Button, Row, Switch } from "../../ui/Controls.js";
import { Modal } from "../../ui/Modal.js";
import "./SheetTransferDialog.css";

export function SheetTransferDialog({ preview, busy, onCancel, onChoose }: {
  preview: SheetPreview;
  busy: boolean;
  onCancel: () => void;
  onChoose: (ids: string[]) => void;
}) {
  const [selected, setSelected] = useState(() => preview.cards.filter((card) => card.pairs.length).map((card) => card.id));
  return <Modal title="Листы при смене системы" className="sheet-transfer" onClose={() => { if (!busy) onCancel(); }}>
    <p>Заполнено листов — {preview.cards.length}. Проверьте соответствие полей и выберите карточки.</p>
    <p className="muted">Исходные листы и заполненные поля новой системы сохранятся при любом выборе. Значения из боя не переносятся.</p>
    {preview.cards.map(({ id, title, pairs, skipped }) => <section key={id}>
      <Row><strong>{title}</strong>
        <Switch label={title} disabled={busy || !pairs.length} checked={selected.includes(id)}
          onChange={(checked) => setSelected(checked ? [...selected, id] : selected.filter((item) => item !== id))} />
      </Row>
      {pairs.map((pair, index) => <div key={index}>{pair}</div>)}
      {skipped.map((reason, index) => <div className="muted" key={index}>Пропуск · {reason}</div>)}
    </section>)}
    <div className="modal-actions">
      <Button variant="primary" disabled={busy || !selected.length} onClick={() => onChoose(selected)}>Перенести совместимые поля</Button>
      <Button variant="link" disabled={busy} onClick={() => onChoose([])}>Начать с пустыми</Button>
      <Button variant="link" autoFocus disabled={busy} onClick={onCancel}>Отмена</Button>
    </div>
  </Modal>;
}
