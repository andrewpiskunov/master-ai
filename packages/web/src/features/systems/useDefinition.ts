import { useEffect, useState } from "react";
import type { ActiveSystem } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";

export function useDefinition(id?: string | null) {
  const [loaded, setLoaded] = useState<ActiveSystem>();
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    let current = true;
    setLoaded(undefined);
    setFailed(undefined);
    if (id) systemsApi.definition(id).then((definition) => {
      if (current) setLoaded({ id, definition });
    }).catch(() => { if (current) setFailed(id); });
    return () => { current = false; };
  }, [id]);
  const system = loaded?.id === id ? loaded : undefined;
  const error = id && failed === id ? "Не удалось загрузить систему. Обновите страницу или проверьте настройки кампании." : "";
  return { system, error, loading: !!id && !system && !error };
}
