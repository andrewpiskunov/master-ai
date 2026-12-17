import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen, Check, ChevronDown, Lock, Pencil, Plus, ArrowUp, ArrowUpRight, MapPin, MessageCircle, Sparkles, Square, Star, Trash2, X } from "lucide-react";
import { dedupeGameTail, extractLogBlock, mergeGameLog, parseGameSections, stripChoicePrompts, tableReply, type LiveEvent, type MessageMeta, type ImageAttachment } from "@master-ai/shared";
import { Button, IconButton, Loading, SearchField } from "../../ui/Controls.js";
import { Popover } from "../../ui/Popover.js";
import { Modal } from "../../ui/Modal.js";
import "./GameChat.css";
import { liveApi } from "../../api/live.js";
import type { UpdateEvents } from "../live/useVoice.js";
import type { FeedItem } from "../suggestions/suggestion-feed.js";
import { ImageAttachments } from "../images/ImageAttachments.js";
import { AssistantMessageMedia } from "../assistant/AssistantMessageMedia.js";
import { GameImageActions } from "./GameImageActions.js";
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
// Старые записи журнала помечены префиксом в тексте.
const voiceNote = "Подсказка мастеру · голос\n\n";
const voiceLog = "Запись журнала · голос\n\n";

// Состояние игрового чата: живёт в PlaySession, чтобы лог-панель в правой
// колонке строилась из тех же сообщений (один источник правды).
export function useGameChat(docId: string, onAssistantMessage?: (content: string, meta?: MessageMeta) => void, onImagesChange?: () => void,
  onNewEvent?: (id: string) => void, onTableText?: (text: string, id: string, table?: MessageMeta["table"], note?: boolean) => boolean) {
  const { showToast } = useToast();
  const [messages, setMessages] = useState<GameMsg[]>([]);
  const [busy, setBusy] = useState(false);
  // Токен активного опроса: новый запуск или смена документа гасят старый цикл.
  const pollTokenRef = useRef(0);
  const sendingRef = useRef(false);
  const savingNote = useRef(false);
  const scopeRef = useRef({ id: docId, alive: true });
  if (scopeRef.current.id !== docId) {
    scopeRef.current.alive = false;
    scopeRef.current = { id: docId, alive: true };
    sendingRef.current = false;
    savingNote.current = false;
  }
  const scope = scopeRef.current;
  useEffect(() => { scope.alive = true; return () => { scope.alive = false; }; }, [scope]);

  async function pollJob(notify: boolean, observed = false): Promise<void> {
    const token = ++pollTokenRef.current;
    let delay = 250;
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
        return [...prev.slice(0, -1), { ...last, content: tableReply(st.partial).text }];
      });
      if (!st.running) {
        if (st.error) showToast(st.error);
        const msgs = await api.getDocumentConversation(docId).catch(() => null);
        if (token !== pollTokenRef.current) return;
        if (msgs) {
          setMessages(msgs.map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt, meta: m.meta })));
          // За время между сохранением ответа и опросом мастер мог добавить
          // записи в журнал. Пропускаем только нейтральные записи после ответа.
          // На новой сцене или за границей заявки старые действия не открываем.
          let index = msgs.length - 1;
          while (index >= 0 && msgs[index].role === "user") {
            const meta = msgs[index].meta;
            if (!meta?.log || !meta.table || meta.table.signal || meta.table.documents?.length) break;
            index--;
          }
          const last = msgs[index];
          if (notify && last?.role === "assistant") {
            if (last.meta?.imageAttachments?.some((result) => result.image)) onImagesChange?.();
            onAssistantMessage?.(last.content, last.meta);
            if (!st.error && !last.meta?.table?.stale) {
              const handled = last.meta?.log && onTableText?.(last.meta.log.title, last.id, last.meta.table);
              // При подхвате старого ответа без результата разбора сверяемся с локальным журналом.
              if (!handled && !observed && !last.meta?.table) onNewEvent?.(last.id);
            }
          }
        } else {
          // Сервер недоступен: убираем пустую заглушку ответа, чтобы не висел вечный «печатает».
          setMessages((prev) => (prev[prev.length - 1]?.role === "assistant" && !prev[prev.length - 1].content ? prev.slice(0, -1) : prev));
        }
        setBusy(false);
        return;
      }
      // Быстрый ответ показываем сразу. Для длинного ответа возвращаемся
      // к обычной частоте опроса локального сервера.
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(1200, delay * 2);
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
        setMessages((prev) => [...prev, { role: "assistant", content: tableReply(st.partial).text }]);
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
      const request = await api.startAssistant(docId, t, undefined, { mode: "game", meta, ...(images?.length ? { images } : {}) });
      if (!scope.alive || scopeRef.current !== scope) return false;
      const observed = onTableText?.(t, crypto.randomUUID(), request?.table);
      void pollJob(true, observed || !!request?.table);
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
    if (savingNote.current || sendingRef.current || (busy && !logTitle)) return false;
    savingNote.current = true;
    try {
      const saved = logTitle
        ? await api.addDocumentMessage(docId, "user", logTitle, true)
        : await api.addDocumentMessage(docId, "user", voiceNote + text);
      if (!scope.alive) return false;
      const note = logTitle ? { ...saved, meta: { ...saved.meta, log: { title: logTitle, important: false } } } : saved;
      setMessages((prev) => {
        if (prev.some((m) => m.id === note.id)) return prev;
        // Опрос продолжает дописывать последнюю строку с незавершённым ответом.
        const last = prev.at(-1);
        return last?.role === "assistant" && !last.id ? [...prev.slice(0, -1), note, last] : [...prev, note];
      });
      if (logTitle && !onTableText?.(logTitle, saved.id, saved.meta?.table, true)) onNewEvent?.(saved.id);
      return true;
    } catch {
      return false;
    } finally {
      if (scopeRef.current === scope) savingNote.current = false;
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

  async function reviewImages(messageId: string, approve: boolean) {
    const updated = await api.reviewGameImages(docId, messageId, approve);
    if (!scope.alive || scopeRef.current !== scope) return;
    setMessages((prev) => prev.map((m) => m.id === messageId ? updated : m));
    if (updated.meta?.imageAttachments?.some((result) => result.image)) onImagesChange?.();
  }

  return { messages, busy, send, stop, toggleImportant, addNote, reviewImages };
}
export type GameChatState = ReturnType<typeof useGameChat>;

