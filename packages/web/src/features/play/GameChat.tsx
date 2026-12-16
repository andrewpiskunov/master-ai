import { useEffect, useRef, useState } from "react";
import { BookOpen, Crown, Lock, Plus, Send, Shield, Square, Star, Trash2, User } from "lucide-react";
import { dedupeGameTail, extractLogBlock, mergeGameLog, parseGameSections, stripChoicePrompts, type LiveEvent, type MessageMeta, type ImageAttachment } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";
import type { UpdateEvents } from "../live/useVoice.js";
import { ImageAttachments } from "../images/ImageAttachments.js";
import { AssistantMessageMedia } from "../assistant/AssistantMessageMedia.js";
import { useImageDraft, imageError } from "../images/useImageDraft.js";
import { api } from "../../api/client.js";
import { waitForFields } from "../documents/field-saves.js";
import { Markdown } from "../../ui/Markdown.js";
import { MentionTextarea } from "../../ui/MentionTextarea.js";
import { useToast } from "../../ui/toast.js";
import { AssistantAnswer } from "../assistant/AssistantAnswer.js";
import { stripAssistantImageActions, type EditEntity, type NewEntity } from "../assistant/assistant-blocks.js";
import type { MentionItem } from "../../lib/mentions.js";
import { documentIdFromHref, isPlainLinkClick } from "../../lib/document-links.js";

export interface Actor { kind: "pc" | "npc" | "master"; id: string | null; name: string }
export interface GameMsg { id?: string; role: "user" | "assistant"; content: string; createdAt?: string; meta?: MessageMeta }

const MASTER: Actor = { kind: "master", id: null, name: "Мастер" };
// У маршрута добавления сообщения нет метаданных. Метка остаётся после перезагрузки.
const voiceNote = "Подсказка мастеру · голос\n\n";
const voiceLog = "Запись журнала · голос\n\n";

