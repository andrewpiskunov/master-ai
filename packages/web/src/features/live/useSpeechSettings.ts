import { useCallback, useEffect, useRef, useState } from "react";
import type { SpeechSettingsView } from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { speechApi } from "../../api/speech.js";

export function useSpeechSettings() {
  const [view, setView] = useState<SpeechSettingsView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);

  const reload = useCallback(async () => {
    const current = ++revision.current;
    try {
      const data = await speechApi.get();
      if (revision.current === current) {
        setView(data);
        setError("");
      }
    } catch {
      if (revision.current === current) setError("Не удалось загрузить настройки речи.");
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => { revision.current++; };
  }, [reload]);

  useEffect(() => {
    if (!view?.progress || busy || error) return;
    const timer = setTimeout(reload, 500);
    return () => clearTimeout(timer);
  }, [view, busy, error, reload]);

  async function change(action: () => Promise<SpeechSettingsView>, signal?: AbortSignal) {
    ++revision.current;
    setBusy(true);
    setError("");
    try {
      const data = await action();
      setView(data);
      return true;
    } catch (reason) {
      if (signal?.aborted) void reload();
      else setError(reason instanceof ApiError ? reason.message : "Нет связи с приложением. Повторите попытку.");
      return false;
    } finally { setBusy(false); }
  }

  return { view, busy, ready: !!view?.fingerprint && !busy, error, setError, reload, change };
}

export type SpeechForm = ReturnType<typeof useSpeechSettings>;
