import { Button, ErrorMessage } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BookDetails, BookReview, RuleHeading, SystemRule } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Chapters } from "./RuleTree.js";

type Changes = Omit<BookReview, "revision">;

function valid({ title, edit }: Changes) {
  return !!title.trim() && (!edit || !!edit.heading.trim() && !!edit.text.trim() &&
    (edit.page === null || Number.isSafeInteger(edit.page) && edit.page > 0));
}

function message(error: unknown) {
  return error instanceof Error && error.message && !(error instanceof TypeError)
    ? error.message : "Не удалось сохранить черновик. Проверьте соединение и повторите попытку.";
}

function useReviewSave(draft: BookDetails) {
  const revision = useRef(draft.review?.revision ?? 0);
  const pending = useRef<Changes>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const queue = useRef<ReturnType<typeof systemsApi.reviewBook>>();
  const [status, setStatus] = useState(draft.review ? "Восстановлен ваш выбор" : "");
  const [error, setError] = useState("");

  // Новый запрос получает номер версии только после ответа на предыдущий.
  function save(data: Changes) {
    clearTimeout(timer.current);
    pending.current = undefined;
    const previous = queue.current;
    const writing = (async () => {
      if (previous) await previous.catch(() => {});
      const result = await systemsApi.reviewBook(draft.systemId, draft.id, { ...data, revision: revision.current });
      revision.current = result.revision;
      return result;
    })();
    queue.current = writing;
    return writing.then((result) => {
      if (!pending.current && queue.current === writing) {
        setStatus("Черновик сохранён");
        setError("");
      }
      return result;
    });
  }

  function schedule(data: Changes) {
    clearTimeout(timer.current);
    pending.current = data;
    setError("");
    setStatus("Сохраняем…");
    if (valid(data)) timer.current = setTimeout(() => {
      void save(data).catch((e) => { setError(message(e)); setStatus(""); });
    }, 500);
    else setStatus("Проверьте название, заголовок, страницу и текст раздела.");
  }

  useEffect(() => {
    const finish = () => {
      if (pending.current && valid(pending.current)) void save(pending.current).catch(() => {});
    };
    window.addEventListener("pagehide", finish);
    return () => { window.removeEventListener("pagehide", finish); finish(); };
  }, []);

  return { schedule, save, status, error, setError };
}