// Состояние игрового чата: живёт в PlaySession, чтобы лог-панель в правой
// колонке строилась из тех же сообщений (один источник правды).
export function useGameChat(docId: string, onAssistantMessage?: (content: string) => void, onImagesChange?: () => void) {
  const { showToast } = useToast();
  const [messages, setMessages] = useState<GameMsg[]>([]);
  const [busy, setBusy] = useState(false);
  // Токен активного опроса: новый запуск или смена документа гасят старый цикл.
  const pollTokenRef = useRef(0);
  const sendingRef = useRef(false);
  const scopeRef = useRef({ id: docId, alive: true });
  if (scopeRef.current.id !== docId) {
    scopeRef.current.alive = false;
    scopeRef.current = { id: docId, alive: true };
    sendingRef.current = false;
  }
  const scope = scopeRef.current;
  useEffect(() => { scope.alive = true; return () => { scope.alive = false; }; }, [scope]);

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
          setMessages(msgs.map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt, meta: m.meta })));
          const last = msgs[msgs.length - 1];
          if (notify && last?.role === "assistant") {
            if (last.meta?.imageAttachments?.some((result) => result.image)) onImagesChange?.();
            onAssistantMessage?.(last.content);
          }
        } else {
          // Сервер недоступен: убираем пустую заглушку ответа, чтобы не висел вечный «печатает».
          setMessages((prev) => (prev[prev.length - 1]?.role === "assistant" && !prev[prev.length - 1].content ? prev.slice(0, -1) : prev));
        }
        setBusy(false);
        return;
      }
      await new Promise((r) => setTimeout(r, 1200));
      if (token !== pollTokenRef.current) return;
    }
  }

  // История беседы сессии хранится на сервере; идущую генерацию подхватываем.
  useEffect(() => {
    let cancelled = false;
    setMessages([]); setBusy(false);
    api.getDocumentConversation(docId)
      .then(async (msgs) => {
        if (cancelled) return;
        setMessages(msgs.map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt, meta: m.meta })));
        const st = await api.assistantStatus(docId).catch(() => null);
        if (cancelled || !st?.running) return;
        setMessages((prev) => [...prev, { role: "assistant", content: st.partial }]);
        setBusy(true);
        void pollJob(true);
      })
      .catch(() => {});
    return () => { cancelled = true; pollTokenRef.current++; };
  // pollJob намеренно вне зависимостей: пересоздаётся каждый рендер, цикл держится за токен
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  async function send(text: string, actor: Actor, images?: ImageAttachment[]) {
    const t = text.trim();
    if ((!t && !images?.length) || busy || sendingRef.current) return false;
    sendingRef.current = true;
    const meta: MessageMeta = actor.kind === "master"
      ? { actorKind: "master", actorName: "Мастер" }
      : { actorKind: actor.kind, actorName: actor.name, actorId: actor.id ?? undefined };
    if (images?.length) meta.images = images;
    setMessages((prev) => [...prev, { role: "user", content: t, meta }, { role: "assistant", content: "" }]);
    setBusy(true);
    try {
      await waitForFields(docId);
      if (!scope.alive || scopeRef.current !== scope) return false;
      await api.startAssistant(docId, t, undefined, { mode: "game", meta, ...(images?.length ? { images } : {}) });
      if (!scope.alive || scopeRef.current !== scope) return false;
      void pollJob(true);
      return true;
    } catch (error) {
      if (!scope.alive || scopeRef.current !== scope) return false;
      showToast(imageError(error));
      setMessages((prev) => prev.slice(0, -2));
      setBusy(false);
      return false;
    } finally {
      if (scopeRef.current === scope) sendingRef.current = false;
    }
  }

  function stop() { void api.stopAssistant(docId); }

  async function addNote(text: string, logTitle?: string) {
    if (busy || sendingRef.current) return false;
    sendingRef.current = true;
    try {
      const note = await api.addDocumentMessage(docId, "user", (logTitle ? voiceLog : voiceNote) + text);
      const saved = logTitle
        ? await api.updateMessageMeta(note.id, { log: { title: logTitle, important: false } })
        : note;
      if (!scope.alive) return false;
      setMessages((prev) => [...prev, saved]);
      return true;
    } catch {
      return false;
    } finally {
      if (scopeRef.current === scope) sendingRef.current = false;
    }
  }

  // Переключить важность записи лога (звезда в лог-панели).
  async function toggleImportant(messageId: string) {
    const m = messages.find((x) => x.id === messageId);
    const log = m?.meta?.log;
    if (!log) return;
    try {
      const updated = await api.updateMessageMeta(messageId, { log: { ...log, important: !log.important } });
      setMessages((prev) => prev.map((x) => (x.id === messageId ? { ...x, meta: updated.meta } : x)));
    } catch {
      showToast("Не удалось обновить запись лога");
    }
  }

  return { messages, busy, send, stop, toggleImportant, addNote };
}
export type GameChatState = ReturnType<typeof useGameChat>;

