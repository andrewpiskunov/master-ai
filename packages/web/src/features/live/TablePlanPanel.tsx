import { useState } from "react";
import { Check, Undo2 } from "lucide-react";
import { combatChanges, type CombatState, type TableAction } from "@master-ai/shared";
import { Button } from "../../ui/Controls.js";

export type SaveCombat = (before: CombatState, after: CombatState) => Promise<boolean>;

export type PinControl = { ids: string[]; save: (id: string, value: boolean) => Promise<boolean> };
export type AppliedChange = ReturnType<typeof combatChanges>;

export function UndoChange({ saved, combat, change, close }: {
  saved: AppliedChange; combat?: CombatState; change: SaveCombat; close(undone?: boolean): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!busy && JSON.stringify(saved.after) !== JSON.stringify(combat)) return null;
  return <section className="table-actions ui-panel" aria-label="Изменения боя">
    <strong className="ui-line"><Check size={16} />Бой обновлён</strong>
    {saved.changes.map((text, index) => <span key={index}>{text}</span>)}
    <div className="live-row">
      <Button variant="link" disabled={busy} onClick={async () => {
        setBusy(true);
        try {
          if (await change(saved.after, saved.before)) close(true);
          else setError(true);
        } finally { setBusy(false); }
      }}><Undo2 size={14} />Отменить изменения</Button>
      <Button variant="link" disabled={busy} onClick={() => close()}>Закрыть</Button>
    </div>
    {error && <small role="alert">Не удалось отменить изменение. Проверьте трекер.</small>}
  </section>;
}

// Итог, который назвали за столом или который выпал на кубе. Пересчитать его может
// только мастер, поэтому предложение живёт, пока бой остаётся прежним.
export function TrackOffer({ actions, combat, change, applied, dismiss }: {
  actions: TableAction[]; combat: CombatState; change: SaveCombat;
  applied(change: AppliedChange): void; dismiss(): void;
}) {
  const [preview] = useState(() => combatChanges(combat, actions));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stale = JSON.stringify(preview.before) !== JSON.stringify(combat);
  if (!preview.changes.length) return null;
  async function commit() {
    if (stale || busy) return;
    setBusy(true);
    setError("");
    try {
      if (await change(preview.before, preview.after)) { applied(preview); dismiss(); }
      else setError("Изменения не сохранены. Проверьте бой.");
    } finally { setBusy(false); }
  }
  return <section className="table-actions ui-panel" aria-label="Изменения боя">
    <strong className="ui-line">Предлагаю обновить бой</strong>
    {preview.changes.map((text, index) => <span key={index}>{text}</span>)}
    {!busy && stale && <small>Трекер уже изменился. Проверьте актуальные значения во вкладке «Бой».</small>}
    {error && <small role="alert">{error}</small>}
    <div className="live-row">
      {!stale && <Button disabled={busy} onClick={() => void commit()} variant="primary">
        Применить изменения</Button>}
      <Button variant="link" disabled={busy} onClick={dismiss}>{stale ? "Закрыть" : "Пропустить"}</Button>
    </div>
  </section>;
}
