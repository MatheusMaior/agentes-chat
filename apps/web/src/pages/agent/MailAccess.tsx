import type { AgentMailbox, ApprovalsLevel, MailPolicy } from "@agenteschat/client";
import { ApiError, useAgentMail, useMailAccounts, useSetAgentMail } from "@agenteschat/client";
import { LEVELS, type Level } from "@agenteschat/client/lib/access-levels";
import { canTalk } from "@agenteschat/client/lib/audience";
import { forbiddenText, knownErrorText } from "@agenteschat/client/lib/errors";
import {
  choiceOf,
  defaultPolicy,
  fromMailLevel,
  MAIL_ACTIONS,
  mailAccessOf,
  mailboxName,
  normalizePolicy,
  onlyForOwner,
  toMailLevel,
} from "@agenteschat/client/lib/mail";
import {
  Alert,
  Button,
  CountChip,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  Locked,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LevelSetting } from "@/components/AccessLevels";
import { MailIcon } from "@/components/MailConnect";
import { MailRulesPanel, rulesCount } from "@/components/MailRules";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";

/**
 * The mailboxes of Aplicativos (ADR 0038): what this agent has of each. Someone else's only while the agent holds it
 * (who manages connectors gets those, address-less). None on a server without email.
 */
export function useAgentMailboxes() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const { agent, can } = useAgentEdit();
  const accounts = useMailAccounts(org.id, true, { others: true });
  const mail = useAgentMail(org.id, agent.id, (accounts.data?.length ?? 0) > 0);
  const boxes = (accounts.data ?? [])
    .filter((a) => !a.ownerUserId || a.ownerUserId === me.user.id || a.agents.some((x) => x.agentId === agent.id))
    .map((account) => {
      const may = mailAccessOf(account, { userId: me.user.id, talks: canTalk(agent), managesAgent: can("levels") });
      return {
        account,
        name: account.address || mailboxName(t, account),
        saved: mail.data?.find((m) => m.accountId === account.id) ?? null,
        /** Who connected it, when it isn't the viewer ("" = a name we don't know); null = the viewer's own. */
        owner: account.ownerUserId === me.user.id ? null : (dir.memberById.get(account.ownerUserId ?? "")?.name ?? ""),
        editable: may.gives,
        removable: may.removes,
      };
    });
  return {
    boxes: mail.isError && !mail.data ? [] : boxes,
    loading: accounts.isLoading || mail.isLoading,
    failed: mail.isError && !mail.data ? mail : null,
  };
}

export type AgentMailboxItem = ReturnType<typeof useAgentMailboxes>["boxes"][number];

/** How many of a mailbox's actions ask a person first: its sends, unless its rules let them go or the agent never asks. */
export const mailAsks = (saved: AgentMailbox | null, approvals: ApprovalsLevel) =>
  fromMailLevel(saved?.level) === "write" && !saved?.policy.sendWithoutAsking && approvals !== "never"
    ? MAIL_ACTIONS.approval.length
    : 0;

/** What a mailbox's state means for the agent, and the way to Settings › Apps, where it is fixed. */
function SeeInConnectors({ text }: { text: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <span className="muted">
      {text}{" "}
      <Link className="ac-link" to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "connectors" }}>
        {t("access.openConnectors")}
      </Link>
    </span>
  );
}

interface Draft {
  level: Level;
  canDelete: boolean;
  policy: MailPolicy;
}

const draftOf = (saved: AgentMailbox | null): Draft => ({
  level: fromMailLevel(saved?.level),
  canDelete: saved?.canDelete ?? false,
  policy: saved ? { ...defaultPolicy(), ...saved.policy } : defaultPolicy(),
});

/**
 * One mailbox of the agent, from its row: the level every app has, "Pode apagar emails" (a level that writes) and its
 * rules, saved together with Salvar, outside the page's save bar. Opened from "Adicionar app" it starts at Ler. Only who
 * connected a mailbox gives access to it: on anyone else's it reads, says who gives it, and admins and the agent's
 * owner can remove it. A right hand uses its person's own mailboxes for that person alone, and says so.
 */
