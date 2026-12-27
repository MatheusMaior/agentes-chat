import {
  type Agent,
  type AgentEmailInput,
  type AgentEmailWriters,
  useAgentEmailMutations,
  useAgentEmailSettings,
  useUpdateAgent,
} from "@agenteschat/client";
import { emailAudienceLine } from "@agenteschat/client/lib/agent-email";
import { shownApprovalsLevel } from "@agenteschat/client/lib/approvals-level";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Locked,
  Select,
  SettingNote,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AddressList } from "@/components/AddressList";
import { ApprovalsLevelDialog } from "@/components/ApprovalsLevelDialog";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

const WRITERS: AgentEmailWriters[] = ["anyone", "team", "list"];

/** The agent's email: on or off, who may write to it, and what it does by itself. Each change saves at once. */
export function AgentEmailDialog({
  agent,
  open,
  onOpenChange,
}: {
  agent: Agent;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const settings = useAgentEmailSettings(org.id, agent.id, open);
  const { update } = useAgentEmailMutations(org.id);
  const level = useUpdateAgent(org.id, agent.id);
  const [asks, setAsks] = useState(false);
  const g = agentGrammar(agent.name);
  const s = settings.data;
  // What was chosen shows while it saves; refused, what is saved is back.
  const shown = s && { ...s, ...(update.isPending ? update.variables : {}) };
  const save = (input: AgentEmailInput) => update.mutate({ agentId: agent.id, ...input });
  const asked = shownApprovalsLevel(agent, level);
  return (
    <>
      <Dialog
        open={open && !asks}
        onOpenChange={onOpenChange}
        title={t("agentEmail.dialog.title", g)}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          {settings.isError && !s ? (
            <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
          ) : !shown ? (
            <LoadingList count={2} avatar={false} />
          ) : (
            <Locked when={update.isPending}>
              <SettingRows dialog>
                <SettingRow
                  title={t("agentEmail.dialog.address")}
                  status={
                    shown.enabled && s?.state === "creating"
                      ? t("agentEmail.creating.text")
                      : shown.enabled && s?.state === "failed"
                        ? t("agentEmail.failed.text")
                        : (shown.address ?? undefined)
                  }
                >
                  {shown.enabled && s?.state === "failed" && (
                    <Button size="sm" onClick={() => save({ enabled: true })}>
                      {t("common.retry")}
                    </Button>
                  )}
                  <Switch
                    checked={shown.enabled}
                    aria-label={t("agentEmail.dialog.address")}
                    onCheckedChange={(enabled) => save({ enabled })}
                  />
                </SettingRow>
                <SettingRow
                  title={t("agentEmail.dialog.who")}
                  hint={t("agentEmail.dialog.whoHelp", g)}
                  status={
                    emailAudienceLine(t, agent, shown, (id) => dir.memberById.get(id)?.name, dir.roleName) || undefined
                  }
                  under={
                    shown.writers === "list" ? (
                      <AddressList
                        id="agent-email-writers"
                        label={t("agentEmail.dialog.listLabel")}
                        values={shown.writerRules}
                        disabled={update.isPending}
                        onChange={(writerRules) => save({ writerRules })}
                      />
                    ) : undefined
                  }
                >
                  <Select
                    size="sm"
                    aria-label={t("agentEmail.dialog.who")}
                    value={shown.writers}
                    onValueChange={(writers) => save({ writers })}
                    options={WRITERS.map((value) => ({
                      value,
                      label: t(`agentEmail.dialog.${value}`, { org: org.name }),
                    }))}
                  />
                </SettingRow>
              </SettingRows>
              <SettingNote
                icon="approve"
                live
                action={
                  managesAgent(agent) ? (
                    <Button variant="link" onClick={() => setAsks(true)}>
                      {t("approvalsLevel.change")}
                    </Button>
                  ) : undefined
                }
              >
                {t(`agentEmail.dialog.asks.${asked}`)}
              </SettingNote>
              {shown.writers === "list" && shown.writerRules.length === 0 ? (
                <SettingNote icon="alert">{t("agentEmail.nobody", g)}</SettingNote>
              ) : (
                shown.writers !== "team" && (
                  <SettingNote icon="info">{t("agentEmail.dialog.strangers", { ...g, org: org.name })}</SettingNote>
                )
              )}
            </Locked>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            {t("agentEmail.dialog.done")}
          </Button>
        </DialogFooter>
      </Dialog>
      <ApprovalsLevelDialog
        open={open && asks}
        onOpenChange={setAsks}
        agentName={agent.name}
        value={asked}
        saving={level.isPending}
        onChoose={(next) => {
          level.mutate({ approvalsLevel: next });
          setAsks(false);
        }}
      />
    </>
  );
}
