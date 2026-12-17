import { useEffect, useMemo, useRef, useState } from "react";
import { currentTurn, describesEncounter, tableSystem, type ActiveSystem, type CombatState, type Document } from "@master-ai/shared";
import { Button } from "../../ui/Controls.js";
import { encounterDescription, nearbyCreatures, statedTrack, type InitiativeReply, type TrackQuestion } from "../play/spoken-combat.js";
import { SceneCombat } from "../play/SceneCombat.js";
import type { AddNote } from "./LivePanel.js";
import { TrackOffer, UndoChange, type AppliedChange, type SaveCombat } from "./TablePlanPanel.js";
import { TurnCheck } from "./TurnCheck.js";
import { RecentSpeech } from "./RecentSpeech.js";
import { SituationAdvice, useSituation } from "./SituationAdvice.js";
import type { TableInput, Voice } from "./useVoice.js";

type Props = {
  documents: Document[]; system?: ActiveSystem; combat?: CombatState;
  voice: Voice; playerView: boolean; action?: TableInput;
  // version — состояние боя. Названный за столом итог относится только к нему.
  version?: string; change?: SaveCombat; addNote?: AddNote; invite?: { id: string; names: string[] };
  onCombat?: (combat: CombatState) => void; reviewCombat?: () => void;
  openCard?: (id: string) => void;
};

