import { useState } from "react";
import type { GameSystemDetails } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Modal } from "../../ui/Modal.js";

export function SystemActions({ system, onChange, onEdit, onCopy }: {
  system?: GameSystemDetails; onChange: (id: string) => void; onEdit?: () => void; onCopy?: (id: string) => void;
}) {
  const [dialog, setDialog] = useState<"create" | "delete">();
  const [name, setName] = useState("");
  const [edition, setEdition] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function copy() {
    if (!system) return;
    setBusy(true);
    setError("");
    try {
      onCopy?.((await systemsApi.copy(system.id)).id);
    } catch {
      setError("Не удалось создать копию. Проверьте свободное место и повторите попытку.");
    } finally { setBusy(false); }
  }
  function open(mode: "create" | "delete") {
    setName(system?.definition.meta.name ?? "");
    setEdition(system?.definition.meta.edition ?? "");
    setError("");
    setDialog(mode);
  }
  function close() {
    if (!busy) { setDialog(undefined); setError(""); }
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      if (dialog === "delete" && system) {
        await systemsApi.delete(system.id);
        onChange("");
      } else {
        const updated = await systemsApi.create(name, edition);
        onChange(updated.id);
      }
      setDialog(undefined);
    } catch (e) {
      setError(e instanceof Error && e.message && !(e instanceof TypeError) ? e.message : "Не удалось изменить список систем. Повторите попытку.");
    } finally { setBusy(false); }
  }
  return <div className="book-actions">
    {!system && <button onClick={() => open("create")}>Создать систему</button>}
    {system && !system.builtin && <>
      <button className="btn-ghost" onClick={onEdit}>Изменить систему</button>
      <button className="btn-ghost" onClick={() => open("delete")}>Удалить систему</button>
    </>}
    {system && <button className="btn-ghost" disabled={busy} onClick={copy}>Создать копию</button>}
    {!dialog && error && <p role="alert">{error}</p>}
    {dialog && <Modal title={dialog === "delete" ? "Удалить систему?" : "Создать систему"} onClose={close} className="system-modal">
      <form className="system-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {dialog === "delete" ? <p>Система «{name}» будет удалена вместе со всеми книгами и черновиками.</p> : <>
          <label>Название системы<input autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Редакция<input maxLength={120} value={edition} onChange={(e) => setEdition(e.target.value)} /></label>
        </>}
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button autoFocus={dialog === "delete"} type="button" className="btn-ghost" onClick={close}>Отмена</button>
          {dialog === "delete" ? <button className="btn-danger" disabled={busy}>Удалить</button>
            : <button disabled={busy || !name.trim()}>Создать</button>}
        </div>
      </form>
    </Modal>}
  </div>;
}
