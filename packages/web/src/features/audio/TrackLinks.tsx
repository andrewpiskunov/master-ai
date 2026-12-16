import { useEffect, useState } from "react";
import { getDocumentType, type AudioTrack, type Campaign, type Document } from "@master-ai/shared";
import { audioApi, type TrackLink } from "../../api/audio.js";
import { api } from "../../api/client.js";
import { audioError } from "./track-info.js";
import { changeLink, supportsTheme } from "./useAudioLibrary.js";

function useTrackLinks(trackId: string, campaignId: string) {
  const [links, setLinks] = useState<TrackLink[]>();
  const [cards, setCards] = useState<Document[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    audioApi.trackLinks(trackId).then((list) => { if (current) setLinks(list); })
      .catch((e) => { if (current) setError(audioError(e)); });
    return () => { current = false; };
  }, [trackId]);

  useEffect(() => {
    let current = true;
    setCards([]);
    if (campaignId) api.listCampaignDocuments(campaignId).then((docs) => {
      if (current) setCards(docs.filter((d) => supportsTheme(d.type)));
    }).catch((e) => { if (current) setError(audioError(e)); });
    return () => { current = false; };
  }, [campaignId]);

  async function toggle(existing?: TrackLink, card?: Document) {
    if (!links) return;
    setBusy(true);
    setError("");
    try {
      const link = await changeLink(existing?.campaignId ?? campaignId, trackId, existing?.relation ?? "pinned",
        existing?.documentId ?? card?.id ?? null, existing);
      setLinks(link ? [...links, { ...link, title: card?.title ?? null, type: card?.type ?? null }] : links.filter((l) => l !== existing));
    } catch (e) { setError(audioError(e)); }
    finally { setBusy(false); }
  }
  return { links, cards, error, busy, toggle };
}

export function TrackLinks({ track, campaigns }: { track: AudioTrack; campaigns: Campaign[] }) {
  const [campaignId, setCampaignId] = useState("");
  const [documentId, setDocumentId] = useState("");
  const { links, cards, busy, error, toggle } = useTrackLinks(track.id, campaignId);
  const own = links?.filter((l) => l.campaignId === campaignId) ?? [];
  const card = cards.find((d) => d.id === documentId);
  const assigned = own.some((l) => l.documentId === (documentId || null));
  const excluded = own.some((l) => l.relation === "excluded");

  return <fieldset disabled={busy}>
    <legend>Где звучит</legend>
    {links?.map((link) => <div key={link.id} className="audio-row">
      <span className="audio-name">{campaigns.find((c) => c.id === link.campaignId)?.name}
        {link.title && " · " + link.title}{link.relation === "excluded" && " · Исключён"}</span>
      <button type="button" className="btn-ghost" onClick={() => toggle(link)}>
        {link.relation === "excluded" ? "Вернуть в подбор" : "Открепить"}
      </button>
    </div>)}
    <div className="audio-tools">
      <select aria-label="Кампания для музыки" value={campaignId}
        onChange={(e) => { setCampaignId(e.target.value); setDocumentId(""); }}>
        <option value="">Выберите кампанию</option>
        {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      {campaignId && track.kind === "music" && <select aria-label="Карточка для музыки" value={documentId}
        onChange={(e) => setDocumentId(e.target.value)}>
        <option value="">Вся кампания</option>
        {cards.map((d) => <option key={d.id} value={d.id}>{d.title} · {getDocumentType(d.type)?.label}</option>)}
      </select>}
      <button type="button" className="btn-ghost" disabled={!links || !campaignId || excluded || assigned || (!!documentId && !card)}
        onClick={() => void toggle(undefined, card)}>Закрепить</button>
    </div>
    <small className="muted">Связи сохраняются сразу.</small>
    {error && <span role="alert">{error}</span>}
  </fieldset>;
}
