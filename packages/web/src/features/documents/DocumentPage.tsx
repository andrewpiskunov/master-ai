import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Trash2, Bookmark as BookmarkIcon, Printer, Pencil, Replace, Plus, Check, Loader, Image as ImageIcon, X } from "lucide-react";
import { DOCUMENT_TYPES, getDocumentType, getTemplate, previousSession, statusLabel, DISPOSITIONS, getDisposition, hasDisposition, readSheet, sheetPrompt, sheetSections, withSheet, type Document, type RecapLog, type Sheet } from "@master-ai/shared";
import { api, request } from "../../api/client.js";
import { DocumentEditor, markdownToDoc, type DocumentEditorHandle } from "./editor/DocumentEditor.js";
import { useGoBack } from "../../hooks/useGoBack.js";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { useToast } from "../../ui/toast.js";
import { Badge, Button, ErrorMessage, IconButton, Loading, Tabs } from "../../ui/Controls.js";
import { Menu } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { Modal } from "../../ui/Modal.js";
import { DocumentImages } from "../images/DocumentImages.js";
import { ImagePreview } from "../images/ImageViewer.js";
import { useImageDeletion } from "../images/image-deletions.js";
import { DocumentAssistant } from "../assistant/DocumentAssistant.js";
import { blockKey, type NewEntity, type EditEntity } from "../assistant/assistant-blocks.js";
import { PlayPanel } from "../play/PlayPanel.js";
import { SessionSounds } from "../audio/SessionSounds.js";
import { CardMusic } from "../audio/CardMusic.js";
import { MentionedInPanel } from "./MentionedInPanel.js";
import { TypeBadge, typeColor, useCampaign } from "../campaigns/shared.js";
import { isBookmarked, toggleBookmark } from "../../hooks/useBookmarks.js";
import { pmText } from "../../lib/prosemirror-text.js";
import { streamComplete } from "../../api/stream.js";
import { useDefinition } from "../systems/useDefinition.js";
import { CharacterSheet } from "./CharacterSheet.js";
import { loadAfterSave, saveFields } from "./field-saves.js";
import "./document.css";

const tools = { play: "Материалы", mentions: "Связи", images: "Изображения" };
const panels = { sheet: "Лист", assistant: "Помощник", ...tools };
type Panel = keyof typeof panels;

