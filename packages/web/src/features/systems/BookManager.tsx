import { useEffect, useRef, useState } from "react";
import type { BookDetails, RuleHeading, SystemBook } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { plural } from "../../lib/format.js";
import { Modal } from "../../ui/Modal.js";
import { BookOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge, Button, EmptyState, ErrorMessage, Loading, Row } from "../../ui/Controls.js";
import { Menu } from "../../ui/Popover.js";
import { Chapters } from "./RuleTree.js";
import { Review } from "./BookReview.js";

export function BookManager({ id, books, toc, refresh }: {
  id: string; books: SystemBook[]; toc: RuleHeading[]; refresh: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController>();
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File>();
  const [title, setTitle] = useState("");
  const [checking, setChecking] = useState<SystemBook>();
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

  function upload(source: File) {
    const abort = new AbortController();
    controller.current = abort;
    setUploading(true);
    void perform(async () => {
      try {
        const result = await systemsApi.upload(id, source, abort.signal);
        if (!abort.signal.aborted) {
          setAdding(false);
          setDraft({ ...result, title: title.trim() });
          setPaste(false);
          setText("");
          setFile(undefined);
          setTitle("");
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

  function cancelUpload() {
    if (uploading) controller.current?.abort();
    setAdding(false);
    setPaste(false);
    setFile(undefined);
    setTitle("");
    setError("");
  }

  const chapters = checking && toc.filter((r) => r.bookId === checking.id);
  return <section className="ui-stack">
    {!draft && <>
      <div className="ui-between">
        <h2>Книги правил</h2>
        <Button variant="primary" disabled={busy} onClick={() => setAdding(true)}><Plus size={16} />Добавить книгу</Button>
      </div>
      {books.length ? <div className="ui-panel book-list">
        {books.map((book) => <Row key={book.id} className="book-row">
          <div className="ui-col">
            <div className="book-actions">
              <strong>{book.title}</strong>
              {book.status === "ready" && <Badge tone="success">Проверена</Badge>}
            </div>
            <small>{book.pageCount !== null && book.pageCount + " стр. · "}
              {book.ruleCount} {plural(book.ruleCount, ["раздел", "раздела", "разделов"])}
            </small>
          </div>
          {book.status === "draft"
            ? <Button disabled={busy} onClick={() => perform(async () => setDraft(await systemsApi.book(id, book.id)))}>
              Проверить
            </Button>
            : <Button disabled={busy} onClick={() => setChecking(book)}>Оглавление</Button>}
          <Menu label={"Действия с книгой «" + book.title + "»"} disabled={busy}
            items={[
              ...(book.status === "ready" ? [{ label: "Переименовать", icon: <Pencil size={16} />,
                onClick: () => { setEditing(book); setNewTitle(book.title); setError(""); } }] : []),
              { label: "Удалить книгу", danger: true, icon: <Trash2 size={16} />, onClick: () => { setDeleting(book); setError(""); } }]} />
        </Row>)}
      </div> : <EmptyState icon={<BookOpen size={24} />}>Добавьте книгу для поиска по правилам.</EmptyState>}
      <small>Текст остаётся в базе на этом компьютере и не попадает в экспорт кампании. ИИ получает до пяти подходящих разделов на вопрос.</small>
      {adding && <Modal title={uploading ? "Проверка книги" : "Добавить книгу"} onClose={cancelUpload}>
        {uploading ? <>
          <Loading>Читаем книгу и ищем разделы…</Loading>
          <div className="modal-actions"><Button onClick={cancelUpload}>Отменить загрузку</Button></div>
        </> : <form className="system-form" onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim() || busy) return;
          if (paste && text.trim()) upload(new File([text], title.trim() + ".md"));
          else if (!paste && file) upload(file);
        }}>
          <label>Название книги<input autoFocus required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <div className="book-actions">
            <input hidden ref={picker} type="file" accept=".pdf,.md,.txt" aria-label="Файл книги" onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setFile(file);
              setPaste(false);
              setError("");
              if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, "").slice(0, 300));
            }} />
            <Button disabled={busy} onClick={() => picker.current?.click()}>Выбрать файл</Button>
            <Button variant="link" disabled={busy} aria-expanded={paste}
              onClick={() => { setPaste(!paste); setError(""); }}>Вставить текст</Button>
          </div>
          {paste ? <label>Текст книги<textarea required rows={7} value={text} onChange={(e) => setText(e.target.value)} /></label>
            : <small>{file?.name ?? "PDF до 200 МБ · Markdown и TXT до 20 МБ"}</small>}
          {error && <ErrorMessage>{error}</ErrorMessage>}
          <div className="modal-actions">
            <Button variant="link" onClick={cancelUpload}>Отмена</Button>
            <Button variant="primary" type="submit" disabled={busy || !title.trim() || (paste ? !text.trim() : !file)}>
              Проверить книгу
            </Button>
          </div>
        </form>}
      </Modal>}
    </>}
    {draft && <Review key={draft.review?.revision ?? 0} draft={draft} busy={busy} onReload={setDraft}
      onSave={(value, excluded, revision) => save(draft, value, excluded, revision)}
      onDelete={() => { setDeleting(draft); setError(""); }} onClose={() => { setDraft(undefined); setError(""); refresh(); }} />}
    {busy && !uploading && <p role="status">Обрабатываем книгу…</p>}
    {error && !adding && !editing && !deleting && <ErrorMessage>{error}</ErrorMessage>}
    {checking && <Modal title="Оглавление" className="system-modal" onClose={() => setChecking(undefined)}
      footer={<Button variant="primary" onClick={() => setChecking(undefined)}>Готово</Button>}>
      <div className="ui-stack">
        <strong>{checking.title}</strong>
        {chapters?.length ? <Chapters items={chapters} /> : <EmptyState>В книге нет доступных разделов.</EmptyState>}
      </div>
    </Modal>}
    {editing && <Modal title="Переименовать книгу" onClose={closeModal}>
      <form className="system-form" onSubmit={(e) => { e.preventDefault(); save(editing, newTitle.trim(), []); }}>
        <label>Название книги<input autoFocus required maxLength={300} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} /></label>
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <div className="modal-actions">
          <Button variant="link" onClick={closeModal}>Отмена</Button>
          <Button type="submit" variant="primary" disabled={busy || !newTitle.trim()}>Сохранить</Button>
        </div>
      </form>
    </Modal>}
    {deleting && <Modal title={deleting.status === "draft" ? "Удалить черновик?" : "Удалить книгу?"} onClose={closeModal}>
      <p>«{deleting.title}» и все разделы этой книги будут удалены из системы.</p>
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <div className="modal-actions">
        <Button autoFocus variant="link" onClick={closeModal}>Отмена</Button>
        <Button className="ui-danger" disabled={busy} onClick={() => remove(deleting)}>Удалить</Button>
      </div>
    </Modal>}
  </section>;
}
