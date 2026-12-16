import { useState } from "react";

export type ModelOption = { id: string; note?: string };
const other = "\0other";

// Готовые модели списком и пункт «Другая модель…» для названия, которого в списке нет.
export function ModelSelect({ id, label, value, models, emptyLabel, maxLength = 200, onChange }: {
  id: string; label: string; value: string; models: ModelOption[];
  // Подпись варианта без названия: какая модель работает, если ничего не выбрано.
  emptyLabel: string; maxLength?: number; onChange: (model: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  const custom = typing || (!!value && !models.some((m) => m.id === value));
  return <div className="model-select">
    <label htmlFor={id}>{label}</label>
    <select id={id} value={custom ? other : value} onChange={(e) => {
      const choice = e.target.value;
      setTyping(choice === other);
      if (choice !== other) onChange(choice);
    }}>
      <option value="">{emptyLabel}</option>
      {models.map(({ id: model, note }) => <option key={model} value={model}>{model}{note && ` — ${note}`}</option>)}
      <option value={other}>Другая модель…</option>
    </select>
    {/* Фокус удерживает поле открытым, даже если набранное совпало с готовым вариантом. */}
    {custom && <input aria-label={`${label}, своё название`} placeholder="Название модели" maxLength={maxLength} value={value}
      onFocus={() => setTyping(true)} onChange={(e) => onChange(e.target.value)} />}
  </div>;
}
