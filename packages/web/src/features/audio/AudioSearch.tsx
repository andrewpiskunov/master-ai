import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { searchAudio, type AudioSearchHit, type AudioTrack } from "@master-ai/shared";
import { SearchField } from "../../ui/Controls.js";
import { audioApi } from "../../api/audio.js";

type Options = { campaignId?: string; active?: boolean; hint?: string; aliases?: Map<string, string> };
const cache = new Map<string, Promise<AudioSearchHit[]>>();

export function useAudioSearch(tracks: AudioTrack[], { campaignId, active = true, hint, aliases }: Options = {}) {
  const [text, setText] = useState("");
  const query = active ? text.trim() : "";
  const description = active ? query || hint : "";
  const [answer, setAnswer] = useState<{ key: string; hits?: AudioSearchHit[] }>();
  const local = useMemo(() => description ? searchAudio(tracks, description, aliases) : null, [tracks, description, aliases]);
  // Метки и названия тоже меняют состав кандидатов. При вводе пересчитываем только запрос.
  const library = useMemo(() => tracks.map((t) => t.id + ":" + t.updatedAt).sort().join(","), [tracks]);
  const key = query && local && !local.exactCount && tracks.length ? JSON.stringify([campaignId, query.toLowerCase(), library]) : "";
  const timer = useRef<ReturnType<typeof setTimeout>>();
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
    setAnswer({ key });
    const hits = await pending.catch(() => []);
    if (!hits.length) cache.delete(key);
    setAnswer((last) => last?.key === key ? { key, hits } : last);
  }, [key, query, campaignId, local]);

  useEffect(() => {
    if (!key || answer?.key === key) return;
    if (cache.has(key)) { void refine(); return; }
    if (local?.understood) return;
    timer.current = setTimeout(refine, 1000);
    return () => clearTimeout(timer.current);
  }, [key, local, refine, answer?.key]);

  const activeAnswer = answer?.key === key ? answer : undefined;
  const hits = activeAnswer?.hits;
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
    const suggestedCount = !query ? rows.filter((row) => row.score > 0 || row.exact).length : 0;
    return { items, reasons, suggestedCount, heading, headingId: items[exact]?.id };
  }, [tracks, query, local, hits]);

  let status = "";
  if (key && !activeAnswer) status = "Enter — подобрать точнее с ИИ";
  else if (activeAnswer && !hits) status = "Подбираю точнее с ИИ…";
  else if (hits?.length === 0) status = "Показаны похожие по меткам";
  return { ...result, text, setText, refine, status };
}

export type Search = ReturnType<typeof useAudioSearch>;

export function AudioSearch({ search, label = "Поиск трека", autoFocus, library, onChange }: {
  search: Search; label?: string; autoFocus?: boolean; library?: boolean; onChange?: () => void;
}) {
  const statusId = useId();
  return <div className="ui-col audio-search">
    <SearchField label={label} autoFocus={autoFocus} maxLength={500}
      placeholder={library ? "Название или описание сцены, например „пьяный бой в таверне“" : "Название или описание сцены"}
      aria-describedby={search.status ? statusId : undefined}
      value={search.text} onChange={(value) => { search.setText(value); onChange?.(); }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void search.refine(); }
      }} />
    {search.status && <small id={statusId} role="status">{search.status}</small>}
  </div>;
}

export function SearchHeading({ search, id }: { search: Search; id: string }) {
  return search.headingId === id ? <strong className="audio-search-heading">{search.heading}</strong> : null;
}
