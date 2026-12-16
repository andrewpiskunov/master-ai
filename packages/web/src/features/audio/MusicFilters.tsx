import { useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { AUDIO_GENRES, AUDIO_MOODS, AUDIO_SCENES } from "@master-ai/shared";
import { Button, Switch } from "../../ui/Controls.js";
import { Modal } from "../../ui/Modal.js";
import { Select } from "../../ui/Select.js";
import { AudioSearch, type Search } from "./AudioSearch.js";

const groups = [
  ["scene", "Сцена", AUDIO_SCENES],
  ["mood", "Настроение", AUDIO_MOODS],
  ["energy", "Энергия", { 1: "1", 2: "2", 3: "3", 4: "4", 5: "5" }],
  ["genre", "Жанр", AUDIO_GENRES],
] as const;

export type Filters = Partial<Record<typeof groups[number][0], string>> & { pending?: boolean };

export function MusicFilters({ filters, search, onApply, onOpen, onSearch }: {
  filters: Filters; search: Search; onApply: (value: Filters) => void; onOpen: () => void; onSearch: () => void;
}) {
  const [draft, setDraft] = useState<Filters>();
  const chips = groups.flatMap(([key, , dict]) => {
    const value = filters[key];
    const label = Object.entries(dict).find(([id]) => id === value)?.[1];
    return label ? [{ key, label: key === "energy" ? "Энергия " + label : label }] : [];
  });
  function apply(value: Filters) {
    onApply(value);
    setDraft(undefined);
  }
  return <div className="ui-stack">
    <div className="ui-line library-search">
      <AudioSearch search={search} library onChange={onSearch} />
      <Button onClick={() => { onOpen(); setDraft(filters); }}><SlidersHorizontal size={16} />Фильтры</Button>
    </div>
    {!!(chips.length || filters.pending) && <div className="audio-chips">
      {[...chips, ...(filters.pending ? [{ key: "pending", label: "Непроверенные" }] : [])].map(({ key, label }) =>
        <Button key={key} variant="link" aria-label={"Убрать фильтр · " + label} onClick={() => apply({ ...filters, [key]: undefined })}>
          {label}<X size={14} />
        </Button>)}
      <Button variant="link" onClick={() => apply({})}>Сбросить</Button>
    </div>}
    {draft && <Modal title="Фильтры" onClose={() => setDraft(undefined)} footer={<>
      <Button variant="link" onClick={() => apply({})}>Сбросить</Button>
      <Button variant="primary" onClick={() => apply(draft)}>Показать треки</Button>
    </>}>
      <div className="audio-fields">
        {groups.map(([key, label, dict]) => <div key={key} className="ui-col">
          <small>{label}</small>
          <Select ariaLabel={label} value={draft[key] ?? ""} onChange={(v) => setDraft({ ...draft, [key]: v })}
            options={[{ value: "", label: "Все" }, ...Object.entries(dict).map(([value, name]) => ({ value, label: name }))]} />
        </div>)}
        <div className="ui-between">Непроверенные
          <Switch label="Непроверенные" checked={!!draft.pending} onChange={(pending) => setDraft({ ...draft, pending })} />
        </div>
      </div>
    </Modal>}
  </div>;
}