// Центральная колонка режима игры: лента чата с ИИ-мастером, чипы акторов, поле ввода.
export function GameChat({
  docId, campaignId, chat, pcs, npcs, documents, playerView,
  currentText, appliedBlocks, docUpdatedAt, onApply, onCreateEntity, onEditEntity,
  mentions, onMentionClick, onImagesChange,
}: {
  docId: string;
  campaignId?: string;
  chat: GameChatState;
  pcs: { id: string; title: string }[];
  npcs: { id: string; title: string }[];
  documents: { id?: string; title: string; type: string }[];
  playerView: boolean;
  currentText: string;
  appliedBlocks: string[];
  docUpdatedAt?: string;
  onApply: (text: string) => void;
  onCreateEntity: (entity: NewEntity) => boolean | Promise<boolean>;
  onEditEntity: (edit: EditEntity) => boolean | Promise<boolean>;
  // Сущности кампании для подсветки в ленте; href — полный путь к карточке.
  mentions?: MentionItem[];
  // Клик по пилюле — открыть документ (например, во вкладке «Документы»).
  onMentionClick?: (docId: string) => void;
  onImagesChange?: () => void;
}) {
  const [input, setInput] = useState("");
  const images = useImageDraft(docId);
  const { showToast } = useToast();
  const [uploading, setUploading] = useState(false);
  const uploadRef = useRef(false);
  useEffect(() => { setInput(""); setUploading(false); uploadRef.current = false; }, [docId]);
  const [actor, setActor] = useState<Actor>(MASTER);
  // NPC, добавленные чипами на время сессии (в память — «временные» по спеке).
  const [extraNpcs, setExtraNpcs] = useState<{ id: string; title: string }[]>([]);

  // Сброс временных NPC-чипов и выбранного актора при смене документа.
  useEffect(() => { setExtraNpcs([]); setActor(MASTER); }, [docId]);
  const [npcOpen, setNpcOpen] = useState(false);
  const [npcQuery, setNpcQuery] = useState("");
  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.messages, chat.busy]);

  async function submit() {
    const text = input.trim();
    if ((!text && !images.items.length) || chat.busy || uploadRef.current || images.reading) return;
    uploadRef.current = true;
    setUploading(true);
    try {
      const attached = images.items.length ? await images.upload(campaignId ?? (await api.getDocument(docId)).campaignId) : [];
      if (!images.isCurrent()) return;
      const started = await chat.send(text, actor, attached.length ? attached : undefined);
      if (started && images.isCurrent()) { setInput(""); images.clear(); }
    } catch (error) {
      if (images.isCurrent()) showToast(imageError(error));
    } finally {
      if (images.isCurrent()) { setUploading(false); uploadRef.current = false; }
    }
  }

  // Сообщение «устарело», если документ сессии сохранялся после него (как в помощнике).
  const isStale = (m: GameMsg): boolean => {
    if (!docUpdatedAt || !m.createdAt) return false;
    const mt = Date.parse(m.createdAt);
    const dt = Date.parse(docUpdatedAt);
    return Number.isFinite(mt) && Number.isFinite(dt) && mt < dt;
  };

  const q = npcQuery.trim().toLowerCase();
  // Уже добавленные чипами NPC в списке не показываем — их незачем добавлять повторно.
  const npcResults = npcs
    .filter((n) => !extraNpcs.some((x) => x.id === n.id))
    .filter((n) => !q || n.title.toLowerCase().includes(q))
    .slice(0, 8);

  // Пилюли сущностей показываем только мастеру («Всё видно») — в показе игрокам они выдают структуру кампании.
  const feedMentions = playerView ? undefined : mentions;

  return (
    <div className="game-chat">
      <div
        className="chat game-feed"
        ref={feedRef}
        onClickCapture={(e) => {
          if (!isPlainLinkClick(e) || !onMentionClick) return;
          const a = (e.target as HTMLElement).closest("a.mention") as HTMLAnchorElement | null;
          if (!a) return;
          const id = documentIdFromHref(a.getAttribute("href"));
          if (!id) return;
          // Перехватываем до React Router; остальные жесты остаются нативными.
          e.preventDefault();
          onMentionClick(id);
        }}
      >
        {chat.messages.length === 0 && !chat.busy && (
          <p className="chat-empty">Выберите персонажа и опишите его действие — ИИ-мастер ответит. Чип «Мастер» — для вопросов без привязки к персонажу.</p>
        )}
        {chat.messages.map((m, i) => m.role === "user" ? (
          m.content.startsWith(voiceLog) || (playerView && m.content.startsWith(voiceNote)) ? null :
          <div key={m.id ?? `i${i}`} className="msg gmsg-user" data-msg-id={m.id}>
            <div className="msg-role">{m.meta?.actorName ?? "Мастер"}</div>
            <Markdown mentions={feedMentions}>{m.content}</Markdown>
            <AssistantMessageMedia campaignId={playerView ? undefined : campaignId} documentId={docId} meta={m.meta} onImagesChange={onImagesChange} />
          </div>
        ) : (
          <div key={m.id ?? `i${i}`} className="msg gmsg-ai" data-msg-id={m.id}>
            <div className="msg-role">ИИ-мастер</div>
            <AssistantMessageMedia campaignId={playerView ? undefined : campaignId} documentId={docId} meta={m.meta} onImagesChange={onImagesChange} />
            {m.content ? (() => {
              // По контракту log-блок завершает ответ; если модель дописала сцену после него,
              // показываем хвост обычным текстом — он не «скрытое» и не должен краситься жёлтым.
              // Абзацы хвоста, дословно повторяющие уже показанный текст, отбрасываем.
              const parts = extractLogBlock(stripAssistantImageActions(m.content));
              const rest = parts.rest;
              const after = dedupeGameTail(stripChoicePrompts(parts.after), parts.rest);
              return (
              <>
              <AssistantAnswer
                content={rest}
                stale={isStale(m)}
                currentText={currentText}
                appliedBlocks={appliedBlocks}
                documents={documents}
                onApply={onApply}
                onCreateEntity={onCreateEntity}
                onEditEntity={onEditEntity}
                renderIntro={(intro) => {
                  const s = parseGameSections(intro);
                  // Модель может продублировать сцену внутри «Скрытого» и навязать «меню выборов» —
                  // вычищаем повторы и меню детерминированно.
                  const hidden = s.hidden
                    ? dedupeGameTail(stripChoicePrompts(s.hidden), [s.intro, s.read].filter(Boolean).join("\n")) || null
                    : null;
                  const intro2 = s.intro ? stripChoicePrompts(s.intro) : s.intro;
                  return (
                    <>
                      {intro2 && <Markdown mentions={feedMentions}>{intro2}</Markdown>}
                      {s.read && (
                        <div className="game-read">
                          <div className="game-block-head"><BookOpen size={14} /> Прочитай игрокам</div>
                          <Markdown mentions={feedMentions}>{s.read}</Markdown>
                        </div>
                      )}
                      {hidden && !playerView && (
                        <div className="game-hidden">
                          <div className="game-block-head"><Lock size={14} /> Скрытое для мастера</div>
                          <Markdown mentions={feedMentions}>{hidden}</Markdown>
                        </div>
                      )}
                    </>
                  );
                }}
              />
              {after && <Markdown mentions={feedMentions}>{after}</Markdown>}
              </>
              );
            })() : chat.busy && i === chat.messages.length - 1 ? (
              <div className="typing" aria-label="ИИ печатает"><span></span><span></span><span></span></div>
            ) : null}
          </div>
        ))}
      </div>

      <div className="game-actors">
        {pcs.map((p) => (
          <button key={p.id} type="button" className={`actor-chip actor-chip-pc${actor.id === p.id ? " active" : ""}`}
            title="Персонаж игрока"
            onClick={() => setActor({ kind: "pc", id: p.id, name: p.title })}><Shield size={12} strokeWidth={2.1} /> {p.title}</button>
        ))}
        {extraNpcs.map((n) => (
          <button key={n.id} type="button" className={`actor-chip actor-chip-npc${actor.id === n.id ? " active" : ""}`}
            title="NPC"
            onClick={() => setActor({ kind: "npc", id: n.id, name: n.title })}><User size={12} strokeWidth={2.1} /> {n.title}</button>
        ))}
        <div className="actor-npc">
          <button type="button" className="actor-chip actor-add" onClick={() => setNpcOpen((v) => !v)}><Plus size={13} /> NPC</button>
          {npcOpen && (
            <div className="actor-npc-pop">
              <input autoFocus placeholder="Найти NPC…" value={npcQuery} onChange={(e) => setNpcQuery(e.target.value)} />
              <div className="actor-npc-list">
                {npcResults.map((n) => (
                  <button key={n.id} type="button" onClick={() => {
                    setExtraNpcs((prev) => (prev.some((x) => x.id === n.id) ? prev : [...prev, n]));
                    setActor({ kind: "npc", id: n.id, name: n.title });
                    setNpcOpen(false);
                    setNpcQuery("");
                  }}>{n.title}</button>
                ))}
                {!npcResults.length && <p className="muted">Не найдено</p>}
              </div>
            </div>
          )}
        </div>
        <button type="button" className={`actor-chip actor-master${actor.kind === "master" ? " active" : ""}`}
          onClick={() => setActor(MASTER)}><Crown size={13} /> Мастер</button>
      </div>

      <ImageAttachments draft={images} disabled={chat.busy || uploading} />
      <form className="chat-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label htmlFor="game-chat-input" className="sr-only">Сообщение ИИ-мастеру</label>
        <MentionTextarea
          id="game-chat-input"
          ref={textareaRef}
          rows={2}
          placeholder={actor.kind === "master" ? "Спросите ИИ-мастера… (@ — вставить сущность)" : `Что делает ${actor.name}? (@ — вставить сущность)`}
          value={input}
          onChange={setInput}
          onEnter={submit}
          mentions={documents}
          disabled={chat.busy || uploading}
          onPaste={images.onPaste}
        />
        {chat.busy ? (
          <button type="button" className="chat-send chat-stop" onClick={chat.stop} title="Остановить генерацию — набранный текст останется">
            <Square size={13} strokeWidth={2.2} /> <span>Стоп</span>
          </button>
        ) : (
          <button type="submit" className="chat-send" title="Отправить" disabled={images.reading || uploading}>
            <Send size={15} strokeWidth={1.9} /> <span>{uploading ? "Загрузка…" : "Отправить"}</span>
          </button>
        )}
      </form>
    </div>
  );
}

