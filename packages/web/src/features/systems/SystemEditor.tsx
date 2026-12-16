import { useState } from "react";
import { SystemTemplateSchema, type GameSystemDetails, type SystemTemplate } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Modal } from "../../ui/Modal.js";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { Button, ErrorMessage } from "../../ui/Controls.js";
import { Menu } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";

const templates: Record<SystemTemplate, string> = {
  empty: "Пустая", d20: "d20 против сложности", bands: "2d6 с диапазонами",
  pool: "Пул кубов с успехами", under: "d100 не выше значения", best: "Пул d6, смотрим лучший",
};

export function SystemActions({ system, onChange, onEdit, onCopy, books }: {
  books?: boolean; system?: GameSystemDetails; onChange: (id: string) => void; onEdit?: () => void; onCopy?: (id: string) => void;
}) {
  const [dialog, setDialog] = useState<"create" | "delete">();
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<SystemTemplate>("empty");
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
    setTemplate("empty");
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
        const updated = await systemsApi.create(name, edition, template);
        onChange(updated.id);
      }
      setDialog(undefined);
    } catch (e) {
      setError(e instanceof Error && e.message && !(e instanceof TypeError) ? e.message : "Не удалось изменить список систем. Повторите попытку.");
    } finally { setBusy(false); }
  }
  return <div className="book-actions">
    {!system && <Button variant="link" onClick={() => open("create")}><Plus size={16} />Создать систему</Button>}
    {system?.builtin && <Button variant="primary" disabled={busy} onClick={copy}><Copy size={16} />Создать копию</Button>}
    {system && !system.builtin && <>
      {!books && <Button variant="primary" onClick={onEdit} aria-label="Изменить систему"><Pencil size={16} />Изменить</Button>}
      <Menu label="Действия с системой" disabled={busy} items={[
        ...(books && onEdit ? [{ label: "Изменить систему", icon: <Pencil size={16} />, onClick: onEdit }] : []),
        { label: "Создать копию", icon: <Copy size={16} />, onClick: copy },
        { label: "Удалить систему", icon: <Trash2 size={16} />, danger: true, onClick: () => open("delete") },
      ]} />
    </>}
    {!dialog && error && <ErrorMessage>{error}</ErrorMessage>}
    {dialog && <Modal title={dialog === "delete" ? "Удалить систему?" : "Создать систему"} onClose={close} className="system-modal">
      <form className="system-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {dialog === "delete" ? <p>Система «{name}» будет удалена вместе со всеми книгами и черновиками.</p> : <>
          <label>Название системы<input autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Заготовка<Select ariaLabel="Заготовка" value={template} onChange={(v) => setTemplate(SystemTemplateSchema.parse(v))}
            options={SystemTemplateSchema.options.map((value) => ({ value, label: templates[value] }))} /></label>
          <label>Редакция<input maxLength={120} value={edition} onChange={(e) => setEdition(e.target.value)} /></label>
        </>}
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <div className="modal-actions">
          <Button autoFocus={dialog === "delete"} type="button" variant="link" onClick={close}>Отмена</Button>
          {dialog === "delete" ? <Button type="submit" className="ui-danger" disabled={busy}>Удалить</Button>
            : <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Создать</Button>}
        </div>
      </form>
    </Modal>}
  </div>;
}
