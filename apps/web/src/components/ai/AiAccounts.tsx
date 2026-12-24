import type { AiAccounts as AiAccountsView, AiHubAccount } from "@agenteschat/client";
import { aiLists, useAiAccounts, useApi, useMachines } from "@agenteschat/client";
import { CLI_OF_BRAIN } from "@agenteschat/client/lib/activity";
import {
  accountInLine,
  endsOnClaude,
  groupPlans,
  identityUnknown,
  nextAccountOf,
  offersSignInAgain,
  signInNote,
  unusedCopies,
} from "@agenteschat/client/lib/ai-accounts";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinNames } from "@agenteschat/client/lib/format";
import { holderOf } from "@agenteschat/client/lib/plan-usage";
import { planOf } from "@agenteschat/client/lib/plans";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  Locked,
  MenuItem,
  MoreMenu,
  SettingNote,
} from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { CliFetchLine } from "./CliFetchLine";

/*
 * What can be done with an AI account in "Contas" (ADR 0059), as its detail's ⋯ menu: renaming it and disconnecting it
 * (whoever manages it), signing in again and dropping copies (its owner). Its logins (one per agent) act as one.
 */

type Row = AiAccountsView["accounts"][number];
type Open = "rename" | "remove";

/** The ⋯ of an account's detail; nothing when the viewer can do nothing with it. */
export function AccountMenu({
  logins,
  canManage,
  label,
}: {
  logins: readonly AiHubAccount[];
  canManage: boolean;
  /** The menu's name ("Mais ações"). */
  label: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const ai = useAiAccounts(org.id);
  const machines = useMachines(org.id);
  const connectAi = useConnectAi();
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const account = groupPlans(logins)[0];
  const a = account?.logins.find((l) => l.shared === true) ?? account?.logins[0];
  if (!account || !a) return null;
  const names = (list: string[]) => joinNames(list, t);
  const refetch = () => {
    for (const key of aiLists(org.id)) void qc.invalidateQueries({ queryKey: key });
  };
  const computer = computerNameOf(t, org.name, a.computer, isPersonal(org));
  // Every login of the account goes; `copies`: only those that think for no agent, each a sign-in made again.
  const remove = async (gone: readonly Row[], done: string) => {
    setBusy(true);
    try {
      for (const l of gone) await api.machines.removeAccount(org.id, l.machineId, l.id);
      toast.show(done);
      setOpen(null);
    } catch (e) {
      toast.show(errorText(t, e), "error");
    } finally {
      refetch();
      setBusy(false);
    }
  };
  const copies = a.mine ? unusedCopies(account) : [];
  // Where its agents go once it's disconnected: another account of its owner's of its kind there, else none.
  const next = nextAccountOf(account.logins, ai.data?.hub?.accounts ?? ai.data?.accounts ?? []);
  const plan = planOf(a.provider);
  const again = a.mine && connectAi !== null && (account.logins.some(offersSignInAgain) || Boolean(plan));
  if (!canManage && !again && copies.length === 0) return null;
  return (
    <>
      <MoreMenu label={label} disabled={busy}>
        {canManage && (
          <MenuItem icon="edit" onSelect={() => setOpen("rename")}>
            {t("aiAccounts.page.rename")}
          </MenuItem>
        )}
        {again && (
          <MenuItem icon="key" onSelect={() => connectAi?.open({ again: a.id })}>
            {plan ? t("aiAccounts.page.newKey") : t("aiAccounts.page.signInAgain")}
          </MenuItem>
        )}
        {copies.length > 0 && (
          <MenuItem
            icon="repeat"
            onSelect={() => void remove(copies, t("aiAccounts.page.copiesRemoved", { count: copies.length }))}
          >
            {t("aiAccounts.page.removeCopies")}
          </MenuItem>
        )}
        {canManage && (
          <MenuItem icon="trash" danger onSelect={() => setOpen("remove")}>
            {t("aiAccounts.page.disconnect")}
          </MenuItem>
        )}
      </MoreMenu>
      {open === "rename" && (
        <RenameDialog
          account={a}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            refetch();
          }}
        />
      )}
      {open === "remove" && (
        <Dialog
          open
          onOpenChange={(o) => !o && !busy && setOpen(null)}
          title={t("aiAccounts.page.disconnectTitle", { label: accountInLine(t, a) })}
          description={[
            account.usedBy.length > 0
              ? t(next ? "aiAccounts.page.disconnectMoves" : "aiAccounts.page.disconnectAgents", {
                  count: account.usedBy.length,
                  agents: names(account.usedBy),
                  computer,
                  ...(next ? { next: accountInLine(t, next) } : {}),
                })
              : t("aiAccounts.page.disconnectNone", { computer }),
            ...(account.logins.some((l) =>
              endsOnClaude(
                l,
                machines.data?.find((m) => m.id === l.machineId),
              ),
            )
              ? [t("aiAccounts.page.revokeOnClaude")]
              : []),
          ].join(" ")}
          closeLabel={t("common.close")}
          size="sm"
        >
          <DialogFooter>
            <Button disabled={busy} onClick={() => setOpen(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={busy}
              onClick={() =>
                void remove(account.logins, t("aiAccounts.page.disconnected", { label: accountInLine(t, a) }))
              }
            >
              {t("aiAccounts.page.disconnect")}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </>
  );
}

/**
 * What an account's detail says before its limits: what its sign-in needs (signed out, or not checked), how many of its
 * logins are copies nobody thinks with, and what stands for it when there is no email (a key's end).
 */
export function AccountNotes({
  logins,
  title,
  signIn,
}: {
  logins: readonly AiHubAccount[];
  /** The detail's title: an identity line that says the same stays out. */
  title: string;
  /** Signed out: the way back in, as the note's own action, so the fix leads the detail. */
  signIn?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const machines = useMachines(org.id);
  const account = groupPlans(logins)[0];
  const a = account?.logins.find((l) => l.shared === true) ?? account?.logins[0];
  if (!account || !a) return null;
  const note = signInNote(t, account, Boolean(planOf(a.provider)), i18n.language);
  const copies = a.mine ? unusedCopies(account) : [];
  // Its CLI being fetched on its computer (ADR 0228 §6), or why that failed.
  const computer = machines.data?.find((m) => m.id === a.machineId);
  const fetching = computer?.cliFetch?.[CLI_OF_BRAIN[a.kind] ?? ""];
  const fetchShown = Boolean(computer && fetching && fetching.state !== "ready");
  const named = a.email
    ? a.email
    : a.keyHint
      ? t("aiAccounts.page.keyEnds", { hint: a.keyHint })
      : a.mine &&
          identityUnknown(
            a,
            machines.data?.find((m) => m.id === a.machineId),
          )
        ? t("aiAccounts.page.identityUnknown")
        : null;
  const identity = named === title ? null : named;
  const held = account.logins.find((l) => l.hold)?.hold ?? null;
  if (!note && copies.length === 0 && !identity && !fetchShown && !held) return null;
  return (
    <div className="aa-notes">
      {note && (
        <SettingNote
          icon={note.state === "out" ? "alert" : "info"}
          {...(note.state === "out" && signIn ? { action: signIn } : {})}
        >
          {note.text}
        </SettingNote>
      )}
      {identity && <span className="small muted">{identity}</span>}
      {held && <HeldNote account={a} appealUrl={held.appealUrl} />}
      {computer && fetchShown && <CliFetchLine machine={computer} cli={CLI_OF_BRAIN[a.kind]} />}
      {copies.length > 0 && (
        <SettingNote icon="repeat">{t("aiAccounts.page.copies", { count: copies.length })}</SettingNote>
      )}
    </div>
  );
}

/**
 * Its provider put the account on hold: the way out is its appeal link, and once the appeal went through, "Try again"
 * (whoever manages it) lifts the hold so the next turn tries it. Its agents' owners choose another account on each
 * agent's page.
 */
function HeldNote({ account, appealUrl }: { account: AiHubAccount; appealUrl: string | null }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    try {
      await api.machines.retryAccount(org.id, account.machineId, account.id);
      for (const key of aiLists(org.id)) void qc.invalidateQueries({ queryKey: key });
      toast.show(t("aiAccounts.held.retried"));
    } catch (e) {
      toast.show(errorText(t, e), "error");
    } finally {
      setBusy(false);
    }
  };
  const maker = holderOf(account);
  return (
    <SettingNote
      icon="alert"
      action={
        <span className="ac-acts">
          {appealUrl && (
            <Button asChild size="sm">
              <a href={appealUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="external" size={14} />
                {t("aiAccounts.held.appeal")}
              </a>
            </Button>
          )}
          {account.rights.canManage && (
            <Button size="sm" disabled={busy} onClick={() => void retry()}>
              {t("aiAccounts.held.retry")}
            </Button>
          )}
        </span>
      }
    >
      {t("aiAccounts.held.note", { maker })}
    </SettingNote>
  );
}

function RenameDialog({
  account,
  onClose,
  onSaved,
}: {
  account: Row;
  onClose: () => void;
  onSaved: (label: string) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  // The automatic name ("Claude 2") is no name of theirs: the field starts empty, showing the email.
  const given = account.named === true ? account.label : "";
  const [label, setLabel] = useState(given);
  const [busy, setBusy] = useState(false);
  const name = label.trim();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("aiAccounts.page.renameTitle", { label: accountInLine(t, account) })}
      closeLabel={t("common.close")}
      size="sm"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name || busy) return;
          setBusy(true);
          api.machines.renameAccount(org.id, account.machineId, account.id, name).then(
            () => onSaved(name),
            () => {
              toast.show(t("agentPage.work.failed"), "error");
              setBusy(false);
            },
          );
        }}
      >
        <Locked when={busy}>
          <DialogBody>
            <Field
              label={t("aiAccounts.page.nameLabel")}
              id="ai-rename"
              hint={{
                name: t("common.about", { label: t("aiAccounts.page.nameLabel") }),
                text: t("aiAccounts.done.name"),
              }}
            >
              <Input
                value={label}
                maxLength={40}
                placeholder={account.email ?? t("aiAccounts.rename.placeholder")}
                onChange={(e) => setLabel(e.target.value)}
              />
            </Field>
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name || name === given}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
