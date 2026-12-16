import { useState } from "react";
import { BookOpen } from "lucide-react";
import { useSystems } from "./SystemSelect.js";
import { SystemView } from "./SystemView.js";
import { plural } from "../../lib/format.js";
import "./systems.css";

export function SystemsPage() {
  const systems = useSystems();
  const [selected, setSelected] = useState("");
  return (
    <main className="home systems-page">
      <h1 className="page-title">Игровые системы</h1>
      <p className="muted">Выберите систему при создании кампании или в её настройках.</p>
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
      {selected && <div className="panel"><SystemView key={selected} id={selected} /></div>}
    </main>
  );
}