// У формы инициативы и проверенных действий есть состояние. При показе
// игрокам скрываем весь вывод, но не теряем введённые значения и отмену.
export function TablePanel({ documents, combat, system, voice, playerView, action, version, change, invite, addNote, onCombat, reviewCombat, openCard }: Props) {
  const [saved, setSaved] = useState<AppliedChange>();
  const [roster, setRoster] = useState<string[]>();
  const [rosterBusy, setRosterBusy] = useState(false);
  const [rosterError, setRosterError] = useState("");
  const [savedRoster, setSavedRoster] = useState<{ before: CombatState; after: CombatState }>();
  const [checked, setChecked] = useState<string>();
  const [chats, setChats] = useState<TableInput[]>([]);
  const [preparation, setPreparation] = useState<{ at: string; names?: string[]; description?: string }>();
  const [dismissed, setDismissed] = useState<string>();
  const immediate = !!tableSystem(system?.id).initiative;
  useEffect(() => {
    if (action) setChats((prev) => [...prev.filter((row) => row.id !== action.id), action].slice(-20));
  }, [action]);
  useEffect(() => {
    if (immediate && voice.combatStart && !combat?.combatants.length) setRoster(voice.combatStart);
    if (!voice.combatStart) {
      setRoster(undefined);
      setPreparation(undefined);
      setRosterError("");
    }
  }, [voice.combatStart, immediate, combat?.combatants.length]);
  const input = voice.latest(action);
  const situation = useSituation(voice, input, system?.id);
  const seen = useRef<{ id: string; at: string }>();
  const [question, setQuestion] = useState<{ id: string; version: string; options: TrackQuestion }>();
  useEffect(() => {
    if (!voice.settings || !input || input.id === seen.current?.id || (seen.current && input.at < seen.current.at)) return;
    seen.current = { id: input.id, at: input.at };
    if (!change || !version || !voice.settings?.hints || !combat || system?.id !== combat.systemId ||
      input.correction || (voice.turn && voice.turn.at > input.at)) return;
    const result = statedTrack(combat, input);
    if (result?.action) voice.propose({ version, actions: [result.action] }, input.id);
    if (result?.question) setQuestion({ version, id: input.id, options: result.question });
  }, [input, change, combat, system, version, voice.settings, voice.turn, voice.propose]);
  const picking = question && question.version === version && question.id === input?.id && voice.settings?.hints;
  const creatures = useMemo(() => input
    ? nearbyCreatures(documents.filter((d) => d.status !== "retired" && d.status !== "deceased"), input.text, input.documents)
    : [], [input?.id, input?.text, input?.documents, documents]);
  // Вопрос о встрече ждёт ответа и после следующих фраз. Снимают его новая сцена, бой и сам мастер.
  // О тех, кого мастер уже пропустил, каждое упоминание вопроса не повторяет.
  const skipped = useRef(new Set<string>());
  const [meeting, setMeeting] = useState<{ input: TableInput; creatures: typeof creatures }>();
  useEffect(() => {
    if (!input) return;
    if (input.correction) setMeeting(undefined);
    else if (creatures.length ? creatures.some((c) => !skipped.current.has(c.id)) : input.cue?.prepare) setMeeting({ input, creatures });
  }, [input?.id, input?.correction, creatures]);
  const available = meeting && !!onCombat && !!voice.settings?.hints && !voice.combatStart && !combat?.combatants.length &&
    dismissed !== meeting.input.id && (!voice.turn || voice.turn.at <= meeting.input.at) ? meeting : undefined;

  function prepare(ids: string[], data: NonNullable<typeof preparation>) {
    voice.setCombatStart(ids);
    setRoster(ids);
    setPreparation(data);
    if (meeting) setDismissed(meeting.input.id);
  }
  const invited = useRef<string>();
  useEffect(() => {
    if (!invite || invited.current === invite.id) return;
    invited.current = invite.id;
    const names = invite.names.map((name) => name.toLowerCase());
    prepare(documents.filter((card) => names.includes(card.title.toLowerCase())).map((card) => card.id), { names: invite.names, at: new Date().toISOString() });
  }, [invite]);

  async function saveRoster(before: CombatState, after: CombatState, undo = false) {
    if (rosterBusy || !onCombat) return;
    setRosterBusy(true);
    setRosterError("");
    try {
      if (before !== after && change && !await change(before, after)) {
        setRosterError("Состав не сохранён. Проверьте трекер и повторите.");
        return;
      }
      if (change && before !== after) setSavedRoster(undo ? undefined : { before, after });
      if (!undo) {
        onCombat(after);
        voice.combatReady();
        setRoster(undefined);
      }
    } finally { setRosterBusy(false); }
  }

  const start = voice.turn?.cue.moment === "combat_start" ? voice.turn : undefined;
  const at = start?.at ?? preparation?.at;
  const index = voice.lines.findIndex((l) => l.id === start?.id);
  const before = at ? voice.lines.slice(0, index < 0 ? undefined : index).filter((l) =>
    !l.missed && l.relevant !== false && l.startedAt <= at && Date.parse(l.startedAt) >= Date.parse(at) - 45_000).slice(-5) : [];
  const previous = at ? chats.filter((row) => row.at < at && Date.parse(row.at) >= Date.parse(at) - 45_000).slice(-5) : [];
  const replies: InitiativeReply[] = at ? [
    ...voice.lines.slice(index + 1).filter((l) => l.startedAt >= at),
    ...chats.filter((row) => row.at > at).map((row) => ({ id: row.id, text: row.text, startedAt: row.at })),
  ].sort((a, b) => a.startedAt.localeCompare(b.startedAt)) : [];
  // Состав могут назвать после призыва к инициативе. Числа из самих
  // результатов бросков («Лада 18, гоблин 12») не относятся к количеству NPC.
  const arrivals = replies.filter((line) => !line.missed && line.relevant !== false && describesEncounter(line.text));
  const description = encounterDescription([...previous.map((row) => row.text), ...before.map((l) => l.text)],
    [start?.text ?? preparation?.description, ...arrivals.map((row) => row.text)].join("\n"));
  const pending = voice.unclassified;
  const showSpeech = pending && !picking && pending.id === input?.id && !voice.combatStart && !creatures.length &&
    pending.id !== voice.recent?.line.id && pending.endedAt !== voice.turn?.spoken?.endedAt &&
    !voice.offers.some((o) => o.lineId === pending.id);

  return <>
    {addNote && voice.phase === "live" && voice.settings?.hints && <RecentSpeech
      line={showSpeech ? pending : undefined} hidden={playerView} add={addNote}
      ask={() => void voice.force(true)} busy={voice.analysis.busy} />}
    {combat && system && change && version && !roster && voice.turn?.cue.moment !== "combat_end" &&
      <TurnCheck key={combat.round + "-" + currentTurn(combat)?.id} combat={combat} system={system} voice={voice}
        documents={documents} version={version} playerView={playerView} />}
    {!playerView && saved && change && <UndoChange saved={saved} combat={combat} change={change} close={() => setSaved(undefined)} />}
    {!playerView && picking && <section className="table-actions ui-panel">
      <strong>{question.options.title}</strong>
      <div className="live-row">{question.options.choices.map((choice) =>
        <Button key={choice.target} onClick={() => {
          voice.propose({ version: question.version, actions: [choice] }, question.id);
          setQuestion(undefined);
        }}>{choice.target}</Button>)}
        <Button variant="link" onClick={() => setQuestion(undefined)}>Пропустить</Button>
      </div>
    </section>}
    {!playerView && combat && change && voice.offers.map(({ id, plan }) => <TrackOffer key={id} actions={plan.actions}
      combat={combat} change={change} applied={setSaved} dismiss={() => voice.dismissOffer(id)} />)}
    {!playerView && <>
      {voice.settings?.hints && situation.input && !roster && <SituationAdvice close={situation.close}
        input={situation.input} documents={documents} openCard={openCard} systemId={system?.id} />}
      {available && <section className="table-actions ui-panel" aria-label="Встреча">
        <strong>Кто участвует во встрече?</strong>
        {!!available.creatures.length && <span>{available.creatures.map(({ title, count }) => count > 1 ? title + " × " + count : title).join(", ")}</span>}
        <div className="live-row">
          <Button onClick={() => prepare(available.creatures.map((c) => c.id), { description: available.input.text, at: available.input.at })}>Подготовить бой</Button>
          <Button variant="link" onClick={() => {
            available.creatures.forEach((c) => skipped.current.add(c.id));
            setDismissed(available.input.id);
          }}>Пропустить</Button>
        </div>
      </section>}
      {rosterError && <small role="alert">{rosterError}</small>}
      {savedRoster && change && JSON.stringify(combat) === JSON.stringify(savedRoster.after) &&
        <div className="live-row"><span role="status">Состав боя сохранён</span>
          <Button variant="link" disabled={rosterBusy} onClick={() => void saveRoster(savedRoster.after, savedRoster.before, true)}>
            Отменить добавление
          </Button>
        </div>}
      {voice.turn?.cue.moment === "combat_end" && checked !== voice.turn.id && !!combat?.combatants.length && onCombat && reviewCombat &&
        <div className="live-row"><span>В трекере остались участники.</span>
          <Button onClick={reviewCombat}>Проверить итог боя</Button>
          <Button variant="link" onClick={() => setChecked(voice.turn?.id)}>Оставить бой</Button>
        </div>}
    </>}
    {voice.combatStart && onCombat && combat && (roster
      ? <SceneCombat ids={roster} documents={documents} combat={combat} system={system} replies={replies}
          hidden={playerView} description={description} localEncounter={!!start?.details} names={preparation?.names} busy={rosterBusy}
          cancel={() => { setRosterError(""); setRoster(undefined); }} add={(next) => void saveRoster(combat, next)} />
      : !playerView && <Button onClick={() => setRoster(voice.combatStart)}>К бою</Button>)}
  </>;
}
