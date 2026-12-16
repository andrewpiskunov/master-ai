import { useEffect, useRef, useState } from "react";
import { entityBlocksPrompt, stripLogFence, type MessageMeta } from "@master-ai/shared";
import { ImageAttachments } from "../images/ImageAttachments.js";
import { AssistantMessageMedia } from "./AssistantMessageMedia.js";
import { useImageDraft, imageError } from "../images/useImageDraft.js";
import { ArrowUp, Sparkles, Square, Trash2 } from "lucide-react";
import { api } from "../../api/client.js";
import { Button } from "../../ui/Controls.js";
import { Markdown } from "../../ui/Markdown.js";
import { MentionTextarea } from "../../ui/MentionTextarea.js";
import { useToast } from "../../ui/toast.js";
import { parseAssistant, type EditEntity, type NewEntity } from "./assistant-blocks.js";
import { AssistantAnswer } from "./AssistantAnswer.js";
import "./DocumentAssistant.css";

interface Msg { role: "user" | "assistant"; content: string; createdAt?: string; meta?: MessageMeta }

export function DocumentAssistant({
  active = true,
  docId,
  campaignId,
  title,
  typeLabel,
  template,
  documents,
  campaignBrief,
  getText,
  sheetContext = "",
  appliedBlocks,
  docUpdatedAt,
  onApply,
  onCreateEntity,
  onEditEntity,
  onMessage,
  onProposeDoc,
  clearConfirmText,
  onImagesChange,
}: {
  active?: boolean;
  docId: string;
  campaignId?: string;
  title: string;
  typeLabel: string;
  template?: string;
  documents: { title: string; type: string }[];
  campaignBrief?: string;
  getText: () => string;
  sheetContext?: string;
  // Ключи блоков ```doc```, уже применённых к документу (из fields) — переживают перезаход.
  appliedBlocks?: string[];
  // Время последнего изменения КОНТЕНТА документа (fields.contentUpdatedAt, для легаси —
  // updatedAt): блоки из сообщений старше него без персистентного ключа помечаются устаревшими.
  docUpdatedAt?: string;
  onApply: (text: string) => void;
  onCreateEntity: (entity: NewEntity) => boolean | Promise<boolean>;
  onEditEntity: (edit: EditEntity) => boolean | Promise<boolean>;
  // Вызывается с текстом каждой завершённой реплики (вопрос и ответ) —
  // режим игры использует это, чтобы открывать обсуждаемые документы в просмотрщике.
  onMessage?: (content: string) => void;
  // Вызывается, когда ассистент предлагает создать новую сущность — режим игры
  // показывает её превью в просмотрщике (документа ещё нет в базе).
  onProposeDoc?: (entity: NewEntity) => void;
  // Текст второго шага подтверждения очистки беседы. У документов типа «session»
  // передаётся особый текст: беседа общая с режимом игры, в мета-полях — лог событий.
  clearConfirmText?: string;
  onImagesChange?: () => void;
}) {
  const { showToast } = useToast();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const images = useImageDraft(docId);
  const sendingRef = useRef(false);
  const sendTokenRef = useRef(0);
  const docScopeRef = useRef({ id: docId, alive: true });
  if (docScopeRef.current.id !== docId) {
    docScopeRef.current.alive = false;
    docScopeRef.current = { id: docId, alive: true };
    sendingRef.current = false;
  }
  const scope = docScopeRef.current;
  useEffect(() => { scope.alive = true; return () => { scope.alive = false; }; }, [scope]);
  const [busy, setBusy] = useState(false);
  // Двухшаговая очистка беседы: первый клик — подтверждение, второй — удаление.
  const [confirmClear, setConfirmClear] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Токен активного опроса серверной генерации: смена документа или новый запуск
  // делает предыдущий цикл опроса «чужим», и он молча завершается.
  const pollTokenRef = useRef(0);

  // Опрашивает серверную задачу генерации: дорисовывает partial в последнее
  // сообщение, по завершении подменяет историю авторитетной серверной версией.
  async function pollJob(notify: boolean): Promise<void> {
    const token = ++pollTokenRef.current;
    for (;;) {
      let st: { running: boolean; partial: string; error: string | null };
      try {
        st = await api.assistantStatus(docId);
      } catch {
        st = { running: false, partial: "", error: "нет связи с сервером" };
      }
      if (token !== pollTokenRef.current) return;
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role !== "assistant") return prev;
        return [...prev.slice(0, -1), { ...last, content: st.partial }];
      });
      if (!st.running) {
        if (st.error) showToast(st.error);
        const msgs = await api.getDocumentConversation(docId).catch(() => null);
        if (token !== pollTokenRef.current) return;
        if (msgs) {
          setMessages(msgs.map((m) => ({ role: m.role, content: m.content, createdAt: m.createdAt, meta: m.meta })));
          const last = msgs[msgs.length - 1];
          if (notify && last?.role === "assistant") {
            if (last.meta?.imageAttachments?.some((result) => result.image)) onImagesChange?.();
            onMessage?.(last.content);
            if (onProposeDoc) parseAssistant(last.content).newDocs.forEach((nd) => onProposeDoc(nd));
          }
        }
        setBusy(false);
        return;
      }
      await new Promise((r) => setTimeout(r, 1200));
      if (token !== pollTokenRef.current) return;
    }
  }

  // История беседы по документу хранится на сервере — загружаем её при открытии.
  // Если по документу прямо сейчас идёт серверная генерация — подхватываем её.
  useEffect(() => {
    let cancelled = false;
    setMessages([]); setInput(""); setBusy(false); setConfirmClear(false);
    api.getDocumentConversation(docId)
      .then(async (msgs) => {
        if (cancelled) return;
        setMessages(msgs.map((m) => ({ role: m.role, content: m.content, createdAt: m.createdAt, meta: m.meta })));
        const st = await api.assistantStatus(docId).catch(() => null);
        if (cancelled || !st?.running) return;
        setMessages((prev) => [...prev, { role: "assistant", content: st.partial }]);
        setBusy(true);
        void pollJob(true);
      })
      .catch(() => {});
    return () => { cancelled = true; pollTokenRef.current++; };
  // pollJob намеренно вне зависимостей: пересоздаётся каждый рендер, а цикл держится за токен
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  function autoGrow() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }
  useEffect(() => { if (active) autoGrow(); }, [input, active]);

  // У скрытой вкладки нет высоты. Дожидаемся открытия, не сбрасывая прокрутку прочитанной беседы.
  const shownMessages = useRef<Msg[]>();
  useEffect(() => {
    const el = chatRef.current;
    if (active && el && shownMessages.current !== messages) {
      el.scrollTop = el.scrollHeight;
      shownMessages.current = messages;
    }
  }, [messages, active]);

  async function send(e: { preventDefault: () => void }, override?: string) {
    e.preventDefault();
    const text = (override ?? input).trim();
    const withImages = override === undefined && images.items.length > 0;
    if ((!text && !withImages) || busy || sendingRef.current || (withImages && images.reading)) return;
    sendingRef.current = true;
    const sendToken = ++sendTokenRef.current;
    setBusy(true);
    let optimistic = false;
    // Генерация выполняется на сервере фоновой задачей (переживает навигацию);
    // вопрос сохраняет сервер, клиент только опрашивает статус.
    try {
      const attached = withImages ? await images.upload(campaignId ?? (await api.getDocument(docId)).campaignId) : [];
      if (!scope.alive || docScopeRef.current !== scope || sendTokenRef.current !== sendToken) return;
      setMessages((prev) => [...prev, { role: "user", content: text, ...(attached.length ? { meta: { images: attached } } : {}) }, { role: "assistant", content: "" }]);
      optimistic = true;
      await api.startAssistant(
        docId,
        text,
        (
          `Ты — соавтор мастера настольных ролевых игр. Помогаешь дорабатывать документ кампании ` +
            `(тип: ${typeLabel}, название: «${title}»). ` +
            (campaignBrief?.trim() ? `Бриф кампании (учитывай тон, жанр, мир, правила):\n${campaignBrief.trim()}\n\n` : "") +
            `Текущий текст документа:\n${getText() || "(пусто)"}${sheetContext}\n\n` +
            (template
              ? `Структура (шаблон) документов этого типа — заполняй и дорабатывай по ней, ` +
                `сохраняя заголовки и подписи разделов:\n${template}\n\n`
              : "") +
            `Когда пользователь просит изменить, переписать или дополнить ЭТОТ документ — верни ПОЛНУЮ новую версию ` +
            `текста документа внутри блока \`\`\`doc и \`\`\` (обычный текст; при необходимости «## Заголовок», списки «- »). ` +
            `Вне блока коротко, по-русски, поясни, что изменил.\n\n` +
            entityBlocksPrompt(documents)
        ),
        ...(attached.length ? [{ images: attached }] : []),
      );
      if (!scope.alive || docScopeRef.current !== scope || sendTokenRef.current !== sendToken) return;
      if (override === undefined) { setInput(""); images.clear(); }
      onMessage?.(text);
      await pollJob(true);
    } catch (error) {
      if (!scope.alive || docScopeRef.current !== scope || sendTokenRef.current !== sendToken) return;
      showToast(imageError(error));
      if (optimistic) setMessages((prev) => prev.slice(0, -2));
      setBusy(false);
    } finally {
      if (docScopeRef.current === scope && sendTokenRef.current === sendToken) sendingRef.current = false;
    }
  }

  async function stop() {
    const token = ++sendTokenRef.current;
    try { await api.stopAssistant(docId); }
    catch (error) { if (scope.alive) showToast(imageError(error)); }
    finally {
      if (scope.alive && docScopeRef.current === scope && sendTokenRef.current === token) {
        sendingRef.current = false; setBusy(false);
      }
    }
  }

  // Сообщение «устарело», если документ сохранялся после него: применять такой блок
  // рискованно (перезапишет более свежие правки), а «оживать» после перезахода он не должен.
  const isStale = (m: Msg): boolean => {
    if (!docUpdatedAt || !m.createdAt) return false;
    const mt = Date.parse(m.createdAt);
    const dt = Date.parse(docUpdatedAt);
    return Number.isFinite(mt) && Number.isFinite(dt) && mt < dt;
  };

  const currentText = getText().trim();

  return (
    <div className="doc-assistant">
      <div className="chat doc-chat" ref={chatRef}>
        {messages.length === 0 && !busy && (
          <p className="chat-empty">Спросите ИИ, как улучшить или дополнить этот документ — и применяйте правки одной кнопкой.</p>
        )}
        {messages.map((m, i) => {
          if (m.role === "user") {
            return (
              <div key={i} className="msg msg-user">
                <div className="msg-role">Вы</div>
                <Markdown>{m.content}</Markdown>
                <AssistantMessageMedia campaignId={campaignId} documentId={docId} meta={m.meta} onImagesChange={onImagesChange} />
              </div>
            );
          }
          const content = stripLogFence(m.content);
          const typing = busy && i === messages.length - 1;
          if (!content && !typing && !m.meta?.images?.length && !m.meta?.imageAttachments?.length) return null;
          return (
            <div key={i} className="msg msg-assistant">
              <div className="msg-role">ИИ</div>
              <AssistantMessageMedia campaignId={campaignId} documentId={docId} meta={m.meta} onImagesChange={onImagesChange} />
              {content ? (
                <AssistantAnswer
                  content={content}
                  stale={isStale(m)}
                  currentText={currentText}
                  appliedBlocks={appliedBlocks ?? []}
                  documents={documents}
                  onApply={onApply}
                  onCreateEntity={onCreateEntity}
                  onEditEntity={onEditEntity}
                />
              ) : typing ? (
                <div className="typing" aria-label="ИИ печатает"><span></span><span></span><span></span></div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="chat-quick">
        <button
          type="button"
          className="chat-quick-chip"
          disabled={busy}
          onClick={() => send({ preventDefault() {} }, "На основе этого документа предложи связанные сущности, которые стоит завести — например его фракцию, ключевую локацию или связанных персонажей, явно или неявно упомянутых в тексте. Для каждой верни отдельный блок new-doc. Не дублируй уже существующие документы кампании.")}
        >
          <Sparkles size={13} /> Предложить связанные
        </button>
        {messages.length > 0 && (
          <button
            type="button"
            className={`chat-quick-chip chat-clear${confirmClear ? " confirm" : ""}`}
            disabled={busy}
            onBlur={() => setConfirmClear(false)}
            onClick={() => {
              if (!confirmClear) { setConfirmClear(true); return; }
              setConfirmClear(false);
              api.clearDocumentConversation(docId)
                .then(() => { setMessages([]); })
                .catch(() => showToast("Не удалось очистить беседу"));
            }}
            title="Удалить историю беседы с ассистентом по этому документу"
          >
            <Trash2 size={13} /> {confirmClear ? (clearConfirmText ?? "Точно очистить?") : "Очистить беседу"}
          </button>
        )}
      </div>
      <form className="assistant-compose ui-panel" onSubmit={send}>
        <label htmlFor="doc-assistant-input" className="sr-only">Сообщение помощнику</label>
        <MentionTextarea
          id="doc-assistant-input"
          ref={textareaRef}
          rows={2}
          placeholder="Спросите про документ… (@ — карточка)"
          value={input}
          onChange={setInput}
          onEnter={() => send({ preventDefault() {} })}
          mentions={documents}
          disabled={busy}
          onPaste={images.onPaste}
        />
        <div className="ui-between">
          <ImageAttachments draft={images} disabled={busy} compact />
          {busy ? (
            <Button className="assistant-submit" onClick={() => void stop()} aria-label="Стоп" title="Остановить генерацию">
              <Square size={16} />
            </Button>
          ) : (
            <Button className="assistant-submit" type="submit" variant="primary" aria-label="Отправить" title="Отправить" disabled={images.reading}>
              <ArrowUp size={18} />
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