export function GameLogPanel({ messages, onJump, onToggleImportant, events = [], onEvents }: {
  messages: GameMsg[];
  onJump: (messageId: string) => void;
  onToggleImportant: (messageId: string) => void;
  events?: LiveEvent[];
  onEvents?: UpdateEvents;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const entries = mergeGameLog(messages.filter((m) => m.id), events).map((entry) => ({
    ...entry,
    event: entry.source === "live" ? events.find((e) => e.id === entry.id) : undefined,
    note: messages.some((m) => m.id === entry.id && m.role === "user"),
  }));

  async function update(event: LiveEvent, remove = false) {
    setError(false);
    try {
      if (remove) {
        await liveApi.deleteEvent(event.sessionId, event.id);
        onEvents?.((prev) => prev.filter((e) => e.id !== event.id));
      } else {
        const important = !event.important;
        await liveApi.important(event.sessionId, event.id, important);
        onEvents?.((prev) => prev.map((e) => e.id === event.id ? { ...e, important } : e));
      }
    } catch { setError(true); }
  }
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries.length]);
  return (
    <div className="game-log">
      <div className="game-log-head">Лог событий</div>
      {error && <span role="alert">Не удалось изменить событие. Повторите попытку.</span>}
      <div className="game-log-list" ref={listRef}>
        {entries.length === 0 && <p className="muted game-log-empty">Действия персонажей будут появляться здесь.</p>}
        {entries.map(({ id, title, important, event, note }) => (
          <div key={id} className={`game-log-item${important ? " important" : ""}`}>
            <button type="button" className="game-log-star" onClick={() => event ? void update(event) : onToggleImportant(id)}
              title={important ? "Снять пометку важного" : "Пометить важным"}>
              <Star size={13} fill={important ? "currentColor" : "none"} />
            </button>
            {event || note ? <div className="game-log-title"><small className="muted">{event ? "Речь" : "Подсказка"} · </small>{title}</div> :
              <button type="button" className="game-log-title" onClick={() => onJump(id)} title="Показать в чате">{title}</button>}
            {event && <button type="button" className="game-log-star" onClick={() => void update(event, true)}
              aria-label={`Удалить событие «${title}»`}><Trash2 size={13} /></button>}
          </div>
        ))}
      </div>
    </div>
  );
}
