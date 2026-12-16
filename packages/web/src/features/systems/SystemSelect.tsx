import { useEffect, useId, useState } from "react";
import type { GameSystemSummary } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { plural } from "../../lib/format.js";
import "./systems.css";

export function useSystems(revision = 0) {
  const [systems, setSystems] = useState<GameSystemSummary[] | null>();
  useEffect(() => {
    let active = true;
    systemsApi.list().then((items) => { if (active) setSystems(items); })
      .catch(() => { if (active) setSystems(null); });
    return () => { active = false; };
  }, [revision]);
  return systems;
}

export function SystemSelect({ value, onChange, disabled }: { value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const id = useId();
  const systems = useSystems();
  const ready = systems?.filter((s) => s.status === "ready");
  const selected = ready?.find((system) => system.id === value);
  return (
    <div className="system-select">
      <label htmlFor={id}>Система для правил и ИИ</label>
      <select id={id} disabled={disabled || !ready} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{systems === undefined ? "Загрузка…" : "Без системы"}</option>
        {value && !ready?.some((s) => s.id === value) && <option value={value} disabled>{systems === undefined ? "Загрузка…" : "Выбранная система недоступна"}</option>}
        {ready?.map((s) => <option key={s.id} value={s.id}>{s.name}{s.edition && ` · ${s.edition}`}</option>)}
      </select>
      {selected && <small className="muted system-summary">
        {selected.ruleCount} {plural(selected.ruleCount, ["раздел", "раздела", "разделов"])} правил.
        Система задаёт проверки, поля листа и шкалы боя.
      </small>}
      {systems === null && <span role="alert">Не удалось загрузить системы. Обновите страницу для повторной попытки.</span>}
    </div>
  );
}
