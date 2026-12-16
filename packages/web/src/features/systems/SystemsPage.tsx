import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { systemsApi } from "../../api/systems.js";
import { BookOpen } from "lucide-react";
import { useSystems } from "./SystemSelect.js";
import { SystemView } from "./SystemView.js";
import type { GameSystemDetails } from "@master-ai/shared";
import { SystemActions } from "./SystemEditor.js";
import { DefinitionEditor } from "./DefinitionEditor.js";
import { plural } from "../../lib/format.js";
import "./systems.css";

export function SystemsPage() {
  const [revision, setRevision] = useState(0);
  const systems = useSystems(revision);
  const [params] = useSearchParams();
  const [selected, setSelected] = useState(params.get("system") ?? "");
  const [editing, setEditing] = useState<GameSystemDetails>();
  const [copy, setCopy] = useState("");
  useEffect(() => {
    if (!selected || params.get("edit") !== "1" || selected !== params.get("system")) return;
    let active = true;
    systemsApi.get(selected).then((details) => {
      if (active && !details.builtin) setEditing(details);
    }).catch(() => {});
    return () => { active = false; };
  }, [params, selected]);
  function changed(id: string) {
    setSelected(id);
    setRevision((value) => value + 1);
  }
  if (editing) return <DefinitionEditor system={editing} onClose={(saved) => {
    setEditing(undefined);
    if (saved) changed(editing.id);
  }} />;
  return (
    <main className="home systems-page">
      <h1 className="page-title">Игровые системы</h1>
      <p className="muted">Выберите систему при создании кампании или в её настройках.</p>
      <SystemActions onChange={changed} />
      {systems === undefined && <p role="status">Загружаем системы…</p>}
      {systems === null && <p role="alert">Не удалось загрузить системы. Обновите страницу.</p>}
      {systems?.length === 0 && <p className="muted">Нет доступных систем.</p>}
      <div className="systems-list">
        {systems?.map((system) => (
          <button type="button" className="btn-ghost" key={system.id} aria-pressed={system.id === selected} onClick={() => setSelected(system.id)}>
            <BookOpen size={18} aria-hidden="true" />
            <span>{system.name} {system.edition}<small className="muted">
              {system.ruleCount} {plural(system.ruleCount, ["раздел", "раздела", "разделов"])}
            </small></span>
          </button>
        ))}
      </div>
      {selected && selected === copy && <p role="status">Копия создана. Чтобы играть по ней, выберите её в настройках кампании.</p>}
      {selected && <div className="panel"><SystemView key={selected} id={selected} revision={revision} onChange={changed}
        onEdit={setEditing} onCopy={(id) => { setCopy(id); changed(id); }} /></div>}
    </main>
  );
}
