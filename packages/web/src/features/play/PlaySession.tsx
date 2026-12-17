import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useImageDeletion } from "../images/image-deletions.js";
import { useNavigate, useParams } from "react-router-dom";
import { X, ArrowLeft, ArrowRight, Pin, Eye, EyeOff, Monitor, Image, LogOut, LayoutList } from "lucide-react";
import { MAX_COMBAT_REPLY, combatRosterPrompt, gameLogText, getDocumentType, parseCombat, tableCues, tableSignal, type Campaign, type Document, type LiveEvent } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { streamComplete } from "../../api/stream.js";
import { useToast } from "../../ui/toast.js";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { Button, IconButton, Segments, Tabs, Loading, EmptyState } from "../../ui/Controls.js";
import { Logo } from "../../ui/Logo.js";
import { Menu } from "../../ui/Popover.js";
import { Modal } from "../../ui/Modal.js";
import "./PlaySession.css";
import { Markdown } from "../../ui/Markdown.js";
import { contentToHtml } from "../documents/editor/contentToHtml.js";
import { pmText } from "../../lib/prosemirror-text.js";
import { markdownToDoc } from "../documents/editor/DocumentEditor.js";
import { blockKey, parseAssistant, type NewEntity } from "../assistant/assistant-blocks.js";
import { CombatTracker } from "./CombatTracker.js";
import { addFromChat } from "./combat-cards.js";
import { SheetSummary } from "../documents/CharacterSheet.js";
import { loadAfterSave, saveFields, waitForFields } from "../documents/field-saves.js";
import { useDefinition } from "../systems/useDefinition.js";
import { typeColor } from "../campaigns/shared.js";
import { prepareMentions, matchMentions, type MentionItem } from "../../lib/mentions.js";
import { documentHref, documentIdFromHref, isPlainLinkClick } from "../../lib/document-links.js";
import { GameChat, GameLogPanel, useGameChat } from "./GameChat.js";
import { PlayImages } from "./PlayImages.js";
import { ImagePreview } from "../images/ImageViewer.js";
import { usePlayerScreen } from "./usePlayerScreen.js";
import { useGameEntityEdits } from "./GameEntityEdits.js";
import { RulesPanel } from "../systems/RulesPanel.js";
import { AudioPlayer } from "../audio/AudioPlayer.js";
import { CardMusic } from "../audio/CardMusic.js";
import { musicScene, type MusicControl } from "../audio/music-scene.js";
import { LiveMode, type LiveControl } from "../live/LiveMode.js";
import type { SaveCombat } from "../live/TablePlanPanel.js";
import { useSuggestionFeed } from "../suggestions/suggestion-feed.js";
import { useSuggestions } from "../suggestions/useSuggestions.js";
import type { FinishProgress, FinishResult, TableInput, UpdateEvents, Voice } from "../live/useVoice.js";

// Делает названия упоминаемых документов кликабельными прямо в тексте сессии.
function linkifyMentions(container: HTMLElement, prepared: MentionItem[]) {
  if (!prepared.length) return;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const text = node.textContent ?? "";
    if (!text.trim() || (node.parentElement && node.parentElement.closest("a"))) continue;
    const spans = matchMentions(text, prepared);
    if (!spans.length) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const s of spans) {
      if (s.start > last) frag.appendChild(document.createTextNode(text.slice(last, s.start)));
      const a = document.createElement("a");
      a.className = `mention mention-${s.type} play-link`;
      if (s.href) a.href = s.href;
      a.dataset.docId = documentIdFromHref(s.href) ?? "";
      // Несколько документов с одним названием: клик переключает их по кругу.
      if (s.hrefs && s.hrefs.length > 1) {
        a.dataset.docIds = s.hrefs.map(documentIdFromHref).filter(Boolean).join(",");
        a.classList.add("mention-ambiguous");
        a.title = `Документов с этим названием: ${s.hrefs.length} — клик переключает`;
      }
      a.textContent = text.slice(s.start, s.end);
      frag.appendChild(a);
      last = s.end;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(frag, node);
  }
}

// Делит документ на секции по заголовкам 2-го уровня — чтобы прятать/показывать их по отдельности.
function splitSections(content: unknown): { heading: string | null; doc: unknown }[] {
  const c = content as { content?: { type?: string; attrs?: { level?: number } }[] } | null;
  const nodes = c && Array.isArray(c.content) ? c.content : [];
  const groups: { heading: string | null; nodes: unknown[] }[] = [];
  let cur: { heading: string | null; nodes: unknown[] } = { heading: null, nodes: [] };
  for (const n of nodes) {
    if (n?.type === "heading" && n.attrs?.level === 2) {
      if (cur.nodes.length) groups.push(cur);
      cur = { heading: pmText(n).trim(), nodes: [n] };
    } else {
      cur.nodes.push(n);
    }
  }
  if (cur.nodes.length) groups.push(cur);
  return groups.map((g) => ({ heading: g.heading, doc: { type: "doc", content: g.nodes } }));
}

