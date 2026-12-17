import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { AUDIO_MOODS, tableCue, tableSystem, type Document, type SceneDetails } from "@master-ai/shared";
import { Button, IconButton } from "../../ui/Controls.js";
import type { TableInput, Voice } from "./useVoice.js";

type Props = {
  input: TableInput;
  systemId?: string;
  documents: Document[];
  openCard?: (id: string) => void;
  close(): void;
};

const restoreFor = 30 * 60_000;
const useful = (details: SceneDetails | undefined, systemId?: string) => {
  const cue = tableCue(details?.focus);
  return !!cue && !!(cue.advice || tableSystem(systemId).suggestedCheck?.(cue.key));
};

// Совет держится до новой сцены, другого совета или отказа мастера: следующая фраза его не убирает.
export function useSituation(voice: Voice, input: TableInput | undefined, systemId?: string) {
  const current = voice.turn?.details && (!input || input.at < voice.turn.at) ? voice.turn : input;
  const [shown, setShown] = useState<TableInput>();
  const [closed, setClosed] = useState<string>();
  useEffect(() => {
    if (!current) return;
    if (useful(current.details, systemId)) setShown(current);
    else if (current.cue || current.correction) setShown(undefined);
  }, [current?.id, current?.details, current?.cue, systemId]);
  // После перезагрузки страницы сцена остаётся прежней, вместе с ней и совет.
  useEffect(() => {
    const scene = voice.settings && voice.resume.current;
    const signal = scene && scene.lastSignal;
    if (!signal || Date.now() - Date.parse(signal.at) > restoreFor || !useful(scene.details, systemId)) return;
    setShown((prev) => prev ?? { id: signal.id, at: signal.at, text: "", details: scene.details, documents: scene.documents });
  }, [!!voice.settings, systemId]);
  const key = shown?.details && [shown.details.focus, shown.details.place].join(":");
  return { input: key !== closed ? shown : undefined, close: () => setClosed(key) };
}

export function SituationAdvice({ input, systemId, documents, openCard, close }: Props) {
  const scene = input.details;
  const cue = tableCue(scene?.focus);
  if (!scene || !cue) return null;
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
      <IconButton label="Скрыть подсказку о ситуации" onClick={close}><X size={15} /></IconButton>
    </div>
    {!!info.length && <small>{info.join(" · ")}</small>}
    {cue.advice && <span>{cue.advice}</span>}
    {check && <span>Возможная проверка — {check}</span>}
    {openCard && !!visible.length && <div className="live-row"><small>В сцене</small>
      {visible.map((d) => <Button key={d.id} onClick={() => openCard(d.id)}>{d.title}</Button>)}
    </div>}
  </section>;
}
