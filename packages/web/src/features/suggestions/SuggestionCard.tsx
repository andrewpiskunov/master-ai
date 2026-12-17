import { useState, type ReactNode } from "react";
import { combatChanges, type ActiveSystem, type CombatState, type Document, type Suggestion, type SuggestionAccept } from "@master-ai/shared";
import { Button, IconButton } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import { Check, Pencil } from "lucide-react";
import { musicScene } from "../audio/music-scene.js";
import { ThumbnailImage } from "../images/ThumbnailImage.js";
import { CheckCard, type AddNote } from "../live/LivePanel.js";
import { UndoChange, type AppliedChange, type PinControl, type SaveCombat } from "../live/TablePlanPanel.js";
import { combatState, describe, entityLook } from "./suggestion-text.js";
import type { Suggestions } from "./useSuggestions.js";

// Всё, чем предложение пользуется на странице игры.
export type Table = {
  documents: Document[]; system?: ActiveSystem; systemId?: string | null; combat?: CombatState;
  change?: SaveCombat; pins?: PinControl; addNote?: AddNote;
  openCard?: (id: string) => void; openImages?: () => void;
  // Открывает сбор участников. Недоступно, пока он уже идёт.
  prepare?: (names: string[]) => void;
  // Вставляет просьбу в поле сообщения, отправляет её мастер.
  develop?: (text: string) => void;
};
type Of<K> = Extract<Suggestion["data"], { kind: K }>;
type Props = {
  item: Suggestion; suggestions: Suggestions; table: Table;
  // Отмена живёт дольше карточки: после записи боя карточка перестраивается.
  undo?: AppliedChange; applied(change?: AppliedChange): void;
};

