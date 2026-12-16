import { useEffect, useState, type ReactNode } from "react";
import { useBlocker } from "react-router-dom";
import { GameSystemSchema, MAX_SYSTEM_CORE, systemIssue, systemKey, type GameSystem, type GameSystemDetails } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import {
  CheckFields, Choice, Entries, LexiconFields, newCheck, SheetFields, temporaryKey, TextField, TrackFields,
} from "./DefinitionFields.js";
import { DraftPanel } from "./DraftPanel.js";
import { Button, Disclosure, ErrorMessage } from "../../ui/Controls.js";
import "./definition.css";

function assignKeys<T extends { id: string }>(items: T[], name: (item: T) => string, length = 60) {
  const used = new Set(items.map((item) => item.id));
  const keys = new Map<string, string>();
  for (const item of items) {
    if (!item.id.startsWith("@")) continue;
    const id = systemKey(name(item), used, length);
    keys.set(item.id, id);
    item.id = id;
  }
  return keys;
}

function prepare(value: GameSystem, original: GameSystem) {
  const result = structuredClone(value);
  assignKeys(result.tracks, (track) => track.name, 56);
  assignKeys(result.checks, (check) => check.name);
  for (const check of result.checks) {
    const keys = assignKeys(check.outcomes, (outcome) => outcome.name);
    if (check.kind === "bands") {
      for (const band of check.bands) band.outcome = keys.get(band.outcome) ?? band.outcome;
    }
  }
  for (const kind of ["pc", "npc"] as const) {
    const sections = result.sheets[kind];
    const fields = sections.flatMap((s) => s.fields);
    const used = new Set(fields.map((f) => f.id));
    const reserved = new Set([...used, ...result.tracks.map((t) => t.id)]);
    for (const field of fields) {
      if (!field.id.startsWith("@")) continue;
      const link = result.tracks.find((track) => field.type === "number" && track.name === field.label && !used.has(track.id));
      field.id = link?.id ?? systemKey(field.label, reserved);
      used.add(field.id);
    }
    // Ввод личного максимума на листе включается полем с суффиксом _max.
    for (const track of result.tracks) {
      if (track.kind !== "number" || track.max !== null || !sections.length) continue;
      const previous = original.tracks.find((t) => t.id === track.id);
      if (previous?.kind === "number" && previous.max === null && original.sheets[kind].length) continue;
      if (fields.some((f) => f.id === track.id + "_max")) continue;
      const section = sections.find((s) => s.fields.length < 60) ?? sections[0];
      section.fields.push({ id: track.id + "_max", label: ("Максимум — " + track.name).slice(0, 80), type: "number" });
    }
  }
  for (const entry of result.lexicon) entry.words = entry.words.map((s) => s.trim()).filter(Boolean);
  return result;
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return <Disclosure title={title + " · " + count}><div className="definition-body">{children}</div></Disclosure>;
}

const leave = "В описании системы есть несохранённые изменения. Уйти без сохранения?";