// Центральная колонка режима игры: лента чата с ИИ-мастером, чипы акторов, поле ввода.
export function GameChat({
  docId, campaignId, chat, pcs, npcs, documents, playerView,
  currentText, appliedBlocks, docUpdatedAt, onApply, onCreateEntity, onEditEntity,
  mentions, onMentionClick, onImagesChange, hintHost, events, sessionVersion, feed, tray, insert,
}: {
  // Предложения помощника: в ленте они стоят на своём месте, нерешённые собраны над полем ввода.
  feed?: FeedItem[]; tray?: ReactNode;
  // Просьба, которую мастер проверит и отправит сам.
  insert?: { id: string; text: string };
  docId: string;
  campaignId?: string;
  chat: GameChatState;
  hintHost?: (element: HTMLDivElement | null) => void;
  events?: LiveEvent[];
  pcs: { id: string; title: string }[];
  npcs: { id: string; title: string }[];
  documents: { id?: string; title: string; type: string }[];
  playerView: boolean;
  currentText: string;
  appliedBlocks: string[];
  docUpdatedAt?: string;
  sessionVersion?: string;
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
  const [npcQuery, setNpcQuery] = useState("");
  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const following = useRef(true);
  const scrolled = useRef(0);
  function follow() {
    const el = feedRef.current;
    if (!el?.clientHeight || !following.current) return;
    el.scrollTop = el.scrollHeight;
    scrolled.current = el.scrollTop;
  }

  useEffect(() => {
    const el = feedRef.current;
    following.current = true;
    // У подсказок, изображений и формы инициативы высота меняется уже после
    // добавления сообщения. Следуем за ними, пока мастер читает конец ленты.
    if (!el?.firstElementChild || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(el.firstElementChild);
    observer.observe(el);
    return () => observer.disconnect();
  }, [docId]);
  useEffect(follow, [chat.messages, chat.busy, events?.length, feed?.length]);

  async function submit() {
    const text = input.trim();
    if ((!text && !images.items.length) || chat.busy || uploadRef.current || images.reading) return;
    uploadRef.current = true;
    setUploading(true);
    // Своё сообщение и ответ на него мастер должен увидеть, даже если перед этим листал ленту.
    following.current = true;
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
    .filter((n) => !q || n.title.toLowerCase().includes(q));

  // Пилюли сущностей показываем только мастеру («Всё видно») — в показе игрокам они выдают структуру кампании.
  const feedMentions = playerView ? undefined : mentions;

  const actors: Actor[] = [MASTER, ...pcs.map((p) => ({ kind: "pc" as const, id: p.id, name: p.title })),
    ...extraNpcs.map((p) => ({ kind: "npc" as const, id: p.id, name: p.title }))];
  // Встраиваем факты прямо в беседу. Не создаём второе сообщение, которое
  // могло бы устареть после правки журнала или попасть на экран игроков.
  useEffect(() => {
    if (!insert) return;
    setInput((prev) => prev.trim() ? prev.trimEnd() + "\n" + insert.text : insert.text);
    textareaRef.current?.focus();
  }, [insert]);
  const timeline = useMemo(() => {
    const items = chat.messages.map((message, index) => ({ message, index, at: message.createdAt }));
    if (playerView) return items;
    const recent = mergeGameLog(chat.messages, events).slice(-100);
    // Предложение следует за тем сообщением или событием, из которого появилось.
    const rows = [...items, ...recent.map((entry) => ({ entry, at: entry.at })), ...(feed ?? []).slice(-100).map((offer) => ({ offer, at: offer.at }))];
    return rows.sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
  }, [chat.messages, events, playerView, feed]);
  const visible = (!playerView && (!!events?.length || !!feed?.length || chat.messages.some((m) => m.meta?.log))) || chat.messages.some((m) => m.role !== "user" ||
    (!m.meta?.log && !m.content.startsWith(voiceLog) && !(playerView && m.content.startsWith(voiceNote))));
  const inScene = documents.filter((d) => !playerView && d.title && currentText.includes(d.title));
  const npc = inScene.find((d) => d.type === "npc");
  const place = inScene.find((d) => d.type === "location");
  const scene = inScene.find((d) => d.type === "scene");
  const prompts = [
    { icon: MessageCircle, text: npc ? "Что скажет " + npc.title + "?" : "Что скажет собеседник?" },
    { icon: MapPin, text: place && !scene ? "Описать место «" + place.title + "»" : "Описать сцену" },
    { icon: BookOpen, text: "Какую проверку предложить?" },
  ];
  return (
    <div className="game-chat">
      <div
        className="game-feed"
        ref={feedRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!el.clientHeight) return;
          // Карточка могла вырасти раньше, чем дошло событие прокрутки. Ленту отпускаем, только если мастер листал вверх.
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 72) following.current = true;
          else if (el.scrollTop < scrolled.current) following.current = false;
          scrolled.current = el.scrollTop;
        }}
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
        <div className="game-conversation">
        {!visible && !chat.busy && playerView && <p className="muted game-empty">В чате пока нет сообщений.</p>}
        {!visible && !chat.busy && !playerView && (
          <div className="game-welcome">
            <div className="ui-stack">
              <span className="ui-line"><Sparkles size={20} />ИИ-мастер</span>
              <h1 className="page-title">Чем помочь в этой сцене?</h1>
              <div className="ui-line muted"><MapPin size={16} />{[scene?.title, place?.title].filter(Boolean).join(" · ") ||
                documents.find((d) => d.id === docId)?.title || "Текущая сессия"}</div>
            </div>
            <div className="ui-panel">{prompts.map(({ icon: Icon, text }) =>
              <button type="button" key={text} className="ui-row" onClick={() => {
                setInput(input ? input + "\n" + text : text);
                textareaRef.current?.focus();
              }}><Icon size={18} /><span title={text}>{text}</span><ArrowUpRight size={16} /></button>)}</div>
          </div>
        )}
        {timeline.map((item) => {
          if ("offer" in item) return <Fragment key={item.offer.id}>{item.offer.node}</Fragment>;
          if ("entry" in item) {
            const { id, title, source, at, important } = item.entry;
            return <div key={source + id} className="game-fact" data-important={important} data-event-id={id}>
              {important ? <Star size={14} /> : <BookOpen size={14} />}
              <span>{source === "live" ? "За столом" : "Журнал"} · {title}</span>
              {Number.isFinite(Date.parse(at)) && <time dateTime={at}>{new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>}
            </div>;
          }
          const { message: m, index: i } = item;
          return m.role === "user" ? (
          (m.role === "user" && m.meta?.log) || m.content.startsWith(voiceLog) || (playerView && m.content.startsWith(voiceNote)) ? null :
          <div key={m.id ?? `i${i}`} className="msg gmsg-user" data-msg-id={m.id}>
            {!playerView && <div className="msg-role ui-line"><i className={"ui-dot actor-" + (m.meta?.actorKind ?? "master")} />{m.meta?.actorName ?? "Мастер"}</div>}
            <Markdown mentions={feedMentions}>{m.content}</Markdown>
            <AssistantMessageMedia campaignId={playerView ? undefined : campaignId} documentId={docId} meta={m.meta} onImagesChange={onImagesChange} />
          </div>
        ) : (
          <div key={m.id ?? `i${i}`} className="msg gmsg-ai" data-msg-id={m.id}>
            <div className="msg-role ui-line"><Sparkles size={16} />ИИ-мастер
              {!playerView && m.meta?.table?.stale && <small>Ответ к предыдущей сцене</small>}
            </div>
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
                stale={!!m.meta?.table?.stale || isStale(m)}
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
              <Loading>ИИ печатает…</Loading>
            ) : null}
            {!playerView && m.id && m.meta?.imageReview && <GameImageActions review={m.meta.imageReview}
              documents={documents} version={sessionVersion} messageId={m.id} decide={chat.reviewImages} />}
          </div>
          );
        })}
        <div className="live-host" ref={hintHost} />
        </div>
      </div>

      {!playerView && tray}
      {!playerView && <form className="game-composer ui-panel" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label htmlFor="game-chat-input" className="sr-only">Сообщение ИИ-мастеру</label>
        <MentionTextarea
          id="game-chat-input"
          ref={textareaRef}
          rows={2} mentionButton
          placeholder={actor.kind === "master" ? "Спросите ИИ-мастера…" : `Что делает ${actor.name}?`}
          value={input}
          onChange={setInput}
          onEnter={submit}
          mentions={documents}
          disabled={chat.busy || uploading}
          onPaste={images.onPaste}
        />
        <div className="game-speaker">
          <Popover label={"Говорит · " + actor.name} trigger={<><i className={"ui-dot actor-" + actor.kind} /><span>{actor.name}</span><ChevronDown size={14} /></>}>
            {(close) => <div className="game-actors ui-stack">
              {actors.map((a) => <Button key={a.id ?? "master"} variant="link" aria-pressed={a.id === actor.id}
                onClick={() => { setActor(a); close(); }}><i className={"ui-dot actor-" + a.kind} />{a.name}</Button>)}
              <SearchField label="Найти NPC" value={npcQuery} onChange={setNpcQuery} />
              {npcResults.map((n) => <Button key={n.id} variant="link" onClick={() => {
                setExtraNpcs((prev) => [...prev, n]);
                setActor({ kind: "npc", id: n.id, name: n.title });
                setNpcQuery("");
                close();
              }}><i className="ui-dot actor-npc" />{n.title}</Button>)}
              {!npcResults.length && <small>{q ? "Не найдено" : "Других NPC пока нет"}</small>}
            </div>}
          </Popover>
        </div>
        <ImageAttachments compact draft={images} disabled={chat.busy || uploading} />
        {chat.busy ? (
          <IconButton className="game-send ui-outline" label="Стоп" onClick={chat.stop}><Square size={16} /></IconButton>
        ) : (
          <Button type="submit" className="game-send" variant="primary" aria-label={uploading ? "Загрузка…" : "Отправить"}
            title="Отправить" disabled={images.reading || uploading}><ArrowUp size={18} /></Button>
        )}
      </form>}
    </div>
  );
}