export function SuggestionCard({ item, suggestions, table, undo, applied }: Props) {
  const { id, status, data, result, reason } = item;
  const { icon: Icon, kind, title } = describe(item);
  const busy = suggestions.busy.includes(id);
  const [failure, setFailure] = useState("");
  // Проверка уже в чате, но после броска мастер ещё выберет исход на этой карточке.
  const [rolling, setRolling] = useState(false);
  const error = suggestions.errors[id] || failure || (status === "new" && result.image?.state === "failed" ? result.image.error : "");
  const accept = (input?: SuggestionAccept) => suggestions.accept(id, input);
  const line = (text: ReactNode, children?: ReactNode) => <div className="game-fact offer-line" data-offer={id}>
    <Icon size={14} /><span>{text}</span>{children}
  </div>;

  if (status === "later") return line(<>Отложено · {kind} · {title}</>,
    <Button variant="link" disabled={busy} onClick={() => void suggestions.decide(id, "new")}>Вернуться</Button>);
  if (status === "dismissed") return line(<>Не нужно · {kind} · {title}</>,
    <Button variant="link" disabled={busy} onClick={() => void suggestions.decide(id, "new")}>Вернуть</Button>);
  if (status === "accepted" && data.kind === "combat" && undo && table.change && same(undo.after, table.combat)) {
    return <div data-offer={id}><UndoChange saved={undo} combat={table.combat} change={table.change} close={(undone) => {
      applied();
      if (undone) void suggestions.decide(id, "dismissed");
    }} /></div>;
  }
  if (status === "accepted" && !rolling) return <Done {...{ item, busy, error, table, accept, line }} stop={() => void suggestions.stop(id)} />;

  async function attempt(work: () => Promise<boolean>, message: string) {
    setFailure("");
    if (await work()) return accept();
    setFailure(message);
  }
  function body() {
    switch (data.kind) {
      case "combat": {
        const ready = combatState(item, table.combat) === "ready";
        return <>
          {data.changes.map((text, index) => <span key={index}>{text}</span>)}
          {!ready && <small>Трекер уже изменился. Проверьте актуальные значения во вкладке «Бой».</small>}
          {ready && table.change && table.combat && <Button variant="primary" disabled={busy} onClick={() => {
            const preview = combatChanges(table.combat!, data.actions);
            void attempt(async () => {
              const ok = await table.change!(preview.before, preview.after);
              if (ok) applied(preview);
              return ok;
            }, "Изменения не сохранены. Проверьте бой.");
          }}>Применить изменения</Button>}
        </>;
      }
      case "encounter": return <>
        <span>{title}</span>
        {table.prepare ? <Button variant="primary" disabled={busy} onClick={() => { table.prepare!(data.names); void accept(); }}>Подготовить бой</Button>
          : <small>Сбор участников уже открыт.</small>}
      </>;
      case "entity": return <Entity {...{ data, busy, accept, documents: table.documents }} />;
      case "card": return <Edited text={data.text} busy={busy} label={"Дополнение к карточке " + data.title}
        save={(text) => void accept({ text })} action="Дополнить карточку" />;
      case "pin": return table.pins && <Button variant="primary" disabled={busy} onClick={() =>
        void attempt(async () => table.pins!.ids.includes(data.documentId) || table.pins!.save(data.documentId, true), "Карточка не закреплена. Повторите.")}>
        Закрепить</Button>;
      case "check": return null;
      case "music": return <Button variant="primary" disabled={busy} onClick={() => {
        musicScene.send({ scene: data.scene, moods: data.moods, summary: "", energy: null, documents: [] }, "scene_change", "manual");
        void accept();
      }}>Включить музыку</Button>;
      case "image": return <Picture {...{ data, busy, accept }} waiting={suggestions.waiting === id} retry={result.image?.state === "failed"}
        touch={() => suggestions.hold(id)} />;
      case "idea": return <>
        {data.options.map((option) => <div key={option} className="offer-option">
          <span>{option}</span>
          {table.develop && <Button variant="link" disabled={busy} onClick={() => {
            table.develop!("Развей этот ход: " + option);
            void accept();
          }}>Развить</Button>}
        </div>)}
        <Button disabled={busy} onClick={() => void accept()}>Пригодилось</Button>
      </>;
      case "note": return <Facts {...{ data, busy }} save={(ids) => void accept({ ids })} />;
    }
  }
  const named = data.kind === "entity" || data.kind === "card" || data.kind === "pin" || data.kind === "music" || data.kind === "idea";
  const at = new Date(item.at);
  const rest = <>
    <Button variant="link" disabled={busy} onClick={() => void suggestions.decide(id, "later")}>Позже</Button>
    <Button variant="link" disabled={busy} onClick={() => void suggestions.decide(id, "dismissed")}>Не нужно</Button>
  </>;
  const alert = error && <small role="alert">{error}</small>;
  if (data.kind === "check") return <div className="offer" data-offer={id}>
    <CheckCard hint={data.hint} reason={reason} systemId={table.systemId} system={table.system} addNote={table.addNote}
      actor={table.documents.find((d) => d.id === data.hint.characterId)} actions={status === "new" && rest}
      done={(open) => { setRolling(!!open); if (status === "new") void accept(); }} />
    {alert}
  </div>;
  return <section className="table-actions ui-panel offer" data-offer={id} aria-label={kind + " · " + title}>
    <div className="ui-between">
      <strong className="ui-line"><Icon size={16} /><span>{kind}{named && " · " + title}</span></strong>
      <time dateTime={item.at}>{at.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>
    </div>
    {reason && <small className="offer-reason">«{reason}»</small>}
    <div className="offer-body">{body()}{rest}</div>
    {alert}
  </section>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function Done({ item, busy, error, table, accept, stop, line }: {
  item: Suggestion; busy: boolean; error?: string; table: Table; stop(): void;
  accept(input?: SuggestionAccept): void; line(text: ReactNode, children?: ReactNode): ReactNode;
}) {
  const { data, result } = item;
  const { kind, title } = describe(item);
  const { image, documentId } = result;
  const open = documentId && table.openCard && table.documents.some((d) => d.id === documentId) &&
    <Button variant="link" onClick={() => table.openCard!(documentId)}>Открыть</Button>;
  const picture = image?.state === "running" ? <div className="live-row">
      <small role="status">{data.kind === "image" ? "Создаю иллюстрацию…" : "Рисую изображение карточки…"}</small>
      <Button variant="link" disabled={busy} onClick={stop}>Остановить генерацию</Button>
    </div> : image?.image ? <div className="live-row">
      <ThumbnailImage imageId={image.image.id} alt={image.image.name} size={128} width={92} />
      {data.kind === "image" && table.openImages && <Button onClick={table.openImages}>Открыть в галерее</Button>}
      {data.kind === "image" && <small>Сохранено в сессии. Показ игрокам включается отдельно.</small>}
    </div> : image?.error && <small role="alert">{image.error}</small>;
  const extra = <>{picture}{error && <small role="alert">{error}</small>}</>;
  const block = (text: ReactNode, children?: ReactNode) => <div className="offer-done">{line(text, children)}{extra}</div>;
  switch (data.kind) {
    case "entity": return block(result.existing ? <>Связано с карточкой · {table.documents.find((d) => d.id === documentId)?.title ?? title}</>
      : <>{result.auto ? "Карточка создана автоматически" : "Карточка создана"} · {title}</>, <>{open}
        {!result.existing && image?.state !== "running" && !image?.image &&
          <Button variant="link" disabled={busy} onClick={() => accept({ portrait: true })}>{image ? "Повторить картинку" : "Нарисовать"}</Button>}</>);
    case "card": return block(<>Карточка дополнена · {title}</>, open);
    case "pin": return block(<>Закреплено · {title}</>, table.pins?.ids.includes(data.documentId) &&
      <Button variant="link" onClick={() => void table.pins!.save(data.documentId, false)}>Открепить</Button>);
    case "combat": return block(<>Бой обновлён · {data.changes.join(" · ")}</>);
    case "image": return block(image?.image ? "Иллюстрация готова" : kind);
    case "idea": return block(<>Ход принят · {title}</>);
    default: return block(<>{kind} · {title}</>);
  }
}

function Entity({ data, busy, accept, documents }: {
  data: Of<"entity">; busy: boolean; documents: Document[]; accept(input: SuggestionAccept): void;
}) {
  const [draft, setDraft] = useState<{ title: string; text: string }>();
  const [linking, setLinking] = useState(false);
  const { picture } = entityLook(data.type);
  const people = ["npc", "pc"];
  const cards = documents.filter((d) => d.type === data.type || people.includes(d.type) && people.includes(data.type));
  const edited = draft && { title: draft.title.trim(), ...(draft.text.trim() && { text: draft.text.trim() }) };
  const disabled = busy || edited?.title === "";
  return <>
    {draft ? <>
      <input aria-label="Название карточки" value={draft.title} maxLength={200} disabled={busy} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      <textarea aria-label="Что известно" rows={3} maxLength={2000} value={draft.text} disabled={busy} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
    </> : data.text && <span className="offer-text">{data.text}</span>}
    {data.detail && <small>Идея для карточки — {data.detail}</small>}
    <Button variant="primary" disabled={disabled} onClick={() => accept({ ...edited })}>Создать</Button>
    <Button disabled={disabled} onClick={() => accept({ ...edited, portrait: true })}>Создать с {picture}</Button>
    {!!cards.length && (linking ? <Select ariaLabel="Выберите карточку" placeholder="Выберите карточку" value="" disabled={busy}
      options={cards.map((d) => ({ value: d.id, label: d.title }))} onChange={(documentId) => accept({ documentId })} />
      : <Button variant="link" disabled={busy} onClick={() => setLinking(true)}>Уже есть</Button>)}
    {!draft && <IconButton label="Изменить перед созданием" disabled={busy} onClick={() => setDraft({ title: data.title, text: data.text })}><Pencil size={14} /></IconButton>}
  </>;
}

function Edited({ text, busy, label, action, save }: { text: string; busy: boolean; label: string; action: string; save(text: string): void }) {
  const [draft, setDraft] = useState<string>();
  return <>
    {draft === undefined ? <span className="offer-text">{text}</span>
      : <textarea aria-label={label} rows={3} maxLength={1000} value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} />}
    <Button variant="primary" disabled={busy || draft?.trim() === ""} onClick={() => save((draft ?? text).trim())}>{action}</Button>
    {draft === undefined && <IconButton label="Изменить текст" disabled={busy} onClick={() => setDraft(text)}><Pencil size={14} /></IconButton>}
  </>;
}

function Picture({ data, busy, waiting, retry, touch, accept }: {
  data: Of<"image">; busy: boolean; waiting: boolean; retry: boolean; touch(): void; accept(input: SuggestionAccept): void;
}) {
  // Пока мастер не правил текст, описание дополняется вслед за его речью.
  const [draft, setDraft] = useState<string>();
  const text = draft ?? data.text;
  return <>
    <textarea aria-label="Описание иллюстрации" rows={3} maxLength={2000} value={text} disabled={busy}
      onChange={(e) => { touch(); setDraft(e.target.value); }} />
    {waiting && <small role="status">Создам после паузы. Правка отключит автозапуск для этого кадра.</small>}
    <Button variant="primary" disabled={busy || !text.trim()} onClick={() => { touch(); accept({ text: text.trim() }); }}>
      {retry ? "Повторить" : "Создать иллюстрацию"}</Button>
  </>;
}

function Facts({ data, busy, save }: { data: Of<"note">; busy: boolean; save(ids: string[]): void }) {
  const [skipped, setSkipped] = useState<string[]>([]);
  const ids = data.items.map((item) => item.id).filter((id) => !skipped.includes(id));
  return <>
    <ul className="offer-facts">{data.items.map(({ id, title }) => <li key={id}>
      <label><input type="checkbox" checked={!skipped.includes(id)} disabled={busy}
        onChange={(e) => setSkipped((prev) => e.target.checked ? prev.filter((v) => v !== id) : [...prev, id])} />{title}</label>
    </li>)}</ul>
    <Button variant="primary" disabled={busy || !ids.length} onClick={() => save(ids)}><Check size={14} />Записать в журнал{data.items.length > 1 && " · " + ids.length}</Button>
  </>;
}
