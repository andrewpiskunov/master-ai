import { useEffect, useState } from "react";
import { getDocumentType, type AudioTrack, type Campaign, type Document } from "@master-ai/shared";
import { Button, ErrorMessage, Loading, Row } from "../../ui/Controls.js";
import { Select } from "../../ui/Select.js";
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

  return <section className="ui-stack">
    <h2>Где звучит</h2>
    {!links && !error && <Loading>Загружаем связи…</Loading>}
    {links && <div className="ui-panel">
      {(["Карточки", "Кампании"] as const).map((group) => {
        const items = links.filter((l) => !!l.documentId === (group === "Карточки"));
        return <Row key={group} className="track-links">
          <span>{group}</span>
          <div className="ui-stack">
            {!items.length && <small>Нет привязок</small>}
            {items.map((link) => {
              const campaign = campaigns.find((c) => c.id === link.campaignId)?.name ?? "Кампания";
              const path = `/campaigns/${link.campaignId}`;
              return <div key={link.id} className="ui-col">
                <a href={link.documentId ? path + "/documents/" + link.documentId : path}>
                  {campaign}{link.title && " · " + link.title}
                </a>
                {link.relation === "excluded" && <small>Исключён из подбора</small>}
                <Button variant="link" disabled={busy} onClick={() => void toggle(link)}>
                  {link.relation === "excluded" ? "Вернуть в подбор" : "Открепить"}
                </Button>
              </div>;
            })}
          </div>
        </Row>;
      })}
    </div>}
    {!!campaigns.length && <div className="audio-link-actions">
      <Select ariaLabel="Кампания для музыки" value={campaignId} disabled={busy}
        onChange={(v) => { setCampaignId(v); setDocumentId(""); }}
        options={[{ value: "", label: "Выберите кампанию" }, ...campaigns.map((c) => ({ value: c.id, label: c.name }))]} />
      {campaignId && track.kind === "music" && <Select ariaLabel="Карточка для музыки" value={documentId}
        disabled={busy} onChange={setDocumentId} options={[{ value: "", label: "Вся кампания" },
          ...cards.map((d) => ({ value: d.id, label: d.title + " · " + getDocumentType(d.type)?.label }))]} />}
      <Button disabled={busy || !links || !campaignId || excluded || assigned || (!!documentId && !card)}
        onClick={() => void toggle(undefined, card)}>Закрепить</Button>
    </div>}
    <small>Связи сохраняются сразу.</small>
    {error && <ErrorMessage>{error}</ErrorMessage>}
  </section>;
}

export function TrackSource({ track }: { track: AudioTrack }) {
  const url = track.sourceUrl || (track.source === "youtube" && track.externalId ? "https://youtu.be/" + track.externalId : null);
  return <div className="ui-col">
    <strong>{{ file: "С компьютера", bundle: "Комплект", youtube: "YouTube" }[track.source]}</strong>
    <small>{track.attribution || "Лицензия не указана"}</small>
    {url && <a href={url} target="_blank" rel="noopener noreferrer">Источник</a>}
  </div>;
}