export function GameLogPanel({ messages, onJump, onToggleImportant, events = [], onEvents, addNote }: {
  messages: GameMsg[];
  onJump: (messageId: string) => void;
  onToggleImportant: (messageId: string) => void;
  events?: LiveEvent[];
  onEvents?: UpdateEvents;
  addNote?: GameChatState["addNote"];
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  const [edit, setEdit] = useState<{ id: string; title: string }>();
  const [saving, setSaving] = useState(false);
  const { entries, eventIndex } = useMemo(() => {
    const byId = new Map(events.map((e) => [e.id, e]));
    const notes = new Set(messages.filter((m) => m.role === "user").map((m) => m.id));
    const eventIndex = new Map<string, number>();
    const entries = mergeGameLog(messages.filter((m) => m.id), events).map((entry, index) => {
      if (entry.source === "live") eventIndex.set(entry.id, index);
      return { ...entry, event: entry.source === "live" ? byId.get(entry.id) : undefined, note: notes.has(entry.id) };
    });
    return { entries, eventIndex };
  }, [messages, events]);
  const size = 100;
  // Новое событие не должно вытолкнуть редактируемую строку за край страницы.
  const editingIndex = edit && eventIndex.get(edit.id);
  const pageEnd = Math.max(1, entries.length - offset);
  const end = editingIndex === undefined ? pageEnd : Math.min(editingIndex + size, Math.max(pageEnd, editingIndex + 1));
  useEffect(() => {
    if (edit && editingIndex === undefined) setEdit(undefined);
  }, [edit, editingIndex]);
  const start = Math.max(0, end - size);

  async function rename(event: LiveEvent) {
    const title = edit?.title.trim().replace(/\s+/g, " ");
    if (saving || !title) return;
    setSaving(true);
    setError(false);
    try {
      const result = await liveApi.renameEvent(event.sessionId, event.id, title);
      onEvents?.((prev) => prev.map((e) => e.id === event.id ? { ...e, title } : e),
        result?.table && { text: title, table: result.table });
      setEdit(undefined);
    } catch { setError(true); }
    finally { setSaving(false); }
  }

  async function update(event: LiveEvent, remove = false) {
    setError(false);
    try {
      if (remove) {
        const result = await liveApi.deleteEvent(event.sessionId, event.id);
        onEvents?.((prev) => prev.filter((e) => e.id !== event.id), result?.table && { text: "", table: result.table });
      } else {
        const important = !event.important;
        await liveApi.important(event.sessionId, event.id, important);
        onEvents?.((prev) => prev.map((e) => e.id === event.id ? { ...e, important } : e));
      }
    } catch { setError(true); }
  }
  useEffect(() => {
    const el = listRef.current;
    if (el && !edit) el.scrollTop = el.scrollHeight;
  }, [entries.length, offset]);
  return (
    <div className="game-log">
      <div className="game-log-head ui-line"><h2>Журнал событий</h2>
        {start > 0 && <button type="button" className="btn-ghost" disabled={!!edit} onClick={() => setOffset(offset + size)}>Раньше</button>}
        {offset > 0 && <button type="button" className="btn-ghost" disabled={!!edit} onClick={() => setOffset(offset - size)}>Позже</button>}
        {addNote && <IconButton label="Добавить событие" disabled={!!edit} onClick={() => { setAdding(true); setFailed(false); }}><Plus size={16} /></IconButton>}
      </div>
      {adding && addNote && <Modal title="Добавить событие" onClose={() => { if (!saving) setAdding(false); }}>
        <form onSubmit={async (e) => {
          e.preventDefault();
          if (!draft.trim() || saving) return;
          setSaving(true);
          const ok = await addNote(draft.trim(), draft.trim());
          setSaving(false);
          setFailed(!ok);
          if (ok) { setAdding(false); setDraft(""); setOffset(0); }
        }}>
          <label>Что произошло?<input value={draft} maxLength={160} disabled={saving} onChange={(e) => setDraft(e.target.value)} /></label>
          {failed && <span role="alert">Не удалось записать событие. Повторите попытку.</span>}
          <Button type="submit" variant="primary" disabled={!draft.trim() || saving}>Добавить</Button>
        </form>
      </Modal>}
      {error && <span role="alert">Не удалось изменить событие. Повторите попытку.</span>}
      <div className="game-log-list" ref={listRef}>
        {entries.length === 0 && <p className="muted game-log-empty">Действия персонажей будут появляться здесь.</p>}
        {entries.slice(start, end).map(({ id, at, title, important, event, note }) => (
          <div key={id} className={`game-log-item${important ? " important" : ""}`}>
            <time dateTime={at}>{Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : "—"}</time>
            {event && edit?.id === id ? <form className="game-log-edit"
              onSubmit={(e) => { e.preventDefault(); void rename(event); }}
              onKeyDown={(e) => { if (!saving && e.key === "Escape") { setEdit(undefined); setError(false); } }}>
              <input autoFocus aria-label="Заголовок события" maxLength={200} disabled={saving} value={edit.title}
                onChange={(e) => setEdit({ id, title: e.target.value })} />
              <button type="submit" className="ui-button ui-icon reveal" disabled={saving || !edit.title.trim()} aria-label="Сохранить заголовок"><Check size={14} /></button>
              <button type="button" className="ui-button ui-icon reveal" disabled={saving} aria-label="Отменить правку"
                onClick={() => { setEdit(undefined); setError(false); }}><X size={14} /></button>
            </form> : event || note ? <div className="game-log-title"><small className="sr-only">{event ? "Речь" : "Запись"} · </small>{title}</div> :
              <button type="button" className="game-log-title" onClick={() => onJump(id)} title="Показать в чате">{title}</button>}
            {event && !edit && <span className="game-log-tools reveal">
              <IconButton label={`Изменить событие «${title}»`} onClick={() => setEdit({ id, title })}><Pencil size={13} /></IconButton>
              <IconButton label={`Удалить событие «${title}»`} onClick={() => void update(event, true)}><Trash2 size={13} /></IconButton>
            </span>}
            <IconButton className={important ? "game-log-star" : "reveal"} onClick={() => event ? void update(event) : onToggleImportant(id)}
              label={important ? "Снять пометку важного" : "Пометить важным"}>
              <Star size={16} fill={important ? "currentColor" : "none"} />
            </IconButton>
          </div>
        ))}
      </div>
    </div>
  );
}