// Режим прогона сессии за столом: игровой чат с ИИ-мастером, просмотрщик документов, лог и бой.
export function PlaySession() {
  const { campaignId, documentId } = useParams<{ campaignId: string; documentId: string }>();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [doc, setDoc] = useState<Document | null>(null);
  const [resolving, setResolving] = useState(false);
  const [conflict, setConflict] = useState<{ combat: unknown } | null>(null);
  const rosterRequest = useRef<AbortController>();
  const [conflictHidden, setConflictHidden] = useState(false);
  const conflictRef = useRef(false);
  const docRef = useRef<Document | null>(null);
  docRef.current = doc;
  const [docs, setDocs] = useState<Document[]>([]);
  const [campaign, setCampaign] = useState<Campaign | null>();
  const { system, error: systemError, loading: systemLoading } = useDefinition(campaign?.systemId);
  const combat = useMemo(() => {
    const state = parseCombat(doc?.fields.combat, system);
    return state.combatants.length ? state : parseCombat(null, system);
  }, [doc?.fields.combat, system]);
  const characters = useMemo(() => docs.filter((d) => d.type === "pc" || d.type === "npc"), [docs]);
  const [tab, setTab] = useState<"scenario" | "docs" | "combat" | "images" | "rules">("scenario");
  const [rulesOpened, setRulesOpened] = useState(false);
  const [imageTargetId, setImageTargetId] = useState<string | undefined>();
  const [imagesRevision, setImagesRevision] = useState(0);
  const imageRefreshVersion = useRef(0);
  const imageScopeRef = useRef({ documentId, campaignId, active: true });
  if (imageScopeRef.current.documentId !== documentId || imageScopeRef.current.campaignId !== campaignId) {
    imageScopeRef.current.active = false;
    imageScopeRef.current = { documentId, campaignId, active: true };
  }
  const imageScope = imageScopeRef.current;
  useEffect(() => { imageScope.active = true; return () => { imageScope.active = false; }; }, [imageScope]);
  const playerScreen = usePlayerScreen(documentId ?? "");
  useImageDeletion(() => { void refreshImages(); });
  const contentRef = useRef<HTMLDivElement>(null);
  const viewerBody = useRef<HTMLDivElement>(null);
  // История просмотрщика связанных документов.
  const [view, setView] = useState<{ stack: string[]; idx: number }>({ stack: [], idx: -1 });
  // Предлагаемые ассистентом к созданию сущности (документа ещё нет в базе) — по синтетическому id.
  const [proposed, setProposed] = useState<Record<string, NewEntity>>({});
  const [nextBusy, setNextBusy] = useState(false);
  const [combatAiBusy, setCombatAiBusy] = useState(false);
  const [reviewRequest, setReviewRequest] = useState<string>();
  // Режим показа игрокам — прячет секции, помеченные «только мастер».
  const [playerView, setPlayerView] = useState(false);
  const [music, setMusic] = useState<MusicControl | null>(null);
  const [musicEvent, setMusicEvent] = useState<string>();
  const narrow = useMediaQuery("(max-width: 799px)");
  const [mobile, setMobile] = useState<"chat" | "journal" | "materials">("chat");
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [showCards, setShowCards] = useState(false);
  const [voicePanel, setVoicePanel] = useState<HTMLDivElement | null>(null);
  const [voiceEnd, setVoiceEnd] = useState<Pick<Voice, "finish"> | null>(null);
  const [progress, setProgress] = useState<FinishProgress>();
  const [voiceResult, setVoiceResult] = useState<FinishResult>();
  const skipVoice = useRef<AbortController>();
  const [liveControl, setLiveControl] = useState<LiveControl | null>(null);
  const [insert, setInsert] = useState<{ id: string; text: string }>();
  const [tableEvent, setTableEvent] = useState<TableInput>();
  const [liveEvents, updateEvents] = useState<LiveEvent[]>([]);
  const setLiveEvents = useCallback<UpdateEvents>((next, correction) => {
    updateEvents(next);
    if (!correction) return;
    const { text, table } = correction;
    setTableEvent({ id: crypto.randomUUID(), text, at: new Date().toISOString(), correction: true,
      cue: tableCues.find((entry) => entry.key === table.signal), documents: table.documents, details: table.details });
  }, []);
  const { requestEdit, dialog: editDialog } = useGameEntityEdits({ campaignId, sessionId: documentId, onSaved: (updated) => {
    setDocs((current) => current.map((d) => d.id === updated.id ? updated : d));
    if (docRef.current?.id === updated.id) { docRef.current = updated; setDoc(updated); }
  } });

  useEffect(() => {
    if (!documentId) return;
    let current = true;
    setDoc(null);
    setMobile("chat");
    setConfirmEnd(false);
    setShowCards(false);
    setConflict(null);
    conflictRef.current = false;
    setNextBusy(false);
    setProgress(undefined);
    setVoiceResult(undefined);
    setCombatAiBusy(false);
    setReviewRequest(undefined);
    rosterRequest.current?.abort();
    setLiveEvents([]);
    setMusicEvent(undefined);
    setInsert(undefined);
    setTableEvent(undefined);
    setView({ stack: [], idx: -1 });
    setProposed({});
    setTab("scenario");
    setRulesOpened(false);
    setImageTargetId(undefined);
    loadAfterSave(documentId).then((d) => {
      if (current) setDoc(d);
    }).catch(() => { if (current) showToast("Не удалось загрузить сессию"); });
    return () => { current = false; rosterRequest.current?.abort(); };
  }, [documentId, showToast]);

  useEffect(() => {
    if (!campaignId) return;
    let current = true;
    const version = ++imageRefreshVersion.current;
    setDocs([]);
    setCampaign(undefined);
    api.getCampaign(campaignId).then((c) => { if (current) setCampaign(c); }).catch(() => { if (current) setCampaign(null); });
    api.listCampaignDocuments(campaignId).then((result) => { if (current && version === imageRefreshVersion.current) setDocs(result); }).catch(() => {});
    return () => { current = false; };
  }, [campaignId]);

  const patchFields = useCallback(async (partial: Document["fields"], contentJson?: unknown, rosterVersion?: string) => {
    const base = docRef.current;
    if (!base || !documentId || base.id !== documentId || !imageScope.active) return false;
    const expectedFields = Object.fromEntries(Object.keys(partial).map((key) => [key, base.fields[key]]));
    const draft = { ...base, fields: { ...base.fields, ...partial }, ...(contentJson !== undefined && { contentJson }) };
    if (rosterVersion === undefined) {
      docRef.current = draft;
      setDoc(draft);
    }
    try {
      const updated = await saveFields(documentId, {
        fields: partial, expectedUpdatedAt: rosterVersion ?? base.updatedAt,
        ...(rosterVersion === undefined && { expectedFields }),
        ...(contentJson !== undefined && { contentJson }),
      });
      if (docRef.current === (rosterVersion === undefined ? draft : base) && imageScope.active) {
        docRef.current = updated;
        setDoc(updated);
      }
      return true;
    } catch (error) {
      if (!imageScope.active) return false;
      const stale = error && typeof error === "object" && "status" in error && error.status === 409;
      if (stale && "combat" in partial && rosterVersion === undefined) {
        conflictRef.current = true;
        setConflictHidden(false);
        setConflict({ combat: docRef.current?.fields.combat });
      } else {
        if (docRef.current === draft) {
          docRef.current = base;
          setDoc(base);
        }
        showToast(stale ? "Сессия изменилась в другом окне. Обновите данные и повторите действие." :
          "Не удалось сохранить сессию. Повторите изменение.");
      }
      return false;
    }
  }, [documentId, imageScope, showToast]);

  async function resolveCombat(keep: boolean) {
    if (!documentId || !conflict || resolving) return;
    setResolving(true);
    try {
      const latest = await loadAfterSave(documentId);
      if (!imageScope.active) return;
      docRef.current = latest;
      setDoc(latest);
      if (keep && !await patchFields({ combat: conflict.combat })) return;
      setConflict(null);
      conflictRef.current = false;
    } catch {
      showToast("Не удалось загрузить бой. Проверьте соединение и повторите выбор.");
    } finally {
      setResolving(false);
    }
  }

  const refreshImages = useCallback(async () => {
    if (!imageScope.active || imageScopeRef.current !== imageScope) return;
    const sessionId = documentId;
    if (!campaignId || !sessionId || docRef.current?.id !== sessionId || docRef.current.campaignId !== campaignId) return;
    const version = ++imageRefreshVersion.current;
    setImagesRevision((value) => value + 1);
    try {
      const base = docRef.current;
      const [updated, freshCampaign] = await Promise.all([
        api.listCampaignDocuments(campaignId), api.getCampaign(campaignId).catch(() => undefined),
      ]);
      if (!imageScope.active || imageScopeRef.current !== imageScope || version !== imageRefreshVersion.current || docRef.current?.id !== sessionId || docRef.current.campaignId !== campaignId) return;
      setDocs(updated);
      if (freshCampaign) setCampaign(freshCampaign);
      const session = updated.find((item) => item.id === sessionId);
      if (session && base === docRef.current && !waitForFields(sessionId) && !conflict) {
        docRef.current = session;
        setDoc(session);
      }
    } catch { if (imageScope.active && imageScopeRef.current === imageScope && version === imageRefreshVersion.current) showToast("Не удалось обновить изображения сущностей"); }
  }, [campaignId, conflict, documentId, imageScope, showToast]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void refreshImages(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshImages]);

  const suggestions = useSuggestions(documentId!, (item, before) => {
    const { data, status, result } = item;
    if (result.image?.state === "done" && before?.result.image?.state !== "done") void refreshImages();
    if (status !== "accepted" || before?.status === "accepted") return;
    if (data.kind === "entity" || data.kind === "card") void refreshImages();
    if (data.kind === "note") setLiveEvents((prev) => [...prev, ...data.items.filter((fact) => !prev.some((e) => e.id === fact.id))
      .map((fact) => ({ ...fact, sessionId: item.sessionId }))]);
    // О просьбе из чата плеер сам не узнает. Сцены из речи он получает раньше, чем она попадает в список.
    if (data.kind === "music" && result.auto) musicScene.send({ scene: data.scene, moods: data.moods, summary: "", energy: null, documents: [] }, "scene_change", "table");
  });
  const { refresh: refreshSuggestions } = suggestions;

  // Игровой чат с ИИ-мастером: состояние здесь, чтобы лог-панель строилась из тех же сообщений.
  const chat = useGameChat(documentId!, (content, meta) => {
    void refreshSuggestions();
    if (meta?.table?.stale) return;
    openMentionedDocs(content);
    parseAssistant(content).newDocs.forEach((nd) => showProposedDoc(nd));
  }, () => { void refreshImages(); }, setMusicEvent, (text, id, table, note) => {
    if (!text || !imageScope.active) return false;
    // Предложения по самой записи уже готовы, остальное добавит разбор.
    void refreshSuggestions();
    const cue = table ? tableCues.find((entry) => entry.key === table.signal) :
      tableSignal(text, "", { combat: !!combat.combatants.length, journal: liveEvents.slice(-3).reverse().map((e) => e.title) });
    setTableEvent({ id, text, at: new Date().toISOString(), cue, documents: table?.documents, details: table?.details, note });
    return !!table || !!cue;
  });

  // Переход из лога к сообщению в ленте чата.
  function jumpToMessage(messageId: string) {
    const el = document.querySelector(`[data-msg-id="${messageId}"]`);
    if (!el) return;
    setMobile("chat");
    requestAnimationFrame(() => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    el.classList.add("msg-flash");
    setTimeout(() => el.classList.remove("msg-flash"), 1600);
  }

  const sections = useMemo(() => (doc ? splitSections(doc.contentJson) : []), [doc]);
  const sectionVis: Record<string, string> = (doc?.fields?.sectionVisibility as Record<string, string>) ?? {};
  const isGmOnly = (heading: string | null) => !!heading && sectionVis[heading] === "gm";
  function toggleSectionVis(heading: string) {
    const next = { ...sectionVis };
    if (next[heading] === "gm") delete next[heading]; else next[heading] = "gm";
    void patchFields({ sectionVisibility: next });
  }
  const prepared = useMemo(
    () => prepareMentions(docs.filter((d) => d.id !== documentId).map((d) => ({ title: d.title, type: d.type, href: documentHref(d.campaignId, d.id) }))),
    [docs, documentId],
  );

  const sceneCards = useMemo(() => {
    const section = sections.at(-1);
    if (!section?.heading || playerView) return [];
    const linked = matchMentions(pmText(section.doc), prepared);
    const ids = new Set(linked.map((span) => documentIdFromHref(span.href)));
    return docs.filter((d) => ids.has(d.id));
  }, [sections, prepared, docs, playerView]);

  // Делаем упоминания в тексте сессии кликабельными (по всем видимым секциям).
  useEffect(() => {
    if (contentRef.current) linkifyMentions(contentRef.current, prepared);
  }, [sections, prepared, playerView, sectionVis]);

  function openDoc(id: string) {
    if (!id) return;
    setShowCards(false);
    setView((v) => {
      if (v.idx >= 0 && v.stack[v.idx] === id) return v;
      const stack = v.stack.slice(0, v.idx + 1);
      stack.push(id);
      return { stack, idx: stack.length - 1 };
    });
  }

  function openSheet(id: string) {
    if (viewerBody.current) viewerBody.current.scrollTop = 0;
    openDoc(id);
    setTab("docs");
    setMobile("materials");
  }

  function followMention(event: ReactMouseEvent<HTMLElement>) {
    if (!isPlainLinkClick(event)) return;
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.play-link");
    if (!link?.dataset.docId) return;
    event.preventDefault();
    setTab("docs");
    setMobile("materials");
    // Одноимённые документы: повторный клик открывает следующий по кругу.
    const ids = link.dataset.docIds?.split(",") ?? [];
    openDoc(ids.length > 1 ? ids[(ids.indexOf(view.stack[view.idx]) + 1) % ids.length] : link.dataset.docId);
  }

  // Открывает в просмотрщике документы кампании, упомянутые в реплике чата с ИИ-мастером.
  function openMentionedDocs(text: string) {
    for (const span of matchMentions(text, prepared)) {
      const id = documentIdFromHref(span.href);
      if (id) openDoc(id);
    }
  }

  // Применяет предложенный ассистентом текст к самому документу сессии и обновляет левую панель.
  // Отмечаем блок применённым в fields — чтобы карточка не «оживала» после перезахода.
  function applyToSession(text: string) {
    if (!doc || !documentId) return;
    const prevFields = docRef.current?.fields ?? {};
    const prev = (prevFields.appliedDocBlocks as string[] | undefined) ?? [];
    const key = blockKey(text);
    const appliedDocBlocks = prev.includes(key) ? prev : [...prev, key];
    void patchFields({ appliedDocBlocks }, markdownToDoc(text)).then((ok) => { if (ok) showToast("Документ обновлён"); });
  }

  // Создаёт предложенную ИИ сущность прямо из игрового чата (например, персонажей
  // игроков по ходу сессии) и связывает её с текущей сессией.
  async function createGameEntity(entity: NewEntity): Promise<boolean> {
    if (!campaignId || !documentId) return false;
    const dup = docs.find((d) => d.title.trim().toLowerCase() === entity.title.trim().toLowerCase());
    if (dup) { showToast(`«${dup.title}» уже есть в кампании`); return true; }
    try {
      const created = await api.createDocument({
        campaignId,
        type: getDocumentType(entity.type) ? entity.type : "note",
        title: entity.title,
        contentJson: markdownToDoc(entity.text),
      });
      await api.createLink({ campaignId, fromDocId: documentId, toDocId: created.id, kind: "упоминает" }).catch(() => {});
      api.listCampaignDocuments(campaignId).then(setDocs).catch(() => {});
      showToast(`Создано: «${created.title}»`);
      return true;
    } catch {
      showToast("Не удалось создать сущность");
      return false;
    }
  }

  // Показывает превью предлагаемой к созданию сущности (реального документа ещё нет).
  function showProposedDoc(entity: NewEntity) {
    const id = `proposed:${entity.title}`;
    setProposed((p) => ({ ...p, [id]: entity }));
    openDoc(id);
  }

  // Собрать участников боя из чата ИИ-мастера + текста сессии через ИИ.
  async function aiFillCombat() {
    if (!doc || !documentId || combatAiBusy) return;
    const request = new AbortController();
    rosterRequest.current = request;
    setCombatAiBusy(true);
    try {
      const conv = await api.getDocumentConversation(documentId).catch(() => []);
      if (request.signal.aborted) return;
      const chat2 = conv.map((m) => `${m.role === "user" ? "Мастер" : "ИИ"}: ${m.content}`).join("\n");
      let out = "";
      await streamComplete(
        {
          system: combatRosterPrompt(system),
          messages: [{ role: "user", content: `Текст сессии:\n${pmText(doc.contentJson).trim()}\n\nЛог за столом:\n${gameLogText(chat.messages, liveEvents) || "(пусто)"}\n\nЧат с ИИ-мастером:\n${chat2 || "(пусто)"}` }],
          campaignId,
        },
        (c) => {
          if (out.length + c.length > MAX_COMBAT_REPLY) {
            request.abort();
            showToast("Слишком большой состав боя. Добавьте участников вручную.");
          } else out += c;
        },
        request.signal,
      );
      if (request.signal.aborted || !imageScope.active || docRef.current?.id !== documentId ||
          JSON.stringify(docRef.current.fields.combat) !== JSON.stringify(doc.fields.combat)) return;
      const cur = parseCombat(docRef.current.fields.combat, system);
      const { found, added, next } = addFromChat(cur, out, characters, system);
      if (!found) { showToast("ИИ не нашёл участников боя"); return; }
      if (!added) { showToast("Все участники уже в списке"); return; }
      if (await patchFields({ combat: next }, undefined, doc.updatedAt)) showToast(`Добавлено участников: ${added}`);
    } catch {
      if (!request.signal.aborted) showToast("Не удалось собрать участников боя");
    } finally {
      if (rosterRequest.current === request) setCombatAiBusy(false);
    }
  }

  // Пины — часто нужные под рукой документы этой сессии (хранятся в fields.pins).
  const pins: string[] = Array.isArray(doc?.fields?.pins) ? (doc!.fields!.pins as string[]) : [];
  const pinnedDocs = pins.map((id) => docs.find((d) => d.id === id)).filter((d): d is Document => !!d);
  function togglePin(id: string) {
    const next = pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id];
    void patchFields({ pins: next });
  }

  const viewerId = view.idx >= 0 ? view.stack[view.idx] : null;
  const viewerDoc = (viewerId && docs.find((d) => d.id === viewerId)) || null;
  const viewerProposed = viewerId && !viewerDoc ? proposed[viewerId] ?? null : null;
  const viewerHtml = useMemo(() => {
    const container = document.createElement("div");
    container.innerHTML = contentToHtml(viewerDoc?.contentJson);
    const mentions = prepareMentions(docs.filter((d) => d.id !== viewerId).map((d) => ({ title: d.title, type: d.type, href: documentHref(d.campaignId, d.id) })));
    linkifyMentions(container, mentions);
    return container.innerHTML;
  }, [viewerDoc, viewerId, docs]);

  function openImages(id = viewerDoc?.id) {
    setImageTargetId(id);
    setTab("images");
    setMobile("materials");
    void refreshImages();
  }

  function exit() {
    navigate(`/campaigns/${campaignId}`, { replace: true });
  }

  // Завершить сессию: ИИ подводит итоги и создаёт следующую сессию с готовым пересказом.
  async function endAndCreateNext() {
    if (!documentId || nextBusy) return;
    rosterRequest.current?.abort();
    setNextBusy(true);
    setVoiceResult(undefined);
    try {
      if (voiceEnd) {
        const skip = skipVoice.current = new AbortController();
        const result = await voiceEnd.finish(setProgress, skip.signal);
        if (!imageScope.active) return;
        skipVoice.current = undefined;
        setProgress(undefined);
        if (!result) { setNextBusy(false); return; }
        setVoiceResult(result);
      }
      showToast("Подводим итоги сессии и готовим следующую — это может занять до минуты…");
      await waitForFields(documentId);
      if (!imageScope.active) return;
      if (conflictRef.current) { setNextBusy(false); return; }
      const next = await api.nextSession(documentId);
      await waitForFields(documentId);
      if (!imageScope.active) return;
      if (conflictRef.current) {
        setNextBusy(false);
        showToast("Следующая сессия готова. Разрешите конфликт боя перед переходом.");
        return;
      }
      showToast(`Создана «${next.title}» — итоги и пересказ готовы`);
      navigate(`/campaigns/${campaignId}/documents/${next.id}`, { replace: true });
    } catch {
      if (!imageScope.active) return;
      setProgress(undefined);
      showToast("Не удалось создать следующую сессию");
      setNextBusy(false);
    }
  }

  function changeView() {
    if (tab === "combat" || tab === "docs") setTab("scenario");
    if (mobile === "journal") setMobile("chat");
    setPlayerView(!playerView);
  }

  const pcs = docs
    .filter((d) => d.type === "pc" && d.status !== "retired" && d.status !== "deceased")
    .map((d) => ({ id: d.id, title: d.title }));
  const npcs = docs.filter((d) => d.type === "npc").map((d) => ({ id: d.id, title: d.title }));

  const savePin = async (id: string, value: boolean) => {
    const actual = docRef.current?.fields.pins;
    const before = Array.isArray(actual) ? actual : [];
    if (!docs.some((d) => d.id === id && d.id !== documentId) || before.includes(id) === value) return false;
    return patchFields({ pins: value ? [...before, id] : before.filter((entry) => entry !== id) });
  };
  const changeCombat: SaveCombat | undefined = campaign && !systemLoading && !systemError && !conflict && !nextBusy ? async (before, next) => {
    const actual = parseCombat(docRef.current?.fields.combat, system);
    if (conflictRef.current || JSON.stringify(actual) !== JSON.stringify(before)) return false;
    rosterRequest.current?.abort();
    return patchFields({ combat: next.combatants.length ? next : null });
  } : undefined;
  const { feed, tray } = useSuggestionFeed(suggestions, {
    documents: docs.filter((d) => d.id !== documentId && d.type !== "session"), system, systemId: campaign?.systemId, combat, change: changeCombat,
    pins: { ids: pins, save: savePin }, addNote: chat.addNote, openCard: openSheet, openImages: () => openImages(documentId),
    prepare: liveControl?.prepare, develop: (text) => setInsert({ id: crypto.randomUUID(), text }),
  }, liveControl?.helper, liveControl?.claimed ?? []);

  if (!doc || doc.id !== documentId || doc.campaignId !== campaignId) return <div className="play-mode"><Loading>Открываем сессию…</Loading></div>;

  const sharedTabs = { scenario: "Сценарий", docs: "Карточки", images: "Изображения" };
  function chooseTab(next: typeof tab) {
    if (next === "images" && tab !== next) openImages();
    if (next === "rules") setRulesOpened(true);
    setTab(next);
  }
  const screenAction = { label: "Экран игроков", icon: <Monitor size={16} />, onClick: playerScreen.open };
  const journal = !playerView && <GameLogPanel key={"journal-" + doc.id} messages={chat.messages} onJump={jumpToMessage}
    onToggleImportant={(id) => void chat.toggleImportant(id)} events={liveEvents} onEvents={setLiveEvents} addNote={chat.addNote} />;
  return (
    <div className="play-mode ui-page" data-mobile={mobile}>
      <header className="play-head">
        <div className="ui-line play-head-title">
          <button type="button" className="ui-button play-brand" aria-label="К обзору кампании" onClick={exit}><Logo size={28} /></button>
          <div><strong title={doc.title}>{doc.title}</strong><small>{campaign?.name}</small></div>
        </div>
        <AudioPlayer key={campaignId} campaignId={campaignId!} sessionId={documentId!} documents={docs} playerView={playerView}
          panel={voicePanel} music={music} combat={combat.combatants.length > 0} eventId={musicEvent} shownCard={playerScreen.cardId} />
        <div className="ui-line play-head-right">
          <LiveMode key={documentId} sessionId={documentId!} documents={docs} playerView={playerView}
            action={tableEvent} version={doc.updatedAt} change={changeCombat}
            suggestions={suggestions} controlRef={setLiveControl}
            musicRef={setMusic}
            finishRef={setVoiceEnd} ending={nextBusy}
            system={system} combat={combat} openCard={openSheet}
            onCombat={campaign && !systemLoading && !systemError && !conflict ? () => {
              setTab("combat");
              setMobile("materials");
            } : undefined}
            reviewCombat={() => {
              rosterRequest.current?.abort();
              setTab("combat");
              setMobile("materials");
              setReviewRequest(crypto.randomUUID());
            }}
            onHint={() => setMobile("chat")} panel={voicePanel} onEvents={setLiveEvents} addNote={chat.addNote} />
          {!narrow && <IconButton label={screenAction.label} className={playerScreen.image && !playerScreen.error ? "has-image" : ""}
            onClick={screenAction.onClick}>{screenAction.icon}</IconButton>}
          <Menu label="Меню сессии" items={[
            ...(narrow ? [screenAction] : []),
            { label: voiceEnd ? "Завершить встречу" : "Следующая сессия", icon: <ArrowRight size={16} />,
              disabled: nextBusy || !!conflict, onClick: () => setConfirmEnd(true) },
            { label: playerView ? "Показать секреты" : "Скрыть секреты от игроков",
              icon: playerView ? <Eye size={16} /> : <EyeOff size={16} />, onClick: changeView },
            { label: "Выйти из игры", icon: <LogOut size={16} />, danger: true, onClick: exit },
          ]} />
        </div>
      </header>
      {confirmEnd && <Modal title="Следующая сессия" onClose={() => setConfirmEnd(false)} footer={<>
        <Button variant="link" onClick={() => setConfirmEnd(false)}>Отмена</Button>
        <Button variant="primary" disabled={nextBusy || !!conflict} onClick={() => {
          setConfirmEnd(false);
          void endAndCreateNext();
        }}>Завершить встречу</Button>
      </>}>
        {voiceEnd && <p>Дослушаем фразу и закроем микрофоны.</p>}
        <p>ИИ подведёт итоги и создаст следующую сессию с пересказом.</p>
      </Modal>}

      {(nextBusy || voiceResult) && <div className="play-progress ui-line" role="status">
        {progress ? <Button onClick={() => skipVoice.current?.abort()}>Не ждать</Button> : nextBusy && "Готовим следующую сессию…"}
        {progress && (progress.step === "phrase" ? "Дослушиваем фразу, до 5 с…" : progress.step === "recognition"
          ? `Входы закрыты. Осталось распознать фрагментов — ${progress.remaining}` : "Входы закрыты. Завершаем анализ…")}
        {voiceResult && <>
          Запись завершена. Распознано в конце — {voiceResult.processed}, пропущено фрагментов — {voiceResult.skipped}.
          Разобрано реплик — {voiceResult.analyzed}, без анализа — {voiceResult.missed}.
          {voiceResult.reason !== "done" && <span className="live-fault">
            {voiceResult.reason === "timeout" ? "Прошло 45 с." : voiceResult.reason === "skip" ? "Ожидание прервано." : "Анализ не удался."}
            {" "}В итоги войдут только готовые события.
          </span>}
        </>}
        {!playerView && liveEvents.length > 0 && <span>Последние события — {liveEvents.slice(-3).map((e) => e.title).join(" · ")}</span>}
      </div>}

      {playerView && mobile !== "journal"
        ? <Segments label="Раздел игры" options={{ chat: "Чат", materials: "Материалы" }} value={mobile} onChange={(v) => setMobile(v)} />
        : <Segments label="Раздел игры" options={{ chat: "Чат", journal: "Журнал", materials: "Материалы" }} value={mobile} onChange={setMobile} />}
      {conflict && conflictHidden && !playerView && <div className="play-progress ui-line" role="alert">
        Бой изменился в другом окне.
        <Button onClick={() => setConflictHidden(false)}>Выбрать версию</Button>
      </div>}
      {playerScreen.error && (tab !== "images" || narrow && mobile !== "materials") && <p className="play-player-error" role="alert">{playerScreen.error}</p>}

      <div className="play-body">
        <div className="play-center">
          <GameChat
            docId={documentId!}
            campaignId={campaignId}
            chat={chat}
            events={liveEvents}
            pcs={pcs}
            npcs={npcs}
            documents={docs.map((d) => ({ id: d.id, title: d.title, type: d.type }))}
            playerView={playerView}
            currentText={pmText(doc.contentJson).trim()}
            appliedBlocks={(doc.fields?.appliedDocBlocks as string[] | undefined) ?? []}
            docUpdatedAt={(doc.fields?.contentUpdatedAt as string | undefined) ?? doc.updatedAt}
              sessionVersion={doc.updatedAt}
            onApply={applyToSession}
            onCreateEntity={createGameEntity}
            onEditEntity={requestEdit}
            onImagesChange={() => { void refreshImages(); }}
            mentions={prepared}
            onMentionClick={openSheet}
            hintHost={setVoicePanel}
            feed={feed} tray={tray} insert={insert}
          />
        </div>

        <PlaySide journal={journal}>
          <div className="play-panel" key="materials">
            {playerView && tab !== "combat"
              ? <Tabs label="Материалы" options={{ ...sharedTabs, rules: "Правила" }} value={tab} onChange={(v) => chooseTab(v)} />
              : <Tabs label="Материалы" options={{ ...sharedTabs, combat: "Бой", rules: "Правила" }} value={tab} onChange={chooseTab} />}
            {/* Сценарий, документы, бой и правила сохраняют состояние; галерея загружается при открытии. */}
            <div
              className="play-content play-scenario"
              style={{ display: tab === "scenario" ? undefined : "none" }}
              ref={contentRef}
              onClick={followMention}
            >
              {sections.length === 0 ? (
                <p className="muted">Сессия пуста — заполните её на странице документа.</p>
              ) : (
                sections.map((sec, i) => {
                  const gm = isGmOnly(sec.heading);
                  if (playerView && gm) return null;
                  return (
                    <div key={i} className={`play-section${gm ? " gm" : ""}`}>
                      {sec.heading && !playerView && (
                        <div className="play-section-bar">
                          <button type="button" className="ui-button ui-icon play-eye" onClick={() => toggleSectionVis(sec.heading!)} title={gm ? "Виден игрокам (снять пометку)" : "Пометить «только мастер»"}>
                            {gm ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                          {gm && <span className="play-section-lock">только мастер</span>}
                        </div>
                      )}
                      <div className="md" dangerouslySetInnerHTML={{ __html: contentToHtml(sec.doc) }} />
                      {i === sections.length - 1 && sceneCards.length > 0 && <div className="play-scene-cards ui-line">
                        {sceneCards.map((card) => <a key={card.id} href={documentHref(card.campaignId, card.id)}
                          className="play-link" data-doc-id={card.id} title={card.title} aria-label={"Карточка · " + card.title}>
                          <i className={"ui-dot actor-" + card.type} /><span>{card.title}</span>
                        </a>)}
                      </div>}
                    </div>
                  );
                })
              )}
            </div>

            <div className="play-viewer" style={{ display: tab === "docs" ? undefined : "none" }}>
              <div className="play-viewer-nav">
                {!playerView && viewerId && <IconButton label="Все карточки" aria-pressed={showCards} onClick={() => setShowCards(!showCards)}><LayoutList size={16} /></IconButton>}
                <button type="button" className="ui-button ui-icon" title="Назад" aria-label="Назад" disabled={view.idx <= 0} onClick={() => setView((v) => ({ ...v, idx: v.idx - 1 }))}><ArrowLeft size={15} /></button>
                <button type="button" className="ui-button ui-icon" title="Вперёд" aria-label="Вперёд" disabled={view.idx >= view.stack.length - 1} onClick={() => setView((v) => ({ ...v, idx: v.idx + 1 }))}><ArrowRight size={15} /></button>
                {viewerDoc && <div className="play-viewer-identity">
                  {viewerDoc.avatar
                    ? <ImagePreview key={`${viewerDoc.id}:${viewerDoc.avatar.id}`} images={[viewerDoc.avatar]} thumbnailSize={128} className="play-viewer-avatar" label={`Открыть аватар ${viewerDoc.title}`} />
                    : <span className="play-viewer-avatar play-viewer-avatar-placeholder"><span className="ui-dot" style={{ color: typeColor(viewerDoc.type) }} /></span>}
                  <span className="play-viewer-title" title={viewerDoc.title}>{viewerDoc.title}</span>
                </div>}
                {viewerProposed && <span className="play-viewer-title">{viewerProposed.title} <span className="play-proposed-tag">предлагается создать</span></span>}
                {viewerDoc && <button type="button" className="ui-button ui-icon play-viewer-images" aria-label={`Изображения: ${viewerDoc.title}`} title="Открыть изображения сущности" onClick={() => openImages(viewerDoc.id)}><Image size={14} /></button>}
                {viewerDoc && (
                  <button
                    type="button"
                    className={`ui-button ui-icon play-pin-btn${pins.includes(viewerDoc.id) ? " active" : ""}`}
                    onClick={() => togglePin(viewerDoc.id)}
                    title={pins.includes(viewerDoc.id) ? "Открепить" : "Закрепить под рукой"}
                    aria-label={pins.includes(viewerDoc.id) ? "Открепить" : "Закрепить"}
                  >
                    <Pin size={14} strokeWidth={1.9} />
                  </button>
                )}
              </div>
              {!playerView && pinnedDocs.length > 0 && (
                <div className="play-pins">
                  {pinnedDocs.map((d) => (
                    <span key={d.id} className={`play-pin${viewerId === d.id ? " active" : ""}`}>
                      <button type="button" className="play-pin-open" onClick={() => openDoc(d.id)} title={d.title}>
                        <i className="ui-dot" style={{ color: typeColor(d.type) }} /> <span>{d.title}</span>
                      </button>
                      <button type="button" className="play-pin-x" onClick={() => togglePin(d.id)} aria-label="Открепить">×</button>
                    </span>
                  ))}
                </div>
              )}
              <div className="play-viewer-body" ref={viewerBody} onClick={followMention}>
                {(!viewerId || showCards) && !playerView ? (
                  <CardList documents={docs.filter((d) => d.id !== doc.id && !pins.includes(d.id))} open={openSheet} />
                ) : viewerDoc ? (
                  <>
                    {!playerView && combat.combatants.some((c) => c.documentId === viewerDoc.id) &&
                      <button type="button" className="btn-ghost" onClick={() => setTab("combat")}>Вернуться в бой</button>}
                    {!playerView && <SheetSummary doc={viewerDoc} system={system} />}
                    {!playerView && tab === "docs" && (!narrow || mobile === "materials") && <CardMusic card={viewerDoc} />}
                    <div className="md" dangerouslySetInnerHTML={{ __html: viewerHtml }} />
                  </>
                ) : viewerProposed ? (
                  <div className="play-proposed">
                    <small className="ui-line"><span className="ui-dot" style={{ color: typeColor(viewerProposed.type) }} />
                      {getDocumentType(viewerProposed.type)?.label ?? viewerProposed.type}
                    </small>
                    {viewerProposed.text ? <Markdown>{viewerProposed.text}</Markdown> : <p className="muted">Описание появится после создания.</p>}
                  </div>
                ) : (
                  <p className="muted play-viewer-empty">Кликните по ссылке в сессии, чтобы открыть документ здесь.</p>
                )}
              </div>
            </div>

            {tab === "images" && <PlayImages campaignId={campaignId!} documents={docs} session={doc} initialDocumentId={imageTargetId} playerScreen={playerScreen} refreshKey={imagesRevision} onRefreshEntities={refreshImages} />}

            <div className="play-combat-wrap" style={{ display: tab === "combat" && !conflict ? undefined : "none" }}>
              {systemError || campaign === null ? <p role="alert">{systemError || "Не удалось загрузить кампанию. Обновите страницу."}</p>
                : systemLoading || !campaign ? <p className="muted">Загрузка…</p>
                : <CombatTracker
                  key={doc.id}
                  system={system}
                  openSheet={playerView ? undefined : openSheet}
                  campaignId={campaignId}
                  sessionId={doc.id}
                  combat={doc.fields?.combat}
                  reviewRequest={reviewRequest}
                  onBeginEnd={() => rosterRequest.current?.abort()}
                  onChange={(c) => {
                    if (!c && JSON.stringify(doc.fields.combat) !== JSON.stringify(docRef.current?.fields.combat)) {
                      showToast("Состав боя изменился. Проверьте его перед завершением.");
                      return;
                    }
                    if (!c || !c.combatants.length) rosterRequest.current?.abort();
                    void patchFields({ combat: c?.combatants.length ? c : null });
                  }}
                  candidates={characters}
                  onSaved={(saved) => setDocs((current) => current.map((d) => saved.find((s) => s.id === d.id) ?? d))}
                  onAiFill={aiFillCombat}
                  aiBusy={combatAiBusy || nextBusy}
                />}
            </div>

            <div className="play-content" style={{ display: tab === "rules" ? undefined : "none" }}>
              {rulesOpened && <RulesPanel campaign={campaign} />}
            </div>
          </div>
        </PlaySide>
      </div>
      {conflict && !conflictHidden && !playerView && <Modal role="alertdialog" title="Бой изменился в другом окне"
        onClose={() => { if (!resolving) setConflictHidden(true); }}
        footer={<>
          <Button autoFocus disabled={resolving} onClick={() => void resolveCombat(false)}>Взять свежие</Button>
          <Button disabled={resolving} onClick={() => void resolveCombat(true)}>Оставить мои</Button>
        </>}>
        <p>Если оставить свои значения, они заменят весь бой из другого окна.</p>
      </Modal>}
      {editDialog}
    </div>
  );
}

function PlaySide({ journal, children: materials }: { journal: ReactNode; children: ReactNode }) {
  const wide = useMediaQuery("(min-width: 1800px)");
  // Ключи сохраняют черновики при перестановке, а порядок в DOM задаёт обход по Tab.
  return <aside className="play-side">{wide ? [materials, journal] : [journal, materials]}</aside>;
}

function CardList({ documents, open }: { documents: Document[]; open: (id: string) => void }) {
  if (!documents.length) return <EmptyState>Других карточек в кампании пока нет.</EmptyState>;
  return <div className="ui-panel play-card-list">{documents.map((d) => <button key={d.id} type="button" className="ui-row" onClick={() => open(d.id)}>
    <span className="ui-dot" style={{ color: typeColor(d.type) }} />
    <span>{d.title}</span>
    <small>{getDocumentType(d.type)?.label ?? d.type}</small>
  </button>)}</div>;
}
