import { memo } from "react";
import { Link } from "react-router-dom";
import type { Campaign } from "@master-ai/shared";
import { SystemView } from "./SystemView.js";
import "./systems.css";

// Вкладка «Правила» в режиме игры.
export const RulesPanel = memo(function RulesPanel({ campaign }: { campaign?: Campaign | null }) {
  if (campaign === undefined) return <p role="status">Загружаем настройки кампании…</p>;
  if (!campaign) return <p role="alert">Не удалось загрузить кампанию. Обновите страницу.</p>;
  if (!campaign.systemId) return (
    <p className="muted">
      Система не выбрана. <Link to={`/campaigns/${campaign.id}/manage`}>Выбрать в управлении кампанией</Link>
    </p>
  );
  return <SystemView key={campaign.systemId} id={campaign.systemId} play />;
});
