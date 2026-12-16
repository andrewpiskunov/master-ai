import { useState } from "react";
import { MAX_SYSTEM_CORE, type GameSystemDetails } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Modal } from "../../ui/Modal.js";

export function SystemEditor({ system, onChange }: { system?: GameSystemDetails; onChange: (id: string) => void }) {
  const [dialog, setDialog] = useState<"edit" | "delete">();
  const [name, setName] = useState("");
  const [edition, setEdition] = useState("");
  const [core, setCore] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function open(mode: "edit" | "delete") {
    setName(system?.definition.meta.name ?? "");
    setEdition(system?.definition.meta.edition ?? "");
    setCore(system?.definition.core ?? "");
    setError("");
    setDialog(mode);
  }
  function close() {
    if (!busy) setDialog(undefined);
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      if (dialog === "delete" && system) {
        await systemsApi.delete(system.id);
        onChange("");
      } else {
        const updated = system ? await systemsApi.update(system.id, name, edition, core) : await systemsApi.create(name, edition);
        onChange(updated.id);
      }
      setDialog(undefined);
    } catch (e) {
      setError(e instanceof Error && e.message && !(e instanceof TypeError) ? e.message : "Не удалось изменить список систем. Повторите попытку.");
    } finally { setBusy(false); }
  }
  const action = system ? "Изменить систему" : "Создать систему";
  return <div className="book-actions">
    <button className={system ? "btn-ghost" : undefined} onClick={() => open("edit")}>{action}</button>
    {system && <button className="btn-ghost" onClick={() => open("delete")}>Удалить систему</button>}
    {dialog && <Modal title={dialog === "delete" ? "Удалить систему?" : action} onClose={close} className="system-modal">
      <form className="system-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {dialog === "delete" ? <p>Система «{name}» будет удалена вместе со всеми книгами и черновиками.</p> : <>
          <label>Название системы<input autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Редакция<input maxLength={120} value={edition} onChange={(e) => setEdition(e.target.value)} /></label>
          {system && <label>Выжимка для ИИ
            <textarea rows={9} value={core} maxLength={MAX_SYSTEM_CORE} onChange={(e) => setCore(e.target.value)} />
            <small className="muted">{core.length} / {MAX_SYSTEM_CORE}</small>
          </label>}
        </>}
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button autoFocus={dialog === "delete"} type="button" className="btn-ghost" onClick={close}>Отмена</button>
          {dialog === "delete" ? <button className="btn-danger" disabled={busy}>Удалить</button>
            : <button disabled={busy || !name.trim()}>{system ? "Сохранить" : "Создать"}</button>}
        </div>
      </form>
    </Modal>}
  </div>;
}
