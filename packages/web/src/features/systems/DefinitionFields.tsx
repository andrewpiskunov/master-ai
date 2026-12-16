import { Button } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import type { ReactNode } from "react";
import type { GameSystem, SheetSection, SystemCheck, SystemTrack } from "@master-ai/shared";

export const temporaryKey = () => "@" + crypto.randomUUID();
export const removal = "Значения останутся в карточках, но перестанут показываться. Продолжить?";

export function Entries<T>({ items, change, add, create, children, max, warn, name }: {
  items: T[]; change: (items: T[]) => void; add: string; create: () => T; max: number; warn?: boolean;
  name: (item: T) => string; children: (item: T, edit: (item: T) => void) => ReactNode;
}) {
  function move(from: number, to: number) {
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
  }
  return <div className="definition-list">
    {items.map((item, index) => {
      const title = name(item) || "Запись " + (index + 1);
      return <div role="group" aria-label={title} key={index} className="definition-row">
        <strong>{title}</strong>
        {children(item, (value) => change(items.map((old, i) => index === i ? value : old)))}
        <div className="book-actions">
          <Button variant="link" aria-label={"Выше — " + title} disabled={!index}
            onClick={() => move(index, index - 1)}>↑ Выше</Button>
          <Button variant="link" aria-label={"Ниже — " + title} disabled={index === items.length - 1}
            onClick={() => move(index, index + 1)}>↓ Ниже</Button>
          <Button variant="link" aria-label={"Удалить — " + title} onClick={() => {
            if (!warn || window.confirm(removal)) change(items.filter((_, i) => index !== i));
          }}>Удалить</Button>
        </div>
      </div>;
    })}
    <Button variant="link" disabled={items.length >= max} onClick={() => change([...items, create()])}>{add}</Button>
  </div>;
}

export function Choice<T extends string>({ label, options, value, change }: {
  label: string; options: Record<T, string>; value: T; change: (value: T) => void;
}) {
  return <label>{label}<Select ariaLabel={label} value={value} onChange={(v) => change(v as T)}
    options={Object.keys(options).map((key) => ({ value: key, label: options[key as T] }))} /></label>;
}

export function TextField({ label, value, change, max = 80, rows }: {
  label: string; value: string; change: (value: string) => void; max?: number; rows?: number;
}) {
  return <label>{label}{rows
    ? <textarea maxLength={max} value={value} rows={rows} onChange={(e) => change(e.target.value)} />
    : <input maxLength={max} value={value} onChange={(e) => change(e.target.value)} />}</label>;
}

function outcome(name = "") {
  return { id: temporaryKey(), name, description: "" };
}

export function newCheck(): SystemCheck {
  return { id: temporaryKey(), name: "", kind: "modifier", when: "", basis: "", dice: "1d20",
    outcomes: [outcome("Успех"), outcome("Провал")] };
}

function checkKind(check: SystemCheck, kind: SystemCheck["kind"]): SystemCheck {
  const { id, name, when, basis, outcomes } = check;
  const base = { id, name, when, basis, outcomes };
  if (kind === "pool") return { ...base, kind, die: 10, successAt: 8 };
  if (kind === "bands") {
    const options = outcomes.length >= 2 ? outcomes : [outcome("Успех"), outcome("Провал")];
    return { ...base, kind, dice: "2d6", outcomes: options,
      bands: [{ min: null, max: 6, outcome: options[1].id }, { min: 7, max: null, outcome: options[0].id }] };
  }
  return { ...base, kind, dice: check.kind === "pool" ? "1d20" : check.dice };
}

