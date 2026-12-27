import { useUpdateAgent } from "@agenteschat/client";
import { approvalsLevelLine, shownApprovalsLevel } from "@agenteschat/client/lib/approvals-level";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { SettingRow } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GlyphTile } from "@/components/AccessLevels";
import { ApprovalsLevelDialog } from "@/components/ApprovalsLevelDialog";
import { useOrg } from "@/components/org-context";
import { useAgentEdit } from "./context";

/**
 * Aplicativos → Aprovações (ADR 0173): how much the agent asks before acting, the choice as the row's value, "· do
 * workspace" after it while it has no choice of its own. Whoever manages the agent (`managesAgent`) opens the three
 * choices from it. A choice saves at once, outside the page's save bar, and closes the dialog. Anyone else reads it.
 */
export function ApprovalsLevelRow() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const update = useUpdateAgent(org.id, agent.id);
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingRow
        id="agent-approvals-level"
        mark={<GlyphTile icon="shield" />}
        title={t("approvalsLevel.title")}
        value={approvalsLevelLine(t, agent, update)}
        onOpen={managesAgent(agent) ? () => setOpen(true) : undefined}
      />
      <ApprovalsLevelDialog
        open={open}
        onOpenChange={setOpen}
        agentName={agent.name}
        value={shownApprovalsLevel(agent, update)}
        saving={update.isPending}
        onChoose={(next) => {
          // The agent shows its level at once; a refusal puts it back.
          update.mutate({ approvalsLevel: next });
          setOpen(false);
        }}
      />
    </>
  );
}
