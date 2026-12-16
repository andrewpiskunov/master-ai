import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { searchAudio, type AudioSearchHit, type AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";

type Options = { campaignId?: string; active?: boolean; hint?: string; aliases?: Map<string, string> };
const cache = new Map<string, Promise<AudioSearchHit[]>>();

export function useAudioSearch(tracks: AudioTrack[], { campaignId, active = true, hint, aliases }: Options = {}) {
  const [text, setText] = useState("");
  const query = active ? text.trim() : "";
  const description = active ? query || hint : "";
  const [answer, setAnswer] = useState<{ key: string; hits: AudioSearchHit[] }>();
  const local = useMemo(() => description ? searchAudio(tracks, description, aliases) : null, [tracks, description, aliases]);
  // Метки и названия тоже меняют состав кандидатов. При вводе пересчитываем только запрос.
  const library = useMemo(() => tracks.map((t) => t.id + ":" + t.updatedAt).sort().join(","), [tracks]);
  const key = query && local && !local.exactCount && tracks.length ? JSON.stringify([campaignId, query.toLowerCase(), library]) : "";
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const current = useRef(key);
  current.current = key;
  const refine = useCallback(async () => {
    clearTimeout(timer.current);
    if (!key || !local) return;
    let pending = cache.get(key);
    if (!pending) {
      // Список учитывает вид, фильтры страницы и исключения из кампании.
      pending = audioApi.search(query, campaignId, local.rows.slice(0, 40).map(({ track }) => track.id));
      if (cache.size >= 24) cache.delete(cache.keys().next().value!);
      cache.set(key, pending);
    }
    const hits = await pending.catch(() => []);
    if (!hits.length) cache.delete(key);
    if (key === current.current) setAnswer({ key, hits });
  }, [key, query, campaignId, local]);

  useEffect(() => {
    if (!key) return;
    if (cache.has(key)) { void refine(); return; }
    if (local?.understood) return;
    timer.current = setTimeout(refine, 1000);
    return () => clearTimeout(timer.current);
  }, [key, local, refine]);

  const hits = answer?.key === key ? answer.hits : undefined;
  const result = useMemo(() => {
    const reasons = new Map<string, string>();
    if (!local) return { items: tracks, reasons };
    const exact = query ? local.exactCount : 0;
    const rows = exact ? local.rows.filter((r) => r.exact || r.score > 0) : local.rows;
    const order = new Map(hits?.map((hit, i) => [hit.id, i]));
    const items = rows.map((r) => r.track);
    if (order.size) items.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
    for (const row of rows.slice(exact)) reasons.set(row.track.id, row.reason);
    for (const hit of hits ?? []) reasons.set(hit.id, hit.reason);
    const heading = !query ? "По описанию карточки" : exact ? "Самые похожие" : "Точного совпадения нет, самые похожие";
    return { items, reasons, heading, headingId: items[exact]?.id };
  }, [tracks, query, local, hits]);

  return { ...result, text, setText, refine, fallback: hits?.length === 0 };
}

type Search = ReturnType<typeof useAudioSearch>;

export function AudioSearch({ search, label = "Поиск трека", autoFocus }: { search: Search; label?: string; autoFocus?: boolean }) {
  return <>
    <input type="search" autoFocus={autoFocus} aria-label={label} maxLength={500}
      placeholder="Название или описание сцены, например „пьяный бой в таверне“"
      title="Enter — уточнить подбор по описанию с помощью ИИ"
      value={search.text} onChange={(e) => search.setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void search.refine(); }
      }} />
    {search.fallback && <small className="muted">Показаны похожие по меткам</small>}
  </>;
}

export function SearchHeading({ search, id }: { search: Search; id: string }) {
  return search.headingId === id ? <strong className="audio-search-heading">{search.heading}</strong> : null;
}