export function DefinitionEditor({ system, onClose }: { system: GameSystemDetails; onClose: (saved: boolean) => void }) {
  const [value, setValue] = useState(system.definition);
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const dirty = JSON.stringify(value) !== JSON.stringify(system.definition);
  const blocker = useBlocker(dirty);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm(leave)) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    function prevent(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);

  async function save() {
    const result = GameSystemSchema.safeParse(prepare(value, system.definition));
    if (!result.success) {
      setError(result.error.issues.slice(0, 3).map(systemIssue).join(" "));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await systemsApi.update(system.id, result.data);
      onClose(true);
    } catch (e) {
      setError(e instanceof Error && !(e instanceof TypeError) ? e.message : "Не удалось сохранить систему. Повторите попытку.");
    } finally { setBusy(false); }
  }
  const { meta, turnOrder } = value;
  return <main className="ui-page definition-editor">
    <h1 className="page-title">Изменить систему</h1>
    <div {...{ inert: busy ? "" : undefined }} className="definition-body">
      {system.books.some((book) => book.status === "ready") &&
        <DraftPanel id={system.id} value={value} change={setValue} onBusy={setGenerating} />}
      <div {...{ inert: generating ? "" : undefined }} className="definition-body definition-sections">
        <section className="ui-panel system-form">
          <div className="definition-grid">
            <TextField label="Название системы" max={120} value={meta.name} change={(name) => setValue({ ...value, meta: { ...meta, name } })} />
            <TextField label="Редакция" max={120} value={meta.edition} change={(edition) => setValue({ ...value, meta: { ...meta, edition } })} />
          </div>
          <TextField label="Лицензия" max={200} value={meta.license} change={(license) => setValue({ ...value, meta: { ...meta, license } })} />
          <TextField label="Авторство" max={2000} rows={2} value={meta.attribution} change={(attribution) => setValue({ ...value, meta: { ...meta, attribution } })} />
          <label>Выжимка для ИИ
            <textarea rows={7} maxLength={MAX_SYSTEM_CORE} value={value.core} onChange={(e) => setValue({ ...value, core: e.target.value })} />
            <small className="muted">{value.core.length} / {MAX_SYSTEM_CORE}</small>
          </label>
        </section>
        <Section title="Проверки" count={value.checks.length}>
          <Entries items={value.checks} change={(checks) => setValue({ ...value, checks })} name={(c) => c.name}
            create={newCheck} max={40} add="Добавить проверку">
            {(check, edit) => <CheckFields check={check} edit={edit} />}
          </Entries>
        </Section>
        <Section title="Шкалы" count={value.tracks.length}>
          <Entries<GameSystem["tracks"][number]> items={value.tracks} change={(tracks) => setValue({ ...value, tracks })} name={(t) => t.name}
            create={() => ({ id: temporaryKey(), name: "", kind: "number", max: null, direction: "down", atLimit: "" })}
            max={20} add="Добавить шкалу" warn>
            {(track, edit) => <TrackFields track={track} edit={edit} />}
          </Entries>
        </Section>
        {(["pc", "npc"] as const).map((kind) =>
          <Section key={kind} title={kind === "pc" ? "Лист персонажа игрока" : "Лист остальных персонажей"}
            count={value.sheets[kind].reduce((n, s) => n + s.fields.length, 0)}>
            <SheetFields sections={value.sheets[kind]} change={(sections) => setValue({ ...value, sheets: { ...value.sheets, [kind]: sections } })} />
          </Section>)}
        <Section title="Порядок ходов" count={1}>
          <Choice label="Как передавать ход" value={turnOrder.kind} options={{ initiative: "Инициатива", sides: "Сторонами", free: "Свободно" }}
            change={(kind) => setValue({ ...value, turnOrder: { ...turnOrder, kind } })} />
          <TextField label="Описание" max={400} rows={3} value={turnOrder.description}
            change={(description) => setValue({ ...value, turnOrder: { ...turnOrder, description } })} />
        </Section>
        <Section title="Примеры ответов" count={value.examples.length}>
          <Entries items={value.examples} change={(examples) => setValue({ ...value, examples })} name={(example) => example.situation.slice(0, 60)}
            create={() => ({ situation: "", answer: "" })} max={10} add="Добавить пример">
            {(item, set) => <>
              <TextField label="Ситуация" max={600} rows={2} value={item.situation} change={(situation) => set({ ...item, situation })} />
              <TextField label="Ответ" max={1500} rows={4} value={item.answer} change={(answer) => set({ ...item, answer })} />
            </>}
          </Entries>
        </Section>
        <Section title="Словарик поиска" count={value.lexicon.length}>
          <LexiconFields value={value.lexicon} change={(lexicon) => setValue({ ...value, lexicon })} />
        </Section>
      </div>
    </div>
    <footer className="definition-controls ui-stack">
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <div className="ui-between">
        {dirty && <small>Есть несохранённые изменения</small>}
        <div className="book-actions">
          <Button variant="link" disabled={busy} onClick={() => {
            if (!dirty || window.confirm(leave)) onClose(false);
          }}>Отмена</Button>
          <Button variant="primary" disabled={busy || generating} onClick={save}>Сохранить</Button>
        </div>
      </div>
    </footer>
  </main>;
}
