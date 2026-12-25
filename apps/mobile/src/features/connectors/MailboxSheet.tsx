import { keys, useApi, useMailAccounts, useMailAction, useWorkspaceApprovalsLevel } from "@agenteschat/client";
import type { Level } from "@agenteschat/client/lib/access-levels";
import { asksLine } from "@agenteschat/client/lib/approvals-level";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { connectionActs } from "@agenteschat/client/lib/connected";
import {
  choiceOf,
  fromMailLevel,
  MAIL_BRANDS,
  mailReviewTools,
  onlyForOwner,
  setMailLevel,
} from "@agenteschat/client/lib/mail";
import { can } from "@agenteschat/client/lib/permissions";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  rowFace,
  SkeletonList,
  useToast,
} from "@/ui";
import { confirmAction } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { errorHaptic, successHaptic } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { ConnectorIcon } from "./ConnectorIcon";
import { Problem } from "./Problem";
import { pickLevel } from "./pick-level";
import { MailReview } from "./ToolReview";

/**
 * A connected mailbox (any kind), opened from the gallery's connected row, in the settings' groups as a connection's
 * screen: who uses it and how far, what agents may do in it (Ferramentas, in the sheet), and disconnecting it after a
 * confirmation. Mailboxes connect on the web.
 */
export function MailboxSheet({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const sheet = useSheet();
  const toast = useToast();
  const accounts = useMailAccounts(orgId);
  const { disconnect } = useMailAction(orgId);
  const me = useMeId() ?? "";
  const [error, setError] = useState<string | null>(null);
  const account = accounts.data?.find((a) => a.id === accountId);
  // The shape of what is coming, never a bare spinner; one that didn't load says so.
  if (!account)
    return accounts.isError ? (
      <LoadFailed onRetry={() => void accounts.refetch()} />
    ) : accounts.data ? (
      <EmptyState size="inline" title={t("common.gone")} />
    ) : (
      <SkeletonList rows={2} />
    );
  // One's own mailbox is its person's to change; one left with no person, who manages connectors'.
  const acts = connectionActs(account, me, can(org, "manage_connectors"));
  const choice = choiceOf(account);
  const fail = (text: string) => {
    errorHaptic();
    setError(text);
  };
  const leave = () => {
    setError(null);
    disconnect.mutate(account.id, {
      onSuccess: () => {
        successHaptic();
        sheet.close();
        toast({ title: t("mobile.connectors.disconnected", { name: account.address }) });
      },
      onError: () => fail(t("mobile.connectors.disconnectFailed", { name: account.address })),
    });
  };
  const mark = <ConnectorIcon def={MAIL_BRANDS[choice] ?? null} label={account.label} size={52} check />;
  // Its tools are the next step, a sheet over this one (a flick down comes back), never this sheet's content swapped
  // in place.
  const openTools = () =>
    sheet.push(
      <View style={styles.body}>
        <SheetTitle leading={mark} title={t("connectors.tools")} subtitle={account.address} />
        <MailReview account={account} onNext={sheet.back} onScreen />
      </View>,
    );
  return (
    <View style={styles.body}>
      <SheetTitle
        leading={mark}
        title={t(`mail.choice.${choice}.name`)}
        subtitle={
          account.status === "needs_reconnect"
            ? `${account.address} · ${t("mail.status.needs_reconnect")}`
            : account.address
        }
      />
      <WhoUses accountId={account.id} />
      {acts.change ? (
        <GroupedList>
          {/* The row a connection's screen gives its tools: the same tile and words. */}
          <GroupedRow
            icon="bolt"
            label={t("connectors.tools")}
            value={String(mailReviewTools(t, account).length)}
            chevron
            onPress={openTools}
          />
        </GroupedList>
      ) : null}
      <Button variant="primary" wide label={t("mobile.connectors.done")} onPress={sheet.close} />
      {acts.remove ? (
        // Disconnecting, alone in red after the system's confirmation.
        <GroupedList>
          <GroupedRow
            label={t("mobile.connectors.disconnect")}
            danger
            disabled={disconnect.isPending}
            onPress={() =>
              confirmAction({
                title: t("connectors.disconnectTitle", { name: account.address }),
                action: t("mobile.connectors.disconnect"),
                cancel: t("common.cancel"),
                onConfirm: leave,
              })
            }
          />
        </GroupedList>
      ) : null}
      {error ? <Problem key={error} text={error} /> : null}
    </View>
  );
}

/**
 * Who uses a mailbox and how far: one row per agent, the level as its value in the web's words, a tap opens the
 * system's choice; each change keeps that agent's rules there.
 */
function WhoUses({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const level = useWorkspaceApprovalsLevel(useOrgId());
  return (
    <View>
      <GroupedHeader>{t("mobile.connectors.whoTitle")}</GroupedHeader>
      <GroupedList>
        {dir.agents.map((a) => (
          <AgentMailLevel
            key={a.id}
            agentId={a.id}
            accountId={accountId}
            leading={<AgentFace agentId={a.id} size={rowFace(36)} live={false} />}
          />
        ))}
      </GroupedList>
      <GroupedFooter>{asksLine(t, t("mobile.connectors.safe"), level)}</GroupedFooter>
    </View>
  );
}

function AgentMailLevel({ agentId, accountId, leading }: { agentId: string; accountId: string; leading: ReactNode }) {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const orgId = useOrgId();
  const toast = useToast();
  const meId = useMeId();
  const dir = useDirectory();
  const accounts = useMailAccounts(orgId);
  const agent = dir.agentById.get(agentId);
  const [saving, setSaving] = useState<Level | null>(null);
  const account = accounts.data?.find((a) => a.id === accountId);
  const current = saving ?? fromMailLevel(account?.agents.find((a) => a.agentId === agentId)?.level);
  // Giving an agent a mailbox is for who manages that agent, like its scopes (the server checks it again).
  const mayChange = managesAgent(agent);
  const choose = (level: Level) => {
    if (level === current) return;
    setSaving(level);
    void setMailLevel(api, orgId, agentId, accountId, level)
      .then(() => {
        successHaptic();
        return qc.invalidateQueries({ queryKey: keys.mail(orgId) });
      })
      .catch(() => {
        errorHaptic();
        toast({ title: t("mobile.connectors.levelFailed", { name: agent?.name ?? "" }), icon: "x" });
      })
      .finally(() => setSaving(null));
  };
  const open = () =>
    void pickLevel(t, agent?.name ?? "", current).then((level) => {
      if (level) choose(level);
    });
  return (
    <GroupedRow
      leading={leading}
      label={agent?.name ?? ""}
      {...(agent?.role ? { status: agent.role } : {})}
      {...(account && onlyForOwner(account, agent, meId)
        ? {
            hint: {
              name: t("common.about", { label: agent?.name ?? "" }),
              text: t("mail.agent.onlyYou", { name: agent?.name ?? "" }),
            },
          }
        : {})}
      value={t(`access.level.${current}`)}
      // The value changes in its row, through the app's picker: its mark, not a chevron to a screen.
      menu={mayChange}
      disabled={Boolean(saving)}
      {...(mayChange ? { onPress: open } : {})}
    />
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
});
