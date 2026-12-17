import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Suggestion, SuggestionAccept, SuggestionStatus } from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { liveApi } from "../../api/live.js";

export const isOpen = ({ status }: Suggestion) => status === "new" || status === "later";

// Список предложений хранит сервер. Страница перечитывает его после фразы, ответа ИИ и записи в журнал.
// changed получает предложение, решённое или дорисованное после открытия страницы.
export function useSuggestions(sessionId: string, changed: (item: Suggestion, before?: Suggestion) => void) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string[]>([]);
  // Отклонённое остаётся на месте до перезагрузки, чтобы случайный отказ можно было вернуть.
  const [touched, setTouched] = useState<string[]>([]);
  const [waiting, setWaiting] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const known = useRef<Map<string, Suggestion>>();
  const notify = useRef(changed);
  notify.current = changed;
  // held — предложения, к которым мастер уже прикоснулся. again — список нужно перечитать после решения.
  const scope = useRef({ request: 0, change: 0, again: false, sending: new Set<string>(), held: new Set<string>() });

  const show = useCallback((next: Suggestion[]) => {
    const before = known.current;
    known.current = new Map(next.map((item) => [item.id, item]));
    setItems(next);
    setLoaded(true);
    if (before) for (const item of next) {
      const old = before.get(item.id);
      if (old?.status !== item.status || old?.result.image?.state !== item.result.image?.state) notify.current(item, old);
    }
  }, []);

  const refresh = useCallback(async () => {
    const current = scope.current;
    const request = ++current.request;
    const { change } = current;
    try {
      const list = await liveApi.suggestions(sessionId);
      if (scope.current !== current || request !== current.request) return;
      // Пока шёл ответ, мастер принял решение. Старый список вернул бы карточку на место.
      if (current.sending.size) current.again = true;
      else if (change !== current.change) void refresh();
      else show(list);
    } catch { /* Список обновится со следующим событием. Игре это не мешает. */ }
  }, [sessionId, show]);

  useEffect(() => {
    scope.current = { request: 0, change: 0, again: false, sending: new Set(), held: new Set() };
    known.current = undefined;
    setItems([]);
    setErrors({});
    setBusy([]);
    setTouched([]);
    setWaiting(undefined);
    setLoaded(false);
    void refresh();
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      scope.current = { ...scope.current };
    };
  }, [sessionId, refresh]);

  const drawing = items.some((item) => item.result.image?.state === "running");
  useEffect(() => {
    if (!drawing) return;
    const timer = setInterval(() => void refresh(), 1500);
    return () => clearInterval(timer);
  }, [drawing, refresh]);

  const run = useCallback(async (id: string, call: () => Promise<Suggestion>, quiet = false) => {
    const current = scope.current;
    if (current.sending.has(id)) return;
    current.sending.add(id);
    current.held.add(id);
    setBusy([...current.sending]);
    setErrors(({ [id]: _, ...rest }) => rest);
    try {
      const saved = await call();
      if (scope.current !== current) return;
      current.change++;
      setTouched((prev) => prev.includes(id) ? prev : [...prev, id]);
      const list = [...known.current?.values() ?? []];
      show(list.some((item) => item.id === id) ? list.map((item) => item.id === id ? saved : item) : [...list, saved]);
      return saved;
    } catch (error) {
      if (scope.current !== current) return;
      current.change++;
      if (!quiet) setErrors((prev) => ({ ...prev, [id]: error instanceof ApiError ? error.message : "Нет связи с приложением. Повторите." }));
    } finally {
      if (scope.current === current) {
        current.sending.delete(id);
        setBusy([...current.sending]);
        if (current.again && !current.sending.size) {
          current.again = false;
          void refresh();
        }
      }
    }
  }, [show, refresh]);

  return useMemo(() => ({
    items, loaded, errors, busy, touched, refresh,
    // Картинка, которая начнёт рисоваться сама, когда мастер договорит.
    waiting, setWaiting,
    held: (id: string) => scope.current.held.has(id),
    hold: (id: string) => {
      scope.current.held.add(id);
      setWaiting((prev) => prev === id ? undefined : prev);
    },
    decide: (id: string, status: SuggestionStatus) => run(id, () => liveApi.decide(sessionId, id, status)),
    accept: (id: string, input?: SuggestionAccept) => run(id, () => liveApi.accept(sessionId, id, input), input?.automatic),
    stop: (id: string) => run(id, () => liveApi.stopImage(sessionId, id)),
  }), [items, loaded, errors, busy, touched, waiting, refresh, run, sessionId]);
}

export type Suggestions = ReturnType<typeof useSuggestions>;
