import { useState } from "react";
import { X } from "lucide-react";
import { AUDIO_MOODS, tableCue, tableSystem, type Document } from "@master-ai/shared";
import { Button, IconButton } from "../../ui/Controls.js";
import type { TableInput } from "./useVoice.js";

type Props = {
  input: TableInput;
  systemId?: string;
  documents: Document[];
  openCard?: (id: string) => void;
};

export function SituationAdvice({ input, systemId, documents, openCard }: Props) {
  const [closed, setClosed] = useState(false);
  const scene = input.details;
  const cue = tableCue(scene?.focus);
  if (!scene || !cue || closed) return null;
  const check = tableSystem(systemId).suggestedCheck?.(cue.key);
  if (!cue.advice && !check) return null;
  const visible = openCard ? documents.filter((d) => input.documents?.includes(d.id) &&
    ["location", "npc", "pc", "scene"].includes(d.type)).slice(0, 4) : [];
  const activity = tableCue(scene.activity);
  const info = [
    scene.place !== cue.title && scene.place, scene.time !== cue.key && tableCue(scene.time)?.title,
    scene.weather !== cue.key && tableCue(scene.weather)?.title, activity !== cue && activity?.title,
    scene.mood && AUDIO_MOODS[scene.mood], scene.danger > 0 && "Опасность " + scene.danger + " из 5",
  ].filter(Boolean);
  return <section className="table-actions ui-panel" aria-label="Ситуация за столом">
    <div className="ui-between">
      <strong>{cue.title}</strong>
      <IconButton label="Скрыть подсказку о ситуации" onClick={() => setClosed(true)}><X size={15} /></IconButton>
    </div>
    {!!info.length && <small>{info.join(" · ")}</small>}
    {cue.advice && <span>{cue.advice}</span>}
    {check && <span>Возможная проверка — {check}</span>}
    {openCard && !!visible.length && <div className="live-row"><small>В сцене</small>
      {visible.map((d) => <Button key={d.id} onClick={() => openCard(d.id)}>{d.title}</Button>)}
    </div>}
  </section>;
}
