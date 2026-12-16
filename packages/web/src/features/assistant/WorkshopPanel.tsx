import { useEffect, useRef, useState } from "react";
import { activeWorkshopHistory, type Proposal } from "@master-ai/shared";
import { Globe, RefreshCw, MessageCircle, Check, X, Plus, FileUp, Square } from "lucide-react";
import { ImageAttachments } from "../images/ImageAttachments.js";
import { Markdown } from "../../ui/Markdown.js";
import { Modal } from "../../ui/Modal.js";
import { MentionTextarea } from "../../ui/MentionTextarea.js";
import type { MentionItem } from "../../lib/mentions.js";
import { useWorkshopChat } from "./WorkshopChatContext.js";
import { TypeTag, TypeBadge } from "../campaigns/shared.js";
import { WorkshopImageResults, WorkshopMessageImages } from "./WorkshopImages.js";
import { DiffPreview } from "./AssistantAnswer.js";
import "./ReviewProposal.css";

// Короткое описание предложения для карточки: берём первое значимое значение поля
// или первый абзац, без markdown-разметки.
function snippet(md: string): string {
  const strip = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\*(.+?)\*/g, "$1").replace(/\s+/g, " ").trim();
  for (const raw of md.split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    const field = /^[-*]\s*\*\*[^*]+\*\*\s*:?\s*(.+)$/.exec(l);
    if (field?.[1]) return clip(strip(field[1]));
    const item = /^[-*]\s+(.+)$/.exec(l);
    if (item?.[1] && !/\*\*[^*]+\*\*\s*:?\s*$/.test(l)) return clip(strip(item[1]));
    if (!l.startsWith("-") && !/^\d+\./.test(l)) return clip(strip(l));
  }
  return clip(strip(md));
}
function clip(s: string): string {
  return s.length > 150 ? `${s.slice(0, 150).trimEnd()}…` : s;
}

