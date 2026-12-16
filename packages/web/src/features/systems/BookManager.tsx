import { useEffect, useRef, useState } from "react";
import type { BookDetails, SystemBook } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { plural } from "../../lib/format.js";
import { Modal } from "../../ui/Modal.js";
import { Review } from "./BookReview.js";

export function BookManager({ id, books, refresh }: { id: string; books: SystemBook[]; refresh: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController>();
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState("");
  const [pasteTitle, setPasteTitle] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [draft, setDraft] = useState<BookDetails>();
  const [editing, setEditing] = useState<SystemBook>();
  const [deleting, setDeleting] = useState<SystemBook>();
  const [error, setError] = useState("");
  useEffect(() => () => controller.current?.abort(), []);

  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error && e.message && !(e instanceof TypeError) ? e.message : "Не удалось открыть книгу. Проверьте соединение и повторите попытку.");
    } finally { setBusy(false); }
  }

  function upload(file: File) {
    const abort = new AbortController();
    controller.current = abort;
    setUploading(true);
    void perform(async () => {
      try {
        const result = await systemsApi.upload(id, file, abort.signal);
        if (!abort.signal.aborted) {
          setDraft(result);
          setPaste(false);
          setText("");
          setPasteTitle("");
          refresh();
        }
      } catch (e) {
        if (!abort.signal.aborted) throw e;
      } finally {
        controller.current = undefined;
        setUploading(false);
      }
    });
  }

  function save(book: SystemBook, value: string, excluded: string[], revision?: number) {
    void perform(async () => {
      await systemsApi.saveBook(id, book.id, value, excluded, revision);
      setEditing(undefined);
      setDraft(undefined);
      refresh();
    });
  }

  function remove(book: SystemBook) {
    void perform(async () => {
      await systemsApi.deleteBook(id, book.id);
      setDeleting(undefined);
      setDraft(undefined);
      refresh();
    });
  }

  function closeModal() {
    if (busy) return;
    setError("");
    setEditing(undefined);
    setDeleting(undefined);
  }

  return <section className="system-books">
    <h3>Книги</h3>
    {!draft && <>
      {books.map((book) => <div key={book.id} className="book-row">
        <div><strong>{book.title}</strong>
          <small className="muted">{book.pageCount !== null && `${book.pageCount} стр. · `}
            {book.ruleCount} {plural(book.ruleCount, ["раздел", "раздела", "разделов"])}
          </small>
        </div>
        {book.status === "draft"
          ? <button className="btn-ghost" disabled={busy} onClick={() => perform(async () => setDraft(await systemsApi.book(id, book.id)))}>
            Проверьте разделы
          </button>
          : <button className="btn-ghost" disabled={busy} onClick={() => { setEditing(book); setNewTitle(book.title); setError(""); }}>Переименовать</button>}
        <button className="btn-ghost" aria-label={`Удалить книгу «${book.title}»`} disabled={busy}
          onClick={() => { setDeleting(book); setError(""); }}>Удалить</button>
      </div>)}
      <p className="muted book-privacy">Текст остаётся в базе на этом компьютере и не попадает в экспорт кампании. ИИ получает до пяти подходящих разделов на вопрос.</p>
      {uploading ? <div className="book-actions">
        <span role="status">Читаем книгу и ищем разделы…</span>
        <button className="btn-ghost" onClick={() => controller.current?.abort()}>Отменить загрузку</button>
      </div> : <div className="book-actions">
        <input hidden ref={picker} type="file" accept=".pdf,.md,.txt" aria-label="Файл книги" onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload(file);
        }} />
        <button disabled={busy} onClick={() => picker.current?.click()}>Добавить книгу</button>
        <button disabled={busy} className="btn-ghost" aria-expanded={paste}
          onClick={() => { setPaste(!paste); setError(""); }}>Вставить текст</button>
        <small className="muted">PDF до 200 МБ · Markdown и TXT до 20 МБ</small>
      </div>}
      {paste && !uploading && <form className="system-form" onSubmit={(e) => {
        e.preventDefault();
        upload(new File([text], pasteTitle.trim() + ".md"));
      }}>
        <label>Название книги<input required maxLength={300} value={pasteTitle} onChange={(e) => setPasteTitle(e.target.value)} /></label>
        <label>Текст книги<textarea required rows={7} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <button disabled={busy || !pasteTitle.trim() || !text.trim()}>Найти разделы</button>
      </form>}
    </>}
    {draft && <Review key={draft.review?.revision ?? 0} draft={draft} busy={busy} onReload={setDraft}
      onSave={(value, excluded, revision) => save(draft, value, excluded, revision)}
      onDelete={() => { setDeleting(draft); setError(""); }} onClose={() => { setDraft(undefined); setError(""); refresh(); }} />}
    {busy && !uploading && <p role="status">Обрабатываем книгу…</p>}
    {error && !editing && !deleting && <p role="alert">{error}</p>}
    {editing && <Modal title="Переименовать книгу" onClose={closeModal}>
      <form className="system-form" onSubmit={(e) => { e.preventDefault(); save(editing, newTitle.trim(), []); }}>
        <label>Название книги<input autoFocus required maxLength={300} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} /></label>
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={closeModal}>Отмена</button>
          <button disabled={busy || !newTitle.trim()}>Сохранить</button>
        </div>
      </form>
    </Modal>}
    {deleting && <Modal title={deleting.status === "draft" ? "Удалить черновик?" : "Удалить книгу?"} onClose={closeModal}>
      <p>«{deleting.title}» и все разделы этой книги будут удалены из системы.</p>
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button autoFocus className="btn-ghost" onClick={closeModal}>Отмена</button>
        <button className="btn-danger" disabled={busy} onClick={() => remove(deleting)}>Удалить</button>
      </div>
    </Modal>}
  </section>;
}
