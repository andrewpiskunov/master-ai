import { useState } from "react";
import { Check, Undo2 } from "lucide-react";
import { AUDIO_SCENES, combatChanges, type CombatState, type Document, type TablePlan } from "@master-ai/shared";
import { Button } from "../../ui/Controls.js";
import { musicScene } from "../audio/music-scene.js";
import type { AddNote } from "./LivePanel.js";

export type SaveCombat = (before: CombatState, after: CombatState) => Promise<boolean>;

export type PinControl = { ids: string[]; save: (id: string, value: boolean) => Promise<boolean> };
export type AppliedChange = ReturnType<typeof combatChanges>;

export function UndoChange({ saved, combat, change, close }: {
  saved: AppliedChange; combat?: CombatState; change: SaveCombat; close(): void;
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
          if (await change(saved.after, saved.before)) close();
          else setError(true);
        } finally { setBusy(false); }
      }}><Undo2 size={14} />Отменить изменения</Button>
      <Button variant="link" disabled={busy} onClick={close}>Закрыть</Button>
    </div>
    {error && <small role="alert">Не удалось отменить изменение. Проверьте трекер.</small>}
  </section>;
}

export function TablePlanPanel({ plan, version, combat, change, addNote, encounter, playerView, pins, documents, applied, pinned, dismiss }: {
  plan: TablePlan; version?: string; combat?: CombatState; change?: SaveCombat; addNote?: AddNote;
  playerView: boolean; pins?: PinControl; documents: Document[];
  applied(change: AppliedChange): void; pinned(card: Document): void;
  dismiss?: () => void;
  encounter?: (names: string[]) => void;
}) {
  const [preview] = useState(() => combat && combatChanges(combat, plan.actions));
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState<number[]>([]);
  if (playerView) return null;
  const stale = (!!version && version !== plan.version) || JSON.stringify(preview?.before) !== JSON.stringify(combat);
  async function commit() {
    if (!preview || !change || stale || busy) return;
    setBusy(true);
    setError("");
    try {
      const ok = await change(preview.before, preview.after);
      if (ok) { applied(preview); setClosed(true); }
      else setError("Изменения не сохранены. Проверьте бой.");
    } finally { setBusy(false); }
  }
  return <>
    {preview && !!preview.changes.length && change && !closed &&
      <section className="table-actions ui-panel" aria-label="Изменения боя">
        <strong className="ui-line">Предлагаю обновить бой</strong>
        {preview.changes.map((text, index) => <span key={index}>{text}</span>)}
        {!busy && stale && <small>Трекер уже изменился. Проверьте актуальные значения во вкладке «Бой».</small>}
        {error && <small role="alert">{error}</small>}
        <div className="live-row">
          {!stale && <Button disabled={busy} onClick={() => void commit()} variant="primary">
            Применить изменения</Button>}
          <Button variant="link" disabled={busy} onClick={dismiss ?? (() => setClosed(true))}>{stale ? "Закрыть" : "Пропустить"}</Button>
        </div>
      </section>}
    {!stale && plan.actions.map((action, index) => {
      if (hidden.includes(index)) return null;
      const hide = () => setHidden((ids) => [...ids, index]);
      if (action.kind === "pin" && pins) {
        const cards = documents.filter((card) => card.type !== "session" && card.title.trim().toLowerCase() === action.title.toLowerCase());
        if (cards.length !== 1 || pins.ids.includes(cards[0].id)) return null;
        const card = cards[0];
        return <div key={index} className="live-row">
          <Button disabled={busy} onClick={async () => {
            setBusy(true);
            try { if (await pins.save(card.id, true)) { pinned(card); hide(); } }
            finally { setBusy(false); }
          }}>Закрепить · {card.title}</Button>
          <Button variant="link" onClick={hide}>Пропустить</Button>
        </div>;
      }
      if (action.kind === "record" && addNote) return <div key={index} className="live-row">
        <span>{action.text}</span>
        <Button disabled={busy} onClick={async () => {
          setBusy(true);
          try { if (await addNote(action.text, action.text)) hide(); else setError("Журнал занят. Повторите запись."); }
          finally { setBusy(false); }
        }}>Записать в журнал</Button>
        <Button variant="link" onClick={hide}>Пропустить</Button>
        {error && <small role="alert">{error}</small>}
      </div>;
      if (action.kind === "music") return <div key={index} className="live-row">
        <Button onClick={() => {
          musicScene.send({ scene: action.scene, summary: "", energy: null, documents: [], moods: [] }, "scene_change", "manual");
          hide();
        }}>Включить музыку · {AUDIO_SCENES[action.scene]}</Button>
        <Button variant="link" onClick={hide}>Пропустить</Button>
      </div>;
      if (action.kind === "encounter" && encounter) return <div key={index} className="live-row">
        <Button onClick={() => { encounter(action.names); hide(); }}>Проверить состав боя · {action.names.join(", ")}</Button>
        <Button variant="link" onClick={hide}>Пропустить</Button>
      </div>;
      return null;
    })}
  </>;
}
