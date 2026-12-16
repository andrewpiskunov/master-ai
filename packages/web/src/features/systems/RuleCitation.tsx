import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useParams } from "react-router-dom";
import type { SystemRule } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { Markdown } from "../../ui/Markdown.js";
import { Modal } from "../../ui/Modal.js";
import "./systems.css";

export function RuleCitation({ prefix, children }: { prefix: string; children: ReactNode }) {
  const { campaignId } = useParams();
  if (!campaignId) return <>{children}</>;
  return <CampaignRule key={campaignId} campaignId={campaignId} prefix={prefix}>{children}</CampaignRule>;
}

function CampaignRule({ campaignId, prefix, children }: { campaignId: string; prefix: string; children: ReactNode }) {
  const [available, setAvailable] = useState(false);
  const [rule, setRule] = useState<SystemRule>();
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    let active = true;
    systemsApi.hasCitation(campaignId, prefix).then((ok) => { if (active) setAvailable(ok); }).catch(() => {});
    return () => { active = false; };
  }, [campaignId, prefix]);
  if (!available) return <>{children}</>;

  function close() {
    setRule(undefined);
    link.current?.focus();
  }
  return <>
    <a ref={link} href={`#rule-${prefix}`} aria-haspopup="dialog" onClick={(event) => {
      event.preventDefault();
      systemsApi.citation(campaignId, prefix).then(setRule).catch(() => setAvailable(false));
    }}>{children}</a>
    {rule && createPortal(<Modal title={rule.path.join(" → ")} onClose={close} className="system-modal rule-citation">
      <p className="muted">{rule.bookTitle ?? "Комплект системы"}{rule.page !== null && ` · стр. ${rule.page}`}</p>
      <Markdown textOnly>{rule.text}</Markdown>
      <div className="modal-actions"><button autoFocus onClick={close}>Закрыть</button></div>
    </Modal>, document.body)}
  </>;
}
