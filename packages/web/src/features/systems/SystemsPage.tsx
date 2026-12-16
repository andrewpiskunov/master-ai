import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { systemsApi } from "../../api/systems.js";
import { Check } from "lucide-react";
import { useSystems } from "./SystemSelect.js";
import { SystemView } from "./SystemView.js";
import type { GameSystemDetails } from "@master-ai/shared";
import { SystemActions } from "./SystemEditor.js";
import { DefinitionEditor } from "./DefinitionEditor.js";
import { EmptyState, ErrorMessage, Loading } from "../../ui/Controls.js";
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
  const current = selected || systems?.[0]?.id;
  return (
    <main className="ui-page systems-page">
      <h1 className="page-title">Игровые системы</h1>
      {systems === undefined && <Loading>Загружаем системы…</Loading>}
      {systems === null && <ErrorMessage>Не удалось загрузить системы. Обновите страницу.</ErrorMessage>}
      <div className="systems-layout">
        <div className="ui-stack systems-nav">
          {systems?.length === 0 && <EmptyState>Нет доступных систем.</EmptyState>}
          {!!systems?.length && <div className="ui-panel">
            {systems.map((system) => (
              <button type="button" className="ui-row" key={system.id} title={[system.edition, "Разделов " + system.ruleCount].filter(Boolean).join(" · ")} aria-pressed={system.id === current}
                onClick={() => setSelected(system.id)}>
                <span className="ui-col"><strong>{system.name}</strong>
                  <small>{system.builtin ? "Встроенная" : "Своя система"}{!system.builtin && system.edition && " · " + system.edition}</small>
                </span>
                {system.id === current && <Check size={16} />}
              </button>
            ))}
          </div>}
          <SystemActions onChange={changed} />
        </div>
        {current && <SystemView key={current} id={current} revision={revision} onChange={changed}
          copied={current === copy} onEdit={setEditing} onCopy={(id) => { setCopy(id); changed(id); }} />}
      </div>
    </main>
  );
}