export function CheckFields({ check, edit }: { check: SystemCheck; edit: (check: SystemCheck) => void }) {
  return <>
    <div className="definition-grid">
      <TextField label="Название проверки" value={check.name} change={(name) => edit({ ...check, name })} />
      <Choice label="Вид проверки" value={check.kind} change={(kind) => edit(checkKind(check, kind))} options={{
        modifier: "С модификатором против сложности", pool: "Пул кубов", bands: "По диапазонам", under: "Не выше значения",
      }} />
      {check.kind === "pool" ? <>
        <label>Грани куба<input type="number" min={2} max={100} value={check.die || ""}
          onChange={(e) => edit({ ...check, die: Number(e.target.value) })} /></label>
        <label>Успех от<input type="number" min={1} max={100} value={check.successAt || ""}
          onChange={(e) => edit({ ...check, successAt: Number(e.target.value) })} /></label>
      </> : <TextField label="Кубы, например 2d6" value={check.dice} change={(dice) => edit({ ...check, dice })} max={8} />}
    </div>
    <TextField label="Когда применять" value={check.when} change={(when) => edit({ ...check, when })} max={600} rows={2} />
    <TextField label="От чего зависит" value={check.basis} change={(basis) => edit({ ...check, basis })} max={400} />
    <h3>Исходы · {check.outcomes.length}</h3>
    <Entries items={check.outcomes} change={(outcomes) => edit({ ...check, outcomes })} max={8}
      name={(o) => o.name} add="Добавить исход" create={() => outcome()}>
      {(item, set) => <>
        <TextField label="Название исхода" value={item.name} change={(name) => set({ ...item, name })} />
        <TextField label="Описание исхода" value={item.description} change={(description) => set({ ...item, description })} max={400} />
      </>}
    </Entries>
    {check.kind === "bands" && <>
      <h3>Диапазоны · {check.bands.length}</h3>
      <p className="muted">Оставьте границу пустой, если ограничения нет.</p>
      <Entries items={check.bands} change={(bands) => edit({ ...check, bands })} max={8}
        name={(b) => `${b.min ?? "−∞"} … ${b.max ?? "+∞"}`} add="Добавить диапазон"
        create={() => ({ min: null, max: null, outcome: check.outcomes[0]?.id ?? "" })}>
        {(item, set) => <div className="definition-grid">
          {(["min", "max"] as const).map((key) => <label key={key}>{key === "min" ? "От" : "До"}
            <input type="number" value={item[key] ?? ""}
              onChange={(e) => set({ ...item, [key]: e.target.value === "" ? null : Number(e.target.value) })} />
          </label>)}
          <label>Исход<Select ariaLabel="Исход" value={item.outcome} onChange={(outcome) => set({ ...item, outcome })}
            options={[{ value: "", label: "Выберите исход" }, ...check.outcomes.map((o, i) => ({
              value: o.id, label: o.name || "Исход " + (i + 1),
            }))]} /></label>
        </div>}
      </Entries>
    </>}
  </>;
}

export function TrackFields({ track, edit }: { track: SystemTrack; edit: (track: SystemTrack) => void }) {
  return <>
    <div className="definition-grid">
      <TextField label="Название шкалы" value={track.name} change={(name) => edit({ ...track, name })} />
      <Choice label="Вид шкалы" value={track.kind} options={{ number: "Число", boxes: "Клетки", clock: "Часы" }}
        change={(kind) => edit({ ...track, kind })} />
      <Choice label="Направление" value={track.direction} options={{ down: "К нулю", up: "К максимуму" }}
        change={(direction) => edit({ ...track, direction })} />
      <label>Максимум<input placeholder="У каждого свой" type="number" value={track.max ?? ""} min={1} max={999}
        onChange={(e) => edit({ ...track, max: e.target.value ? Number(e.target.value) : null })} /></label>
    </div>
    <TextField label="Что происходит на границе" value={track.atLimit} change={(atLimit) => edit({ ...track, atLimit })} max={400} />
  </>;
}

export function SheetFields({ sections, change }: { sections: SheetSection[]; change: (sections: SheetSection[]) => void }) {
  return <>
    <p className="muted">На непустом листе шкалы появятся автоматически. Для личного максимума числовой шкалы оставьте её максимум пустым.</p>
    <Entries items={sections} change={change} max={20} name={(s) => s.title} add="Добавить раздел" warn
      create={() => ({ title: "", fields: [] })}>
      {(section, set) => <>
        <TextField label="Заголовок раздела" value={section.title} change={(title) => set({ ...section, title })} />
        <h3>Поля · {section.fields.length}</h3>
        <Entries<SheetSection["fields"][number]> items={section.fields} change={(fields) => set({ ...section, fields })} max={60} warn
          add="Добавить поле" name={(field) => field.label} create={() => ({ id: temporaryKey(), label: "", type: "text" })}>
          {(field, edit) => <div className="definition-grid">
            <TextField label="Подпись поля" value={field.label} change={(label) => edit({ ...field, label })} />
            <Choice label="Тип поля" value={field.type}
              options={{ text: "Строка", longtext: "Заметка", number: "Число", checkbox: "Флажок", select: "Список" }}
              change={(type) => edit({ ...field, type })} />
            {field.type === "select" && <label>Варианты по одному в строке<textarea rows={4} value={field.options?.join("\n") ?? ""}
              onChange={(e) => edit({ ...field, options: e.target.value.split("\n") })} /></label>}
          </div>}
        </Entries>
      </>}
    </Entries>
  </>;
}

export function LexiconFields({ value, change }: { value: GameSystem["lexicon"]; change: (value: GameSystem["lexicon"]) => void }) {
  return <>
    <p className="muted">Для нескольких переводов разделите термины знаком /. Для каждой фразы должны встретиться все значимые слова.</p>
    <Entries items={value} change={change} max={300} add="Добавить термин" name={(entry) => entry.term}
      create={() => ({ term: "", words: [] })}>
      {(entry, set) => <>
        <TextField label="Термин из книги" value={entry.term} max={120} change={(term) => set({ ...entry, term })} />
        <label>Слова и фразы по одной в строке<textarea rows={4} value={entry.words.join("\n")}
          onChange={(e) => set({ ...entry, words: e.target.value.split("\n") })} /></label>
      </>}
    </Entries>
  </>;
}