export function MailboxDialog({
  box: { account, name, saved, owner, editable, removable },
  onClose,
}: {
  box: AgentMailboxItem;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { agent } = useAgentEdit();
  const toast = useToast();
  const set = useSetAgentMail(org.id);
  const base = draftOf(saved);
  const [draft, setDraft] = useState<Draft>(() =>
    editable && base.level === "none" ? { ...base, level: "read" } : base,
  );
  const [error, setError] = useState<string | null>(null);
  const change = (next: Partial<Draft>) => {
    setError(null);
    setDraft((d) => ({ ...d, ...next }));
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const save = (next: Draft = draft) =>
    set.mutate(
      {
        agentId: agent.id,
        accountId: account.id,
        input: { level: toMailLevel(next.level), canDelete: next.canDelete, policy: normalizePolicy(next.policy) },
      },
      {
        onSuccess: () => {
          onClose();
          toast.show(
            next.level === "none" && !editable
              ? t("mail.agent.removed", { name: agent.name, address: name })
              : t("mail.agent.saved", { name: agent.name }),
          );
        },
        onError: (e) =>
          setError(
            e instanceof ApiError && e.status === 403
              ? forbiddenText(t, e)
              : (knownErrorText(t, e) ?? t("mail.agent.saveError.unknown")),
          ),
      },
    );
  const on = draft.level !== "none";
  const count = rulesCount(draft.policy);
  const canDelete = t("mail.agent.canDelete");
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      leading={<MailIcon choice={choiceOf(account)} />}
      title={softBreaks(name, "@.")}
      description={
        owner !== null
          ? owner
            ? t("mail.agent.ownerOnly", { name: owner })
            : t("mail.agent.ownerOnlyUnknown")
          : onlyForOwner(account, agent, me.user.id)
            ? t("mail.agent.onlyYou", { name: agent.name })
            : undefined
      }
      closeLabel={t("common.close")}
      unsaved={dirty}
    >
      <Locked when={set.isPending}>
        <DialogBody>
          {account.status === "needs_reconnect" && <SeeInConnectors text={t("mail.agent.needsReconnect")} />}
          <SettingRows dialog>
            <LevelSetting
              name={name}
              levels={LEVELS}
              value={draft.level}
              onChange={editable ? (level) => change({ level }) : undefined}
            />
            {/* It stays wherever delete is on or was saved on: a grant still in force is in sight to be turned off. */}
            {on && (draft.level === "write" || draft.canDelete || Boolean(saved?.canDelete)) && (
              <SettingRow
                title={canDelete}
                hint={{ name: t("common.about", { label: canDelete }), text: t("mail.agent.canDeleteHelp") }}
              >
                <Switch
                  checked={draft.canDelete}
                  disabled={!editable}
                  onCheckedChange={(next) => change({ canDelete: next })}
                />
              </SettingRow>
            )}
          </SettingRows>
          {on && (
            <Disclosure summary={<RulesSummary count={count} />}>
              <MailRulesPanel
                account={account}
                policy={draft.policy}
                onChange={(policy) => change({ policy })}
                disabled={!editable}
              />
            </Disclosure>
          )}
          {error && <Alert>{error}</Alert>}
        </DialogBody>
      </Locked>
      <DialogFooter>
        {editable ? (
          <>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={!dirty} loading={set.isPending} onClick={() => save()}>
              {t("mail.agent.save")}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{t("common.close")}</Button>
            {removable && base.level !== "none" && (
              <Button
                variant="danger"
                loading={set.isPending}
                onClick={() => save({ ...base, level: "none", canDelete: false })}
              >
                {t("mail.agent.remove")}
              </Button>
            )}
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}

/** "Regras" and how many narrow what the agent does, on the fold that holds them. */
export function RulesSummary({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <span className="ac-iconline">
      {t("mail.agent.rules")}
      {count > 0 && <CountChip size="sm">{count}</CountChip>}
    </span>
  );
}
