import { useEffect, useMemo, useState } from "react";
import type { AudioLink, AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { audioError } from "./track-info.js";

export function supportsTheme(type: string) {
  return ["pc", "npc", "location", "scene"].includes(type);
}

type Change = { campaignId: string; removed?: string; added?: AudioLink };
const listeners = new Set<(change: Change) => void>();
const channel = "master-ai:audio-links";
const tab = Math.random().toString(36);

export async function changeLink(campaignId: string, trackId: string, relation: AudioLink["relation"],
  documentId: string | null, existing?: AudioLink) {
  const change: Change = { campaignId, removed: existing?.id };
  if (existing?.relation === relation) await audioApi.unlink(campaignId, existing.id);
  else change.added = await audioApi.link(campaignId, trackId, relation, documentId);
  for (const listener of listeners) listener(change);
  // Соседним вкладкам достаточно знать, какую кампанию перечитать.
  try {
    const updates = new BroadcastChannel(channel);
    updates.postMessage({ campaignId, tab });
    updates.close();
  } catch { /* В старых браузерах обновляем при возврате в окно. */ }
  return change.added;
}

export function useAudioLibrary(campaignId: string) {
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [links, setLinks] = useState<AudioLink[]>([]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let revision = 0;
    let loaded = false;
    let tracksById = new Set<string>();
    function refresh() {
      loaded = false;
      const current = ++revision;
      Promise.all([audioApi.list(), audioApi.links(campaignId)]).then(([list, assigned]) => {
        if (revision !== current) return;
        loaded = true;
        tracksById = new Set((list ?? []).map((t) => t.id));
        setTracks(list ?? []);
        setLinks(assigned ?? []);
        setReady(true);
        setError("");
      }).catch((e) => { if (revision === current) setError(audioError(e)); });
    }
    const receive = ({ campaignId: id, removed, added }: Change) => {
      if (campaignId !== id) return;
      if (!loaded || (added && !tracksById.has(added.trackId))) return refresh();
      revision++;
      setLinks((prev) => {
        const rest = prev.filter((link) => link.id !== removed && !(added &&
          link.trackId === added.trackId && link.documentId === added.documentId));
        return added ? [...rest, added] : rest;
      });
    };
    setReady(false);
    refresh();
    listeners.add(receive);
    let updates: BroadcastChannel | undefined;
    try {
      updates = new BroadcastChannel(channel);
      updates.onmessage = ({ data }) => { if (data?.campaignId === campaignId && data.tab !== tab) refresh(); };
    } catch { window.addEventListener("focus", refresh); }
    return () => {
      revision++;
      listeners.delete(receive);
      updates?.close();
      window.removeEventListener("focus", refresh);
    };
  }, [campaignId]);

  const visible = useMemo(() => {
    const excluded = new Set(links.filter((l) => l.relation === "excluded").map((l) => l.trackId));
    return tracks.filter((t) => !excluded.has(t.id));
  }, [tracks, links]);

  return { tracks, links, visible, error, ready };
}