// Извлекает блок полей раздела из markdown-шаблона (строки под «## Заголовок» до следующего «## »).
function sectionFieldBlock(template: string, heading: string): string {
  const lines = template.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading.trim()}`);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
}

export function DocumentPage() {
  const { campaignId, documentId } = useParams<{ campaignId: string; documentId: string }>();
  const navigate = useNavigate();
  const goBack = useGoBack(`/campaigns/${campaignId ?? ""}`);
  const { showToast } = useToast();
  const campaignCtx = useCampaign();
  const { system, error: systemError } = useDefinition(campaignCtx?.campaign?.systemId);
  const allDocuments = campaignCtx?.documents ?? [];
  const mentions = useMemo(
    () => allDocuments.filter((d) => d.id !== documentId).map((d) => ({ title: d.title, type: d.type, href: `/campaigns/${d.campaignId}/documents/${d.id}` })),
    [allDocuments, documentId],
  );
  const [doc, setDoc] = useState<Document | null>(null);
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<string>("");
  const [contentJson, setContentJson] = useState<unknown>(null);
  const [fields, setFields] = useState<Record<string, unknown>>({});
  const [choosingType, setChoosingType] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const [loadError, setLoadError] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Предложение ИИ создать сущность, совпавшую по имени и типу с существующей.
  const [dupEntity, setDupEntity] = useState<NewEntity | null>(null);
  const [selectedPanel, setPanel] = useState<Panel>();
  const wide = useMediaQuery("(min-width: 1800px)");
  // Одноразовая подсказка о назначении вкладок правой панели.
  const [tabsHint, setTabsHint] = useState(() => {
    try { return localStorage.getItem("master-ai:doc-tabs-hint-seen") !== "1"; } catch { return true; }
  });
  const [marked, setMarked] = useState(false);
  const [addingTag, setAddingTag] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const editorRef = useRef<DocumentEditorHandle>(null);
  // Актуальные fields для обработчиков, которые могут сработать до ре-рендера
  // (например, два применения doc-блоков подряд) — иначе второй PATCH затрёт ключ первого.
  const fieldsRef = useRef<Record<string, unknown>>({});
  const [sheetStatus, setSheetStatus] = useState("");
  const pendingSheet = useRef<{ flush: (keepalive?: boolean) => void; timer: ReturnType<typeof setTimeout> } | null>(null);
  const sheetRevision = useRef(0);
  const sheetBase = useRef<Sheet>({});
  const sheetDirty = useRef(false);
  useEffect(() => {
    const hide = () => pendingSheet.current?.flush(true);
    window.addEventListener("pagehide", hide);
    setSheetStatus("");
    return () => {
      window.removeEventListener("pagehide", hide);
      pendingSheet.current?.flush();
    };
  }, [documentId, system?.id]);
  // Снимок последнего сохранённого состояния — чтобы автосохранение не дёргало сервер зря.
  const savedRef = useRef<{ title: string; content: string } | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [fillingHeading, setFillingHeading] = useState<string | null>(null);
  const currentDocumentId = useRef(documentId);
  currentDocumentId.current = documentId;
  const imageRefreshVersion = useRef(0);
  const [imagesRevision, setImagesRevision] = useState(0);
  const documentVisit = useRef(0);
  useEffect(() => { imageRefreshVersion.current++; documentVisit.current++; }, [documentId]);
  const pageActive = useRef(true);
  useEffect(() => {
    pageActive.current = true;
    return () => { pageActive.current = false; };
  }, []);

  // Обновляем только метаданные изображения: серверный ответ не заменяет черновик.
  function applyImageDocument(updated: Document) {
    if (!pageActive.current || currentDocumentId.current !== updated.id) return;
    imageRefreshVersion.current++;
    function mergeAvatarField(current: Record<string, unknown>) {
      const next = { ...current };
      delete next.avatarImageId;
      if (typeof updated.fields?.avatarImageId === "string") next.avatarImageId = updated.fields.avatarImageId;
      return next;
    }
    fieldsRef.current = mergeAvatarField(fieldsRef.current);
    setFields((current) => mergeAvatarField(current));
    setDoc((current) => current?.id === updated.id ? { ...current, avatar: updated.avatar, fields: mergeAvatarField(current.fields ?? {}) } : current);
    campaignCtx?.reload();
  }

  async function refreshImageDocument(refreshGallery = false) {
    const id = documentId;
    if (!id) return;
    const version = ++imageRefreshVersion.current;
    try {
      const updated = await api.getDocument(id);
      if (!pageActive.current || currentDocumentId.current !== id || version !== imageRefreshVersion.current) return;
      applyImageDocument(updated);
      if (refreshGallery) setImagesRevision((value) => value + 1);
    } catch {
      if (pageActive.current && currentDocumentId.current === id && version === imageRefreshVersion.current) showToast("Не удалось обновить аватар");
    }
  }

  useImageDeletion(() => { void refreshImageDocument(true); });

  function mutationVersion() { return { image: imageRefreshVersion.current, visit: documentVisit.current, fields: fieldsRef.current }; }
  // Full-document responses can arrive after an avatar change. Apply their
  // ordinary fields while retaining the newer avatar already shown in the UI.
  function applySavedDocument(updated: Document, started: ReturnType<typeof mutationVersion>): boolean {
    if (!pageActive.current || currentDocumentId.current !== updated.id || started.visit !== documentVisit.current) return false;
    const retainAvatar = started.image !== imageRefreshVersion.current;
    const nextFields = { ...(!system || started.fields === fieldsRef.current ? updated.fields : fieldsRef.current) };
    if (sheetDirty.current) nextFields.sheet = fieldsRef.current.sheet;
    if (retainAvatar) {
      delete nextFields.avatarImageId;
      if (typeof fieldsRef.current.avatarImageId === "string") nextFields.avatarImageId = fieldsRef.current.avatarImageId;
    }
    fieldsRef.current = nextFields;
    setFields(nextFields);
    setDoc((current) => current?.id === updated.id ? { ...updated, fields: nextFields, ...(retainAvatar ? { avatar: current.avatar } : {}) } : current);
    setStatus(updated.status ?? "");
    return true;
  }

  useEffect(() => { if (documentId) setMarked(isBookmarked(documentId)); }, [documentId]);

  function toggleMark() {
    if (!doc) return;
    setMarked(toggleBookmark({ id: doc.id, campaignId: doc.campaignId, title: doc.title, type: doc.type }));
  }

  useEffect(() => {
    if (!documentId) return;
    // Прячем редактор на время загрузки: TipTap инициализирует контент только
    // при монтировании, поэтому редактор должен монтироваться уже с новым документом.
    setDoc(null);
    setPanel(undefined);
    setLoadError(false);
    setAddingTag(false);
    setTagInput("");
    setSaveState("idle");
    let active = true;
    loadAfterSave(documentId).then((d) => {
      if (!active) return;
      setDoc(d);
      setTitle(d.title);
      setStatus(d.status ?? "");
      setContentJson(d.contentJson);
      fieldsRef.current = d.fields ?? {};
      sheetBase.current = {};
      sheetDirty.current = false;
      setFields(fieldsRef.current);
      savedRef.current = { title: d.title, content: JSON.stringify(d.contentJson) };
    }).catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [documentId, showToast]);

  // Автосохранение заголовка и текста — с задержкой, без кнопки «Сохранить».
  useEffect(() => {
    if (!doc || !documentId) return;
    const content = JSON.stringify(contentJson);
    if (savedRef.current && savedRef.current.title === title && savedRef.current.content === content) return;
    const timer = setTimeout(() => {
      setSaveState("saving");
      api.updateDocument(documentId, { title, contentJson })
        .then((updated) => { savedRef.current = { title: updated.title, content: JSON.stringify(updated.contentJson) }; setSaveState("saved"); })
        .catch(() => { showToast("Не удалось сохранить"); setSaveState("idle"); });
    }, 700);
    return () => clearTimeout(timer);
  }, [title, contentJson, doc, documentId, showToast]);

  // Мгновенно сохраняет «тег» (статус, отношение, пометку) — как в Arks, без кнопки «Сохранить».
  async function patchDoc(p: { status?: string | null; fields?: Record<string, unknown> }) {
    if (!documentId || !doc) return;
    const previous = fieldsRef.current;
    const patch = p.fields ? {
      ...p, expectedUpdatedAt: doc.updatedAt,
      expectedFields: Object.fromEntries(Object.keys(p.fields).map((key) => [key, previous[key]])),
    } : p;
    const draft = { ...previous, ...p.fields };
    if (p.fields && system) {
      fieldsRef.current = draft;
      setFields(draft);
    }
    const started = mutationVersion();
    try {
      const updated = await saveFields(documentId, patch);
      if (!applySavedDocument(updated, started)) return;
      campaignCtx?.reload();
    } catch {
      if (draft === fieldsRef.current) {
        fieldsRef.current = previous;
        setFields(previous);
      }
      showToast("Не удалось сохранить");
    }
  }

  function changeSheet(sheet: Sheet) {
    if (!doc || !system) return;
    if (!sheetDirty.current) sheetBase.current = readSheet(fieldsRef.current, system.id);
    sheetDirty.current = true;
    const next = withSheet(fieldsRef.current, system.id, sheet);
    fieldsRef.current = next;
    setFields(next);
    setSheetStatus("Сохранение…");
    const visit = documentVisit.current;
    const revision = ++sheetRevision.current;
    if (pendingSheet.current) clearTimeout(pendingSheet.current.timer);
    const flush = (keepalive = false) => {
      if (!pendingSheet.current) return;
      clearTimeout(pendingSheet.current.timer);
      pendingSheet.current = null;
      const base = sheetBase.current;
      sheetBase.current = sheet;
      void saveFields(doc.id, {
        fields: { sheet: { [system.id]: sheet } }, expectedFields: { sheet: { [system.id]: base } },
        expectedUpdatedAt: doc.updatedAt, expectedSystemId: system.id,
      }, keepalive).then((updated) => {
        if (visit === documentVisit.current && revision === sheetRevision.current) {
          fieldsRef.current = withSheet(fieldsRef.current, system.id, readSheet(updated.fields, system.id));
          setFields(fieldsRef.current);
          sheetDirty.current = false;
          setSheetStatus("Сохранено");
        }
        campaignCtx?.reload();
      }).catch((error) => {
        if (visit === documentVisit.current && sheetBase.current === sheet) sheetBase.current = base;
        if (visit === documentVisit.current && revision === sheetRevision.current) setSheetStatus("Не сохранено");
        showToast(error?.status === 409 ? "Лист или система изменились. Скопируйте правки и обновите страницу." :
          "Не удалось сохранить лист. Проверьте соединение и повторите правку.");
      });
    };
    pendingSheet.current = { flush, timer: setTimeout(flush, 700) };
  }

  // Теги документа хранятся в fields.tags.
  function addTag() {
    const v = tagInput.trim();
    const cur = Array.isArray(fields.tags) ? (fields.tags as string[]) : [];
    setAddingTag(false);
    setTagInput("");
    if (!v || cur.includes(v)) return;
    patchDoc({ fields: { tags: [...cur, v] } });
  }
  function removeTag(t: string) {
    const cur = Array.isArray(fields.tags) ? (fields.tags as string[]) : [];
    patchDoc({ fields: { tags: cur.filter((x) => x !== t) } });
  }

  // Применяет блок ```doc``` от ассистента: контент и персистентная отметка «применено»
  // уходят одним PATCH — ключ не теряется при быстрой навигации и повторных применениях
  // (автосохранение с задержкой 700 мс для этого недостаточно надёжно).
  async function applyDocBlock(text: string) {
    if (!documentId) return;
    const started = mutationVersion();
    editorRef.current?.applyText(text);
    const prevFields = fieldsRef.current;
    const prev = (prevFields.appliedDocBlocks as string[] | undefined) ?? [];
    const key = blockKey(text);
    const nextFields = prev.includes(key) ? prevFields : { ...prevFields, appliedDocBlocks: [...prev, key] };
    fieldsRef.current = nextFields;
    setFields(nextFields);
    showToast("Текст применён");
    try {
      const updated = await saveFields(documentId, { contentJson: markdownToDoc(text), fields: { appliedDocBlocks: nextFields.appliedDocBlocks } });
      if (!applySavedDocument(updated, started)) return;
      savedRef.current = { title: updated.title, content: JSON.stringify(updated.contentJson) };
      setSaveState("saved");
      campaignCtx?.reload();
    } catch {
      showToast("Не удалось сохранить");
    }
  }

  // Создаёт новую сущность по предложению ИИ и связывает её с текущим документом.
  // При совпадении имени и типа с существующим документом спрашивает, а не плодит дубликат.
  async function createEntity(entity: NewEntity, force = false): Promise<boolean> {
    if (!doc) return false;
    const type = getDocumentType(entity.type) ? entity.type : "note";
    const existing = allDocuments.find(
      (d) => d.type === type && d.title.trim().toLowerCase() === entity.title.trim().toLowerCase(),
    );
    if (existing && !force) { setDupEntity(entity); return false; }
    try {
      const created = await api.createDocument({
        campaignId: doc.campaignId,
        type,
        title: entity.title,
        contentJson: markdownToDoc(entity.text),
      });
      await api.createLink({ campaignId: doc.campaignId, fromDocId: doc.id, toDocId: created.id, kind: "упоминает" }).catch(() => {});
      campaignCtx?.reload();
      showToast(`Создано: «${created.title}»`);
      navigate(`/campaigns/${doc.campaignId}/documents/${created.id}`);
      return true;
    } catch {
      showToast("Не удалось создать сущность");
      return false;
    }
  }

  // Применяет предложенную ИИ правку существующего документа (переименование/новый текст).
  async function editEntity(edit: EditEntity): Promise<boolean> {
    const target = allDocuments.find((d) => d.title.toLowerCase() === edit.title.toLowerCase());
    if (!target) { showToast(`Не найден документ «${edit.title}»`); return false; }
    const patch: { title?: string; contentJson?: unknown } = {};
    if (edit.rename && edit.rename !== target.title) patch.title = edit.rename;
    if (edit.text) patch.contentJson = markdownToDoc(edit.text);
    if (patch.title === undefined && patch.contentJson === undefined) { showToast("Нечего менять"); return false; }
    try {
      await api.updateDocument(target.id, patch);
      campaignCtx?.reload();
      showToast(`Обновлено: «${edit.rename ?? target.title}»`);
      return true;
    } catch {
      showToast("Не удалось обновить документ");
      return false;
    }
  }

  // «Заполнить с ИИ» один раздел: стримим содержимое и точечно заменяем раздел в редакторе.
  async function fillSection(heading: string) {
    if (!doc) return;
    const typeLabel = getDocumentType(doc.type)?.label ?? doc.type;
    const brief = campaignCtx?.campaign?.description?.trim();
    const block = sectionFieldBlock(getTemplate(doc.type) ?? "", heading);
    // Раздел-пересказ сессии заполняем из лога предыдущей сессии, а не по шаблону.
    const isRecap = doc.type === "session" && /что было в прошлый раз/i.test(heading);
    const prev = isRecap ? previousSession(doc, allDocuments) : undefined;
    if (isRecap && !prev) { showToast("Нет предыдущей сессии для пересказа"); return; }
    showToast(`ИИ заполняет раздел «${heading}»…`);
    setFillingHeading(heading);
    let out = "";
    try {
      const recap = prev ? await request<RecapLog>(`/api/documents/${encodeURIComponent(prev.id)}/live/recap-log`) : null;
      if (currentDocumentId.current !== doc.id) return;
      const prompt = prev
        ? `Ты — соавтор мастера настольных ролевых игр. Составь краткий пересказ «Что было в прошлый раз» ` +
          `для начала сессии «${title}» по логу и заметкам ПРЕДЫДУЩЕЙ сессии «${prev.title}». ` +
          `3–5 предложений: ключевые события, решения игроков, незакрытые нити и клиффхэнгер. ` +
          `Без списков и заголовков, живым языком, по-русски. Упоминай сущности их точными названиями. ` +
          `Верни ЛИШЬ текст пересказа, без строки «## ${heading}».` +
          `\n\nТекст предыдущей сессии:\n${pmText(prev.contentJson).trim() || "(пусто)"}`
        : `Ты — соавтор мастера настольных ролевых игр. Заполни ТОЛЬКО раздел «${heading}» документа ` +
          `(тип: ${typeLabel}, название: «${title}»). Верни ЛИШЬ содержимое раздела — подписи полей и вписанные значения; ` +
          `НЕ повторяй строку заголовка «## ${heading}». Пиши по-русски, кратко и по делу, в тоне кампании. ` +
          `Учитывай остальной текст документа, чтобы не противоречить ему.` +
          (brief ? `\n\nБриф кампании:\n${brief}` : "") +
          (block ? `\n\nСтруктура раздела (заполни по ней, сохраняя подписи полей):\n${block}` : "") +
          `\n\nВесь текущий текст документа:\n${pmText(contentJson).trim() || "(пусто)"}` + sheetPrompt({ type: doc.type, fields }, system);
      await streamComplete(
        {
          system: prompt,
          messages: [{ role: "user", content: (recap ? `Лог предыдущей сессии:\n${recap.log || "(пусто)"}\n\n` : "") + `Заполни раздел «${heading}».` }],
          campaignId: doc.campaignId,
        },
        (chunk) => { out += chunk; },
      );
      if (currentDocumentId.current !== doc.id) return;
      if (!out.trim()) { showToast("ИИ не вернул текст"); return; }
      const source = recap && prev ? ` «${prev.title}» · записей в запросе ${recap.count}.` +
        (recap.omittedImportant ? ` Не поместилось со звездой — ${recap.omittedImportant}.` : "") : "";
      if (editorRef.current?.applySection(heading, out.trim())) showToast(`Раздел «${heading}» заполнен.${source}`);
      else showToast(`Не удалось найти раздел «${heading}»`);
    } catch {
      showToast("Не удалось заполнить раздел");
    } finally {
      setFillingHeading(null);
    }
  }

  // Меняет тип документа (как «Change type» в Arks); статус сервер сбросит при несовместимости.
  async function changeType(type: string) {
    if (!documentId) return;
    const started = mutationVersion();
    try {
      const updated = await api.updateDocument(documentId, { type });
      if (!applySavedDocument(updated, started)) return;
      campaignCtx?.reload();
      showToast("Тип изменён");
    } catch {
      showToast("Не удалось изменить тип");
    }
  }

  // Вставляет ссылку на игровой материал в документ и связывает их.
  async function insertReference(target: Document) {
    if (!doc) return;
    editorRef.current?.insertReference(target.title);
    await api.createLink({ campaignId: doc.campaignId, fromDocId: doc.id, toDocId: target.id, kind: "связан" }).catch(() => {});
    showToast(`Вставлено: «${target.title}»`);
  }

  // Удаляет документ и возвращает на предыдущую страницу.
  async function remove() {
    if (!documentId) return;
    try {
      await api.deleteDocument(documentId);
      campaignCtx?.reload();
      showToast("Документ удалён");
      goBack();
    } catch {
      showToast("Не удалось удалить документ");
    }
  }

  if (loadError) return <div className="ui-page">
    <ErrorMessage>Не удалось загрузить карточку. Проверьте соединение и обновите страницу.</ErrorMessage>
    <Button onClick={goBack}>Назад</Button>
  </div>;
  if (!doc || doc.id !== documentId) return <div className="ui-page"><Loading>Загружаем карточку…</Loading></div>;

  const t = getDocumentType(doc.type);
  const statuses = t?.statuses ?? [];
  const disposition = typeof fields.disposition === "string" ? fields.disposition : "";
  const dispDef = getDisposition(disposition);
  const gmOnly = fields.gmOnly === true;
  const tags = Array.isArray(fields.tags) ? (fields.tags as string[]) : [];
  const typeLabel = t?.label ?? doc.type;
  const hasSheet = !!system && sheetSections(doc.type, system.definition).length > 0;
  const options = Object.fromEntries(Object.entries(panels).filter(([key]) =>
    (key !== "sheet" || hasSheet) && (key !== "assistant" || !wide)));
  const panel = selectedPanel && selectedPanel in options ? selectedPanel : hasSheet ? "sheet" : wide ? "play" : "assistant";
  const showAssistant = wide || panel === "assistant";
  const addTagButton = !addingTag && <IconButton label="Добавить тег" onClick={() => setAddingTag(true)}><Plus size={14} /></IconButton>;
  const cards = allDocuments.some((d) => d.id === doc.id) ? allDocuments : [doc, ...allDocuments];
  function showImages() {
    setPanel("images");
    panelRef.current?.scrollIntoView?.({ block: "nearest" });
    panelRef.current?.querySelector<HTMLButtonElement>('[role="tab"]:last-child')?.focus({ preventScroll: true });
  }

  return (
    <div className="ui-page doc-page" style={{ "--doc-accent": typeColor(doc.type) } as CSSProperties}>
      <div className="ui-between doc-navigation">
        <Button className="doc-back" variant="link" onClick={goBack} title="Назад">
          <ArrowLeft size={14} />{campaignCtx?.campaign?.name ?? "Назад"}
        </Button>
        <Select ariaLabel="Карточка" value={doc.id} onChange={(id) => {
          if (id === doc.id) return;
          const saved = savedRef.current;
          if (saved && (saved.title.trim() !== title.trim() || saved.content !== JSON.stringify(contentJson))) {
            showToast("Дождитесь сохранения изменений и выберите карточку ещё раз.");
            return;
          }
          navigate(`/campaigns/${doc.campaignId}/documents/${id}`);
        }} options={cards.map((d) => ({
          value: d.id, label: d.id === doc.id ? typeLabel + " · " + title : (getDocumentType(d.type)?.label ?? d.type) + " · " + d.title,
        }))} />
      </div>
      <header className="ui-stack doc-head">
        <div className="ui-line doc-head-row">
          {doc.avatar
            ? <ImagePreview key={`${doc.id}:${doc.avatar.id}`} images={[doc.avatar]} thumbnailSize={128} className="doc-avatar" label={`Открыть аватар ${title}`} />
            : <button type="button" className="doc-avatar doc-placeholder" aria-label="Добавить аватар" onClick={showImages}>
              <TypeBadge type={doc.type} size={48} />
            </button>}
          <div className="ui-col doc-heading">
            <h1 className="page-title" aria-label={title}>
              <input id="doc-title" aria-label="Заголовок" title={title} placeholder="Заголовок"
                value={title} onChange={(e) => setTitle(e.target.value)} />
            </h1>
            <div className="ui-line doc-meta">
              <span className="ui-line muted"><i className="ui-dot" aria-hidden="true" />{typeLabel}</span>
              {statuses.length > 0 && <Select ariaLabel="Статус" value={status} tag
                onChange={(v) => patchDoc({ status: v === "" ? null : v })}
                options={[{ value: "", label: "Без статуса" }, ...statuses.map((s) => ({ value: s, label: statusLabel(s) }))]} />}
              {hasDisposition(doc.type) && <>
                <Select ariaLabel="Отношение к партии" value={disposition} tag dotColor={dispDef?.color}
                  onChange={(v) => patchDoc({ fields: { disposition: v } })}
                  options={[{ value: "", label: "Отношение" }, ...DISPOSITIONS.map((d) => ({ value: d.key, label: d.label }))]} />
                <Select ariaLabel="Видимость" tag value={gmOnly ? "gm" : "all"}
                  onChange={(v) => patchDoc({ fields: { gmOnly: v === "gm" } })}
                  options={[{ value: "all", label: "Для всех" }, { value: "gm", label: "Только мастер" }]} />
              </>}
              {!tags.length && doc.type !== "session" && addTagButton}
              {marked && <BookmarkIcon size={14} aria-label="В закладках" fill="currentColor" />}
              {saveState !== "idle" && <span className={`save-status save-${saveState}`} role="status">
                {saveState === "saving" ? <><Loader size={13} className="spin" /> Сохранение…</> : <><Check size={13} /> Сохранено</>}
              </span>}
            </div>
          </div>
          <div className="ui-line doc-actions">
            <Button onClick={() => editorRef.current?.focus()}><Pencil size={16} />Изменить</Button>
            <Menu label="Действия с карточкой" items={[
              { label: marked ? "Убрать из закладок" : "В закладки", icon: <BookmarkIcon size={16} />, onClick: toggleMark },
              { label: "Добавить тег", icon: <Plus size={16} />, onClick: () => setAddingTag(true) },
              { label: doc.avatar ? "Изменить аватар" : "Добавить аватар", icon: <ImageIcon size={16} />, onClick: showImages },
              { label: "Изменить тип", icon: <Replace size={16} />, onClick: () => setChoosingType(true) },
              { label: "Печать", icon: <Printer size={16} />, onClick: () => navigate(`/campaigns/${doc.campaignId}/documents/${doc.id}/print`) },
              { label: "Удалить документ", icon: <Trash2 size={16} />, danger: true, onClick: () => setDeleting(true) },
            ]} />
          </div>
        </div>
        {(tags.length > 0 || addingTag || doc.type === "session") && <div className="ui-line doc-tags">
          {doc.type === "session" && <>
            <input type="date" value={typeof fields.sessionDate === "string" ? fields.sessionDate : ""}
              onChange={(e) => patchDoc({ fields: { sessionDate: e.target.value || null } })} aria-label="Дата сессии" title="Дата сессии" />
            <Button variant="link" onClick={() => navigate(`/campaigns/${doc.campaignId}/sessions/${doc.id}/review`)}>Разобрать запись</Button>
          </>}
          {tags.map((tag) => <Badge key={tag}>
            <span title={tag}>{tag}</span><IconButton label={`Удалить тег ${tag}`} onClick={() => removeTag(tag)}><X size={14} /></IconButton>
          </Badge>)}
          {addTagButton}
          {addingTag && <input autoFocus aria-label="Новый тег" value={tagInput} placeholder="Тег…"
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); addTag(); }
              else if (e.key === "Escape") { setAddingTag(false); setTagInput(""); }
            }}
            onBlur={addTag} />}
        </div>}
      </header>
      <div className="doc-body">
        <div className="ui-stack doc-main">
          <DocumentEditor
            ref={editorRef}
            key={documentId}
            content={contentJson}
            onChange={setContentJson}
            mentions={mentions}
            campaignId={doc.campaignId}
            onOpenMention={(title) => {
              const target = allDocuments.find(
                (d) => d.id !== doc.id && d.title.trim().toLowerCase() === title.trim().toLowerCase(),
              );
              if (target) navigate(`/campaigns/${target.campaignId}/documents/${target.id}`);
            }}
            onFillSection={fillSection}
            fillingHeading={fillingHeading}
          />
          {doc.type === "session" && <SessionSounds key={"sounds-" + doc.id} session={doc} documents={allDocuments} content={contentJson} />}
          <CardMusic card={{ ...doc, title, contentJson }} />
        </div>
        <aside className="doc-side">
          <div className="doc-tools" ref={panelRef}>
            {systemError && (doc.type === "pc" || doc.type === "npc") && <ErrorMessage>{systemError}</ErrorMessage>}
            <Tabs<string> label="Инструменты карточки" options={options} value={panel} onChange={(key) => setPanel(key as Panel)} panelId="doc-panel" />
            {tabsHint && panel !== "sheet" && (
              <div className="ui-line doc-hint">
                <span>
                  {panel === "assistant" ? "Помощник дописывает текст, предлагает правки и создаёт карточки."
                    : panel === "play" ? "Вставьте в текст сцену, столкновение, секрет или предмет."
                    : panel === "images" ? "Прикрепите референсы или создайте иллюстрацию."
                    : "Здесь собраны упоминания карточки в других документах."}
                </span>
                <IconButton label="Скрыть подсказку" onClick={() => { setTabsHint(false); try { localStorage.setItem("master-ai:doc-tabs-hint-seen", "1"); } catch { /* приватный режим */ } }}><X size={14} /></IconButton>
              </div>
            )}
            <div className="doc-tab-panel" hidden={panel === "assistant"} id={panel === "assistant" ? undefined : "doc-panel"} role="tabpanel" aria-label={panels[panel]}>
              {/* При смене вкладки сохраняем состояние полей и не обрываем генерацию помощника. */}
              {hasSheet && <div className="doc-sheet" hidden={panel !== "sheet"}>
                <CharacterSheet key={doc.id + system.id + doc.type} doc={{ type: doc.type, fields }}
                  system={system} onChange={changeSheet} status={sheetStatus} />
              </div>}
              {panel === "images" && <DocumentImages docId={doc.id} campaignId={doc.campaignId} title={title} typeLabel={t?.label ?? doc.type} description={pmText(contentJson).trim()} avatar={doc.avatar} selectedAvatarId={typeof fields.avatarImageId === "string" ? fields.avatarImageId : null} refreshKey={imagesRevision} onDocumentChange={applyImageDocument} onImagesChange={() => { void refreshImageDocument(); }} />}
              {panel === "play" && <PlayPanel documents={allDocuments} currentId={doc.id} onInsert={insertReference} />}
              {panel === "mentions" && <MentionedInPanel campaignId={doc.campaignId} documentId={doc.id} title={title} documents={allDocuments} />}
            </div>
          </div>
          <div className="doc-assistant-panel" hidden={!showAssistant} id={panel === "assistant" ? "doc-panel" : undefined}
            role={wide ? "region" : "tabpanel"} aria-label="Помощник">
            {wide && <h2>Помощник</h2>}
            <div className="doc-tab-panel">
              <div className="panel-keepalive">
                <DocumentAssistant
                  active={showAssistant}
                  docId={doc.id}
                  campaignId={doc.campaignId}
                  title={title}
                  typeLabel={t?.label ?? doc.type}
                  template={getTemplate(doc.type)}
                  documents={allDocuments.map((d) => ({ title: d.title, type: d.type }))}
                  campaignBrief={campaignCtx?.campaign?.description ?? undefined}
                  getText={() => pmText(contentJson).trim()}
                  sheetContext={sheetPrompt({ type: doc.type, fields }, system)}
                  appliedBlocks={(fields.appliedDocBlocks as string[] | undefined) ?? []}
                  docUpdatedAt={(fields.contentUpdatedAt as string | undefined) ?? doc.updatedAt}
                  onApply={applyDocBlock}
                  onCreateEntity={createEntity}
                  onEditEntity={editEntity}
                  onImagesChange={() => { void refreshImageDocument(true); }}
                  // У сессий беседа общая с режимом игры, в мета-полях — лог событий: предупреждаем.
                  clearConfirmText={doc.type === "session" ? "Удалится и игровой чат с логом событий — точно?" : undefined}
                />
              </div>
            </div>
          </div>
        </aside>
      </div>

      {choosingType && <Modal title="Изменить тип" onClose={() => setChoosingType(false)}>
        <div className="ui-panel">
          {DOCUMENT_TYPES.map((type) => <button key={type.key} type="button" className="ui-row"
            disabled={type.key === doc.type} onClick={() => { setChoosingType(false); void changeType(type.key); }}>
            <span className="ui-line"><i className="ui-dot" style={{ color: typeColor(type.key) }} />{type.label}</span>
            {type.key === doc.type && <Check size={16} />}
          </button>)}
        </div>
      </Modal>}

      {dupEntity && (
        <Modal title="Такая сущность уже есть" onClose={() => setDupEntity(null)}>
          <p className="muted">
            В кампании уже есть «{dupEntity.title}» ({getDocumentType(dupEntity.type)?.label ?? dupEntity.type}).
            Открыть её или всё-таки создать дубликат?
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                const target = allDocuments.find(
                  (d) => d.title.trim().toLowerCase() === dupEntity.title.trim().toLowerCase(),
                );
                setDupEntity(null);
                if (target) navigate(`/campaigns/${target.campaignId}/documents/${target.id}`);
              }}
            >
              Открыть существующую
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => { const e = dupEntity; setDupEntity(null); void createEntity(e, true); }}
            >
              Всё равно создать
            </button>
          </div>
        </Modal>
      )}

      {deleting && (
        <Modal title="Удалить документ" onClose={() => setDeleting(false)}>
          <p className="muted">
            Документ «{title || doc.title}» ({t?.label ?? doc.type}) и его связи будут удалены безвозвратно.
          </p>
          <div className="modal-actions">
            <button type="button" className="btn-danger" onClick={remove}>Удалить навсегда</button>
            <button type="button" className="btn-ghost" onClick={() => setDeleting(false)}>Отмена</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
