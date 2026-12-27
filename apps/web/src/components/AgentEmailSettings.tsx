import {
  type OrgAgentMail,
  useAgentEmailMutations,
  useEmailDomain,
  useWorkspaceEmail,
  type WorkspaceEmailInput,
} from "@agenteschat/client";
import { emailDomainLine, emailDomainStage } from "@agenteschat/client/lib/agent-email";
import {
  Button,
  Card,
  CardHeader,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Locked,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentEmailHealth } from "@/components/AgentEmailHealth";
import { AgentSwitches } from "@/components/AgentSwitches";
import { EmailDomainDialog } from "@/components/EmailDomainDialog";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";

/** Settings › Workspace › Agents' email: the domain of the agents' addresses, and which agents have one (ADR 0333). */
export function AgentEmailSettings() {
  const { org } = useOrg();
  // The section opens only where the workspace has it; it may be gone with the next `GET /me`.
  return org.agentMail ? <EmailSettings mail={org.agentMail} /> : null;
}

function EmailSettings({ mail }: { mail: OrgAgentMail }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const email = useWorkspaceEmail(org.id);
  const { updateWorkspace } = useAgentEmailMutations(org.id);
  const [allOff, setAllOff] = useState(false);
  const save = (input: WorkspaceEmailInput, onSuccess?: () => void) => updateWorkspace.mutate(input, { onSuccess });

  // What is being saved shows at once; refused, what is saved is back.
  const pending = updateWorkspace.isPending ? updateWorkspace.variables : undefined;
  const agents = (email.data?.agents ?? []).map((a) =>
    pending?.enabled !== undefined && (pending.agentIds === "all" || pending.agentIds?.includes(a.agentId))
      ? { ...a, enabled: pending.enabled }
      : a,
  );
  const on = agents.filter((a) => a.enabled).map((a) => a.agentId);
  const choose = (ids: string[]) => {
    const turned = [...ids.filter((id) => !on.includes(id)), ...on.filter((id) => !ids.includes(id))];
    const enabled = ids.length > on.length;
    if (turned.length === 1) save({ agentIds: turned, enabled });
    else if (enabled) save({ agentIds: "all", enabled });
    else setAllOff(true);
  };
  return (
    <>
      <AgentEmailHealth health={email.data?.health} />
      <DomainCard mail={mail} />
      <Card aria-labelledby="email-agents">
        <CardHeader id="email-agents" title={t("agentEmail.workspace.agents")} />
        {!email.data ? (
          email.isError ? (
            <ErrorState error={email.error} onRetry={() => void email.refetch()} />
          ) : (
            <LoadingList />
          )
        ) : (
          <Locked when={updateWorkspace.isPending}>
            <SettingRows>
              <SettingRow title={t("agentEmail.workspace.newAgents")}>
                <Switch
                  checked={pending?.newAgents ?? email.data.newAgents}
                  aria-label={t("agentEmail.workspace.newAgents")}
                  onCheckedChange={(newAgents) => save({ newAgents })}
                />
              </SettingRow>
            </SettingRows>
            <AgentSwitches
              value={on}
              onChange={choose}
              detail={(id) => {
                const agent = agents.find((a) => a.agentId === id);
                // Off, it keeps its address, and the row its line.
                if (!agent?.enabled) return agent?.address ?? undefined;
                if (agent.state === "failed") return t("agentEmail.workspace.notReady");
                return agent.address && agent.state !== "creating"
                  ? agent.address
                  : t("agentEmail.workspace.settingUp");
              }}
            />
          </Locked>
        )}
      </Card>
      <Dialog
        open={allOff}
        onOpenChange={setAllOff}
        title={t("agentEmail.workspace.allOff.title")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogBody>
          <p>{t("agentEmail.workspace.allOff.text")}</p>
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setAllOff(false)} disabled={updateWorkspace.isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={updateWorkspace.isPending}
            onClick={() => save({ agentIds: "all", enabled: false }, () => setAllOff(false))}
          >
            {t("agentEmail.workspace.allOff.confirm")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/** Where the agents' addresses are: the server's domain, and the workspace's own over it. */
function DomainCard({ mail }: { mail: OrgAgentMail }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [open, setOpen] = useState(false);
  const own = useEmailDomain(org.id, { enabled: mail.ownDomain, watch: true });
  const domain = own.data ?? null;
  const stage = domain && emailDomainStage(domain);
  const ready = <Chip icon="check">{t("agentEmail.workspace.ready")}</Chip>;
  const waits = stage === "making" || (stage === "records" && !domain?.records?.some((r) => r.conflict));
  return (
    <Card aria-labelledby="email-domain">
      <CardHeader
        id="email-domain"
        title={t("agentEmail.workspace.domain")}
        action={
          own.data === null && (
            <Button size="sm" icon="plus" onClick={() => setOpen(true)}>
              {t("agentEmail.domain.use")}
            </Button>
          )
        }
      />
      {own.isLoading ? (
        <LoadingList count={1} avatar={false} />
      ) : (
        <SettingRows>
          {domain && (
            <SettingRow
              title={<span className="email-domain__name">{domain.domain}</span>}
              status={emailDomainLine(t, domain)}
              value={
                stage === "ready" || stage === "used" ? (
                  ready
                ) : waits ? (
                  <Chip icon="clock">{t("agentEmail.domain.waiting")}</Chip>
                ) : (
                  <Chip icon="alert" tone="waiting">
                    {t("agentEmail.domain.attention")}
                  </Chip>
                )
              }
              onOpen={() => setOpen(true)}
            />
          )}
          <SettingRow
            title={<span className="email-domain__name">{mail.domain}</span>}
            status={t(domain?.inUse ? "agentEmail.workspace.oldStill" : "agentEmail.workspace.included")}
            value={domain?.inUse ? undefined : ready}
          />
        </SettingRows>
      )}
      {own.isError && !own.data && <ErrorState error={own.error} onRetry={() => void own.refetch()} />}
      {mail.ownDomain && <EmailDomainDialog open={open} onOpenChange={setOpen} domain={domain} home={mail.domain} />}
    </Card>
  );
}