export function Review({ draft, busy, onReload, onSave, onDelete, onClose }: {
  draft: BookDetails; busy: boolean; onReload: (draft: BookDetails) => void;
  onSave: (title: string, excluded: string[], revision: number) => void; onDelete: () => void; onClose: () => void;
}) {
  const recommended = () => draft.toc.filter((r) => r.suggestedExclude).map((r) => r.id);
  const [data, setData] = useState<Changes>(() => ({
    title: draft.title, excluded: draft.review?.excluded ?? recommended(), opened: draft.review?.opened ?? null,
    chapter: draft.review?.chapter ?? null,
  }));
  const { title, edit, opened, chapter } = data;
  const [saving, setSaving] = useState(false);
  const { schedule, save, status, error, setError } = useReviewSave(draft);
  const count = draft.toc.length - data.excluded.length;
  const text = useRef<HTMLTextAreaElement>(null);

  function change(patch: Partial<Changes>) {
    const next = { ...data, ...patch };
    setData(next);
    schedule(next);
  }
  function toggle(rules: RuleHeading[], checked: boolean) {
    const next = new Set(data.excluded);
    for (const rule of rules) {
      if (checked) next.delete(rule.id);
      else next.add(rule.id);
    }
    change({ excluded: [...next] });
  }
  function start(rule: SystemRule) {
    setData({ ...data, edit: {
      id: rule.id, heading: rule.path.at(-1)!, level: rule.path.length, text: rule.text, page: rule.page,
    } });
  }
  async function finish(action: "publish" | "later" | "done" | "split" | "merge" | "reset") {
    const next = { ...data };
    if (action === "reset") {
      if (!window.confirm("Вернуть исходные разделы и флажки? Правки разделов будут потеряны.")) return;
      next.reset = true;
      next.edit = undefined;
    }
    if (action === "merge" && edit) next.edit = { ...edit, merge: true };
    if (action === "split" && edit) {
      const cursor = text.current!.selectionStart;
      if (!edit.text.slice(0, cursor).trim() || !edit.text.slice(cursor).trim()) {
        setError("Поставьте курсор между двумя частями текста.");
        text.current!.focus();
        return;
      }
      next.edit = { ...edit, splitAt: cursor };
    }
    setSaving(true);
    try {
      const { revision, book } = await save(next);
      if (action === "publish") onSave(title.trim(), data.excluded, revision);
      else if (action === "later") onClose();
      else onReload(book ?? await systemsApi.book(draft.systemId, draft.id));
    } catch (e) {
      setError(message(e));
    } finally { setSaving(false); }
  }
  const index = useMemo(() => draft.toc.findIndex((r) => r.id === opened), [draft.toc, opened]);
  const previous = draft.toc[index - 1];
  const levels = Math.max(draft.toc[index]?.path.length ?? 1, (previous?.path.length ?? 0) + 1);
  return <section className="book-review ui-stack ui-panel" {...{ inert: saving || busy ? "" : undefined }}>
    <h2>Проверьте разделы</h2>
    <label>Название книги<input value={title} maxLength={300} onChange={(e) => change({ title: e.target.value })} /></label>
    {edit ? <div className="system-form">
      <label>Заголовок раздела<input autoFocus maxLength={500} value={edit.heading}
        onChange={(e) => change({ edit: { ...edit, heading: e.target.value } })} /></label>
      <div className="book-actions">
        <label>Страница<input type="number" min={1} placeholder="Неизвестна" value={edit.page ?? ""}
          onChange={(e) => change({ edit: { ...edit, page: e.target.value ? e.target.valueAsNumber : null } })} /></label>
        <label>Уровень<Select ariaLabel="Уровень" value={String(edit.level)} onChange={(v) => change({ edit: { ...edit, level: Number(v) } })}
          options={Array.from({ length: Math.min(100, levels) }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} /></label>
      </div>
      <label>Текст раздела<textarea ref={text} rows={10} value={edit.text} maxLength={2_000_000}
        onChange={(e) => change({ edit: { ...edit, text: e.target.value } })} /></label>
      <div className="book-actions">
        <Button disabled={!valid(data)} onClick={() => finish("done")}>Готово</Button>
        <Button variant="link" disabled={!valid(data)} onClick={() => finish("split")}>Разделить у курсора</Button>
        <Button variant="link" disabled={!valid(data) || !previous} onClick={() => finish("merge")}>Объединить с предыдущим</Button>
      </div>
      {previous && <small className="muted">При объединении останутся заголовок «{previous.path.at(-1)}» и страница предыдущего раздела.</small>}
    </div> : <>
      <p className="muted">Снимите флажки с лишних разделов. Нажмите на раздел, чтобы прочитать или исправить текст.</p>
      <div className="book-toc">
        <Chapters items={draft.toc} selection={{
          excluded: new Set(data.excluded), toggle, opened, chapter, open: (opened, chapter = null) => change({ opened, chapter }), edit: start,
        }} />
      </div>
      <Button variant="link" onClick={() => change({ excluded: recommended() })}>Вернуть рекомендации</Button>
    </>}
    <Button variant="link" disabled={!title.trim()} onClick={() => finish("reset")}>Вернуть исходную разметку</Button>
    <p aria-live="polite">Выбрано разделов {count} из {draft.toc.length}</p>
    {error ? <ErrorMessage>{error}</ErrorMessage> : <small className="muted" role="status">{status}</small>}
    <div className="book-actions">
      <Button variant="primary" disabled={!valid(data) || !count} onClick={() => finish("publish")}>Добавить в систему</Button>
      <Button variant="link" disabled={!valid(data)} onClick={() => finish("later")}>Проверить позже</Button>
      <Button variant="link" className="ui-danger" onClick={onDelete}>Удалить черновик</Button>
    </div>
  </section>;
}