export function WorkshopPanel({ mentions }: { mentions?: MentionItem[] }) {
  const { campaignId, messages, busy, topicBusy, startTopic, awaitingWelcome, send, stop, draft, setDraft, images } = useWorkshopChat();
  const activeMessages = activeWorkshopHistory(messages);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const [importing, setImporting] = useState(false);
  const [source, setSource] = useState("");

  function submitImport() {
    const text = source.trim();
    if (!text || busy || topicBusy) return;
    send(`Вот исходный материал кампании (модуль, заметки, выдержки). Извлеки из него ключевые сущности — NPC, локации, фракции, секреты, сцены, арки — и оформи их документами. Сохраняй имена и факты из текста.\n\n---\n${text}`, false);
    setSource("");
    setImporting(false);
  }

  // Подгоняем высоту поля под содержимое; скролл показываем только при достижении max-height.
  function autoGrow() {
    const el = textareaRef.current;
    if (!el) return;
    const max = 200;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    syncDraftOverflow();
  }
  function syncDraftOverflow() {
    const el = textareaRef.current;
    if (el) el.style.overflowY = el.scrollHeight > el.clientHeight + 1 ? "auto" : "hidden";
  }
  useEffect(autoGrow, [draft]);
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncDraftOverflow);
    observer?.observe(el);
    let timer: ReturnType<typeof setTimeout>;
    const onResize = () => { clearTimeout(timer); timer = setTimeout(autoGrow, 0); };
    window.addEventListener("resize", onResize);
    return () => { observer?.disconnect(); clearTimeout(timer); window.removeEventListener("resize", onResize); };
  }, []);

  // Держим чат прокрученным вниз — в т.ч. при возврате в раздел и при ответе ИИ.
  useEffect(() => {
    const el = chatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  function submit(e: { preventDefault: () => void }) {
    e.preventDefault();
    const text = draft.trim();
    if ((!text && !images.items.length) || busy || topicBusy || images.reading) return;
    send(text);
  }

  return (
    <section className="workshop">
      <div className="workshop-bar">
        <button type="button" className="import-btn" onClick={() => setImporting(true)} disabled={topicBusy}>
          <FileUp size={14} strokeWidth={1.9} /> Импорт материала
        </button>
        <button type="button" className="new-topic-btn btn-ghost" onClick={startTopic} disabled={busy || topicBusy || awaitingWelcome}
          title="Начать новую тему: история сохранится, ИИ будет учитывать бриф, документы и предложения без прежней переписки">
          <Plus size={14} strokeWidth={1.9} /> Новая тема
        </button>
      </div>
      <div className="chat" ref={chatRef}>
        {messages.length === 0 && !busy && !awaitingWelcome && (
          <p className="chat-empty">Опишите идею кампании — ИИ ответит и предложит документы.</p>
        )}
        {messages.map((m) => m.meta?.workshopTopicStart ? (
          <div key={m.id} className="workshop-topic-divider" role="separator" aria-label="Новая тема">
            <span>Новая тема</span>
          </div>
        ) : (
          <div key={m.id} className={`msg msg-${m.role}`}>
            <div className="msg-role">{m.role === "user" ? "Вы" : "ИИ"}</div>
            <Markdown mentions={mentions}>{m.content}</Markdown>
            <WorkshopMessageImages campaignId={campaignId} images={m.meta?.images} />
            <WorkshopImageResults campaignId={campaignId} results={m.meta?.imageAttachments} />
          </div>
        ))}
        {messages.length > 0 && activeMessages.length === 0 && !busy && (
          <p className="chat-empty workshop-topic-empty">Напишите первый вопрос новой темы. Бриф, документы и предложения доступны ИИ; прежняя переписка сохранена выше.</p>
        )}
        {(busy || awaitingWelcome) && (
          <div className="msg msg-assistant">
            <div className="msg-role">ИИ</div>
            <div className="typing" aria-label="ИИ печатает">
              <span></span><span></span><span></span>
            </div>
          </div>
        )}
      </div>

      <ImageAttachments draft={images} disabled={busy || topicBusy} />
      <form className="chat-form" onSubmit={submit}>
        <label htmlFor="brainstorm-input" className="sr-only">Сообщение</label>
        <MentionTextarea
          id="brainstorm-input"
          ref={textareaRef}
          rows={1}
          placeholder="Напишите сообщение… (@ — вставить сущность)"
          value={draft}
          onChange={setDraft}
          onEnter={() => submit({ preventDefault() {} })}
          mentions={(mentions ?? []).map((m) => ({ title: m.title, type: m.type }))}
          disabled={busy || topicBusy}
          onPaste={images.onPaste}
        />
        {busy ? (
          <button type="button" className="chat-send chat-stop" onClick={stop} title="Остановить генерацию — набранный текст останется">
            <Square size={13} strokeWidth={2.2} /> Стоп
          </button>
        ) : (
          <button type="submit" disabled={images.reading || topicBusy}>Отправить</button>
        )}
      </form>

      {importing && (
        <Modal title="Импорт материала" onClose={() => setImporting(false)}>
          <p className="muted import-hint">
            Вставьте исходник — модуль, свои заметки или выдержки с другого сайта. ИИ разберёт текст
            и предложит документы (NPC, локации, фракции, секреты, сцены, арки), сохраняя имена и факты.
          </p>
          <label htmlFor="import-src" className="sr-only">Исходный материал</label>
          <textarea
            id="import-src"
            className="import-textarea"
            rows={10}
            autoFocus
            placeholder="Вставьте сюда текст модуля или заметок…"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
          <div className="modal-actions">
            <button type="button" onClick={submitImport} disabled={!source.trim() || busy || topicBusy}>Разобрать материал</button>
            <button type="button" className="btn-ghost" onClick={() => setImporting(false)}>Отмена</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

// «Мир пока что» — живая сводка кампании по беседе + текущий ключевой вопрос.
export function WorldSummary() {
  const { world, worldBusy, refreshWorld, messages } = useWorkshopChat();
  if (activeWorkshopHistory(messages).length < 2 && !world) return null;
  return (
    <section className="panel world-panel">
      <div className="world-head">
        <h3><Globe size={16} strokeWidth={1.9} /> Мир кампании</h3>
        <button type="button" className="world-refresh" onClick={refreshWorld} disabled={worldBusy} title="Обновить сводку">
          <RefreshCw size={14} className={worldBusy ? "spin" : ""} />
        </button>
      </div>
      {worldBusy && !world ? (
        <p className="muted">Собираю сводку мира…</p>
      ) : world?.summary ? (
        <>
          <p className="world-summary">{world.summary}</p>
          {world.question && <div className="world-question"><MessageCircle size={14} /> <span>{world.question}</span></div>}
        </>
      ) : (
        <p className="muted">Сводка появится по мере беседы — нажмите «обновить».</p>
      )}
    </section>
  );
}

function ReviewProposal({ proposal }: { proposal: Proposal }) {
  const { approve, reject } = useWorkshopChat();
  const { target, title, id, type, campaignId } = proposal;
  if (!target?.review) return null;
  return (
    <article className="proposal review-proposal">
      <div className="proposal-meta">
        <TypeTag type={type} />
        <a href={`/campaigns/${campaignId}/documents/${target.documentId}`} target="_blank" rel="noreferrer">
          {title}
        </a>
      </div>
      {target.review.changes.map(({ events, before, after }, i) => (
        <div key={i}>
          {events.map((event) => <div key={event.id}><span className="muted">Событие · </span>{event.title}</div>)}
          <DiffPreview current={before} proposed={after} />
        </div>
      ))}
      <div className="proposal-meta">
        <button type="button" onClick={() => approve(id)}>Принять</button>
        <button type="button" className="btn-ghost" onClick={() => reject(id)}>Отклонить</button>
      </div>
    </article>
  );
}

export function WorkshopProposals({ sessionId }: { sessionId?: string }) {
  const { proposals: all, approve, reject } = useWorkshopChat();
  const proposals = sessionId ? all.filter((p) => p.target?.review?.sessionId === sessionId) : all;
  const [preview, setPreview] = useState<Proposal | null>(null);
  if (proposals.length === 0) return null;
  return (
    <aside className="panel">
      <div className="proposals-head">
        <h3>Предложения</h3>
        {proposals.length > 1 && proposals.every((p) => p.action === "create" || (p.target && !p.target.review)) && (
          <div className="proposals-bulk">
            <button type="button" className="bulk-accept" onClick={() => proposals.forEach((p) => approve(p.id))}><Plus size={14} strokeWidth={2.4} /> Принять все</button>
            <button type="button" className="bulk-reject" onClick={() => proposals.forEach((p) => reject(p.id))}>Отклонить все</button>
          </div>
        )}
      </div>
      <div className="proposals">
        {proposals.map((p) => p.target?.review ? <ReviewProposal key={p.id} proposal={p} /> : (
          <div key={p.id} className="proposal">
            <span className="proposal-icon"><TypeBadge type={p.type} size={26} /></span>
            <div
              className="proposal-main"
              role="button"
              tabIndex={0}
              title="Посмотреть полностью"
              onClick={() => setPreview(p)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setPreview(p); } }}
            >
              <span className="proposal-title">{p.title}</span>
              <div className="proposal-meta">
                <TypeTag type={p.type} />
                {p.action === "update" && <span className="proposal-tag-update">Изменить</span>}
              </div>
              <p className="proposal-snippet">{snippet(p.content)}</p>
            </div>
            <div className="proposal-actions">
              <button type="button" disabled={p.action === "update" && !p.target} className="prop-accept" title={p.action === "update" ? `Обновить «${p.title}»` : `Принять «${p.title}»`} onClick={() => approve(p.id)}>
                <Check size={16} strokeWidth={2.2} />
              </button>
              <button type="button" className="prop-reject" title="Отклонить" onClick={() => reject(p.id)}>
                <X size={16} strokeWidth={2.2} />
              </button>
            </div>
          </div>
        ))}
      </div>
      {preview && (
        <Modal title={preview.title} className="modal-proposal" onClose={() => setPreview(null)}>
          <div className="proposal-preview-meta">
            <TypeTag type={preview.type} />
            {preview.action === "update" && <span className="proposal-tag-update">Изменить существующий документ</span>}
          </div>
          <div className="proposal-preview-body">
            {preview.action === "update" && !preview.target && <p>У старого предложения нет версии карточки. Скопируйте нужное или запросите правку заново.</p>}
            {preview.target && <a href={`/campaigns/${preview.campaignId}/documents/${preview.target.documentId}`} target="_blank" rel="noreferrer">
              Открыть карточку
            </a>}
            <Markdown>{preview.content}</Markdown>
          </div>
          <div className="modal-actions">
            <button type="button" disabled={preview.action === "update" && !preview.target} onClick={() => { approve(preview.id); setPreview(null); }}>
              {preview.action === "update" ? "Обновить документ" : "Принять"}
            </button>
            <button type="button" className="btn-ghost" onClick={() => { reject(preview.id); setPreview(null); }}>Отклонить</button>
            <button type="button" className="btn-ghost" onClick={() => setPreview(null)}>Закрыть</button>
          </div>
        </Modal>
      )}
    </aside>
  );
}
