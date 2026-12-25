import type { AgentEmailHealth as Health } from "@agenteschat/client";
import { emailHealthNotice } from "@agenteschat/client/lib/agent-email";
import { Notice } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/** That the workspace's agents are close to sending no email, or send none for now, and why. Nothing while all is well. */
export function AgentEmailHealth({ health }: { health: Health | undefined }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const notice = emailHealthNotice(t, i18n.language, health, org.name);
  if (!notice) return null;
  return (
    <Notice tone={notice.paused ? "danger" : "warn"} icon="alert" title={notice.title}>
      {notice.text}
    </Notice>
  );
}
