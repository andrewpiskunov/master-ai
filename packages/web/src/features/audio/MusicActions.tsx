import { useMemo } from "react";
import { Music2, Undo2, Volume2, X } from "lucide-react";
import { AUDIO_SCENES, matchesAtmosphere, pickAudio, stemRussian, type AudioLink, type AudioTrack, type LiveScene } from "@master-ai/shared";
import { Button, IconButton } from "../../ui/Controls.js";

type Props = {
  surroundings?: LiveScene["scene"]; details?: LiveScene["details"];
  scene?: LiveScene; text?: string; tracks: AudioTrack[]; links: AudioLink[]; sessionId: string;
  current?: AudioTrack; previous?: AudioTrack; active: string[]; plays: Map<string, number>;
  playing: boolean; blocked: boolean; error: string; reason?: string;
  unavailableVideo?: AudioTrack;
  play(track: AudioTrack): void; undo(): void; close(): void;
};

// Сопоставляем названия из фонотеки мастера с деталями описания, в том числе
// с названиями загруженных им звуков, которых нет в базовом наборе.
function soundTerms(text: string) {
  const tokens = (text.toLowerCase().match(/\p{L}+/gu) ?? []).map(stemRussian);
  return tokens.filter((word) => word.length >= 3 && !/^(?:звук|шум|фон|игр|эффект|петл|день|ноч|sound|loop)$/.test(word));
}
const related = ["молния гром гроза", "прибой море волны", "дождь ливень капли",
  "костёр огонь камин", "лес роща деревья", "толпа горожане", "болото топь трясина"].map(soundTerms);
const ambience: Record<string, string> = {
  rain: "дождь", storm: "гроза ветер", snow: "метель ветер", night: "сверчки",
  forest: "лес птицы", swamp: "болото", dungeon: "пещера", fire: "пожар огонь",
  campfire: "костёр", festival: "толпа", market: "толпа", port: "волны чайки",
  sailing: "волны море", river: "река", temple: "колокол", prison: "цепи",
};

function heardTerms(text: string) {
  const words = new Set<string>();
  for (const part of text.toLowerCase().match(/[^.!?;\n]+[.!?;]?/g) ?? []) {
    if (part.endsWith("?") || /(?:^|\s)(?:не|нет|если|вчера|возможно|якобы)(?:\s|$)/.test(part)) continue;
    if (/(?:^|\s)(?:законч|прекрат|утих|стихл|кончил|рассеял|смолк)/.test(part)) continue;
    for (const token of soundTerms(part)) words.add(token);
  }
  for (const group of related) if (group.some((w) => words.has(w))) for (const w of group) words.add(w);
  return words;
}

export function MusicActions({ scene, surroundings, details, text, tracks, links, sessionId, current, previous, active, plays,
  playing, blocked, error, unavailableVideo, reason, play, undo, close }: Props) {
  const options = useMemo(() => {
    const situation = scene?.lastSignal?.key ?? scene?.details?.activity ?? scene?.details?.focus;
    const pinned = new Set(links.filter((l) => l.relation === "pinned" &&
      (l.documentId === sessionId || (l.documentId && scene?.documents.includes(l.documentId)))).map((l) => l.trackId));
    const fits = (t: AudioTrack) => scene && (pinned.has(t.id) || (scene.scene && t.tags.scenes.includes(scene.scene))
      || t.tags.moods.some((m) => scene.moods.includes(m)));
    const matching = tracks.filter((t) => t.id !== current?.id && fits(t));
    const songs = !scene ? [] : pickAudio({ scene: scene.scene ?? undefined, moods: scene.moods, energy: scene.energy ?? undefined,
      documents: [...scene.documents, sessionId], situation }, matching, links);
    const rank = (t: AudioTrack) => Math.min(5, plays.get(t.id) ?? 0);
    const music = songs.filter(({ track }) => scene && matchesAtmosphere(track, scene.scene, scene.moods, situation))
      .sort((a, b) => b.score + rank(b.track) - a.score - rank(a.track)).slice(0, 3).map((p) => p.track);
    const context = details ?? scene?.details;
    const sound = [context?.focus, context?.site, context?.time, context?.weather, context?.activity]
      .map((key) => key && ambience[key]).filter(Boolean).join(" ");
    const heard = heardTerms((text ?? "") + ". " + sound);
    const sounds = tracks.flatMap((track) => {
      if (track.kind === "music" || track.source === "youtube") return [];
      const direct = heard.size && soundTerms(track.title).some((term) => heard.has(term));
      const theme = scene && pinned.has(track.id);
      // Начало схватки меняет музыку, но оставляет естественный фон места.
      // Прежние разовые эффекты к бою не относятся.
      const location = track.kind === "ambient" && scene?.scene === "combat" ? surroundings : scene?.scene;
      // Общий тег «Исследование» мало говорит о месте. Сугубо местные
      // фоны предлагаем по упоминанию среды или по привязанной карточке.
      const place = (location && track.tags.scenes.includes(location) &&
        (track.kind === "effect" || !["travel", "exploration", "rest"].includes(location))) ||
        (scene?.scene === "combat" && track.tags.scenes.includes("combat"));
      if (!direct && !theme && !place) return [];
      return [{ track, score: (direct ? 20 : 0) + (theme ? 10 : 0) + rank(track) }];
    }).sort((a, b) => b.score - a.score).slice(0, 4).map((item) => item.track);
    return { music, sounds };
  }, [tracks, current, links, sessionId, scene, surroundings, text, plays, details]);

  if (!scene && !options.sounds.length) return null;
  return <section className="table-actions ui-panel" aria-label={scene ? "Музыка сцены" : "Звуки сцены"}>
    <div className="ui-between">
      {scene ? <strong className="ui-line" role="status"><Music2 size={16} />
        {blocked ? "Музыка ждёт запуска" : !current ? "Музыка остановлена" : !playing ? "На паузе" :
          previous && previous.id !== current.id ? "Музыка сменилась" : "Музыка"}
        {current && " · " + current.title}
      </strong> : <strong className="ui-line"><Volume2 size={16} />Звуки сцены</strong>}
      <IconButton label="Скрыть управление сценой" onClick={close}><X size={15} /></IconButton>
    </div>
    {scene && <div className="live-row">
      <small title={reason}>{reason?.startsWith("по сцене: ") ? reason.slice(10) :
        [scene.scene && AUDIO_SCENES[scene.scene], reason].filter(Boolean).join(" · ")}</small>
      {blocked && current && <Button onClick={() => play(current)}>Включить</Button>}
      {previous && previous.id !== current?.id && <Button variant="link" onClick={undo} title={previous.title}>
        <Undo2 size={14} />Вернуть «{previous.title}»</Button>}
    </div>}
    {!!options.music.length && <div className="live-row"><small>Другие треки</small>
      {options.music.map((t) => <Button key={t.id} title={t.title} onClick={() => play(t)}>{t.title}</Button>)}
    </div>}
    {!!options.sounds.length && <div className="live-row">{scene && <small>Звуки</small>}
      {options.sounds.map((t) => <Button key={t.id} title={t.title} aria-pressed={t.kind === "ambient" ? active.includes(t.id) : undefined}
        onClick={() => play(t)}><Volume2 size={14} />{t.title.replace(/\s+\(.*\)$/, "")}</Button>)}
    </div>}
    {error && <small role="alert">{error}</small>}
    {unavailableVideo?.externalId && <small><a target="_blank" rel="noopener noreferrer"
      href={"https://www.youtube.com/watch?v=" + unavailableVideo.externalId}>Открыть «{unavailableVideo.title}» на YouTube</a></small>}
  </section>;
}
