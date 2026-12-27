import type { AccountOrderGroup, AiAccounts as AiAccountsView } from "@agenteschat/client";
import {
  aiLists,
  keys,
  useAccountOrder,
  useAiAccounts,
  useAiStatus,
  useApi,
  useMachines,
  useMoveAccountInOrder,
} from "@agenteschat/client";
import { CLI_OF_BRAIN } from "@agenteschat/client/lib/activity";
import {
  accountInLine,
  accountSub,
  accountTitle,
  againLogin,
  agentsToGive,
  endsOnClaude,
  identityUnknown,
  newestUsage,
  nextAccountOf,
  offersSignInAgain,
  onSeveralComputers,
  orderAccounts,
  orderMover,
  orderPlaces,
  ownSignIns,
  ownSignInTitle,
  signInNote,
  unnamedAccount,
} from "@agenteschat/client/lib/ai-accounts";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinNames } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { agentAi, aiStateOf } from "@agenteschat/client/lib/no-ai";
import { notSharedText } from "@agenteschat/client/lib/plan-usage";
import { planOf } from "@agenteschat/client/lib/plans";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  InfoHint,
  ProviderLogo,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { chooseAction, SettingsPage, useUnsavedGuard } from "../settings/parts";
import { FirstUse, LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId } from "../shared/hooks";
import { errorHaptic, goBack, successHaptic } from "../shared/parts";
import { overLimit, TextArea } from "../shared/TextArea";
import { PlanMeter } from "../usage/parts";
import { openKeyForAll } from "./AgentSetupScreen";
import { CliFetchNote } from "./CliFetchNote";
import type { KeyRowsView } from "./KeyRows";
import { orderMoves, ownAccountRows } from "./logic";
import { openConnectAi } from "./NoAiCard";
import { Note, openRenameAiAccount, PlanHoldNote, usePlanHold } from "./parts";

/*
 * One's own AI accounts on the phone: `OlderAccounts`, IA e uso › Contas on a server that sends no list of every
 * account; an account's actions, which its page shares (`useAccountActions`); and its name's screen.
 */

type Account = AiAccountsView["accounts"][number];

/**
 * An account's actions (the web's row buttons): the system's action sheet on iOS, the app's sheet on Android, which
 * holds them all (Android's dialog kept three, and "Usar para …" for a fourth agent was lost).
 */
const choose = chooseAction;

/** An account's name, as the server keeps it. */
const NAME_LIMIT = { max: 40 };

/**
 * Contas on a server with no `hub`: the sign-ins of the computers the person connected ("Conta deste computador", the
 * agents there think with them), then their own accounts on every computer, each with its plan's meter, the agents it
 * thinks for and its actions. An account a run may move to at a limit sits instead in its plan's "Ordem de uso" (ADR
 * 0041 §6), numbered. Then the workspace's API keys (`keyRows`).
 */
export function OlderAccounts({ keyRows }: { keyRows: KeyRowsView }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  /** A computer's name in this workspace's words (a personal one's: its person's agents', ADR 0159). */
  const computerOf = (name: string) => computerNameOf(t, org?.name ?? "", name, isPersonal(org));
  const ai = useAiAccounts(orgId);
  const machines = useMachines(orgId);
  const hold = usePlanHold(orgId, org);
  const order = useAccountOrder(orgId);
  // The viewer's logins of one account (one per agent) are one row; disconnecting it removes every one of them.
  const owned = ownAccountRows(ai.data?.accounts ?? []);
  const rows = owned.map((o) => o.account);
  const ownOf = (a: Account) => owned.find((o) => o.account.id === a.id) ?? { logins: [a], signedOut: [], unknown: [] };
  const own = ownSignIns(ai.data);
  const several = onSeveralComputers(rows);
  const { actions, moves, moving } = useAccountActions(ownOf);
  const names = (list: string[]) => joinNames(list, t);
  const machineOf = (a: Account) => machines.data?.find((m) => m.id === a.machineId);
  // An order of one account shows nothing of an order; an account signed in once per agent is one place in it.
  const groups = (order.data?.groups ?? []).filter((g) => orderAccounts(g.accounts).length > 1);
  const placed = new Set(groups.flatMap((g) => g.accounts.map((a) => a.id)));
  const severalOrders = new Set(groups.map((g) => g.machineId)).size > 1;

  /**
   * One of the viewer's accounts: its meter and actions, with its place `n` when it is in an order (`g`), blank (null)
   * when a run never moves to it.
   */
  const accountRow = (a: Account, g?: AccountOrderGroup, n?: number | null) => {
    const plan = planOf(a.provider);
    // Every login of the account: one agent's sign-in may have ended while the row goes by another's.
    const note = signInNote(t, ownOf(a), Boolean(plan), i18n.language);
    const off = ownOf(a).signedOut.length === ownOf(a).logins.length;
    const unread = notSharedText(t, a);
    const facts = [
      accountSub(a) ??
        (a.keyHint
          ? t("aiAccounts.page.keyEnds", { hint: a.keyHint })
          : identityUnknown(a, machineOf(a))
            ? t("aiAccounts.page.identityUnknown")
            : null),
      several ? t("aiAccounts.page.on", { computer: computerOf(a.computer) }) : null,
      a.usedBy.length > 0
        ? t("aiAccounts.page.usedBy", { count: a.usedBy.length, agents: names(a.usedBy) })
        : t("aiAccounts.page.noAgent"),
    ].filter(Boolean);
    return (
      <GroupedRow
        key={a.id}
        leading={
          n !== undefined ? (
            <Text variant="callout" tone="muted" style={styles.place}>
              {n ?? ""}
            </Text>
          ) : (
            <ProviderLogo id={a.provider ?? a.kind} size="row" off={off} />
          )
        }
        leadingSaid={n?.toString()}
        label={accountTitle(t, a)}
        labelLines={0}
        faint={unnamedAccount(a)}
        sub={facts.join(" · ")}
        subLines={0}
        more
        disabled={g !== undefined && moving}
        onPress={() => actions(a, g)}
        below={
          note || a.usage || unread ? (
            <View style={styles.below}>
              {note ? <Note icon={note.state === "out" ? "x" : "info"}>{note.text}</Note> : null}
              {a.usage ? (
                <PlanMeter usage={a.usage} compact />
              ) : unread ? (
                <Text variant="footnote" tone="faint">
                  {unread}
                </Text>
              ) : null}
            </View>
          ) : undefined
        }
      />
    );
  };

  // Under a hold its note says what comes first: an invitation to connect a plan would contradict it.
  const none = !hold && rows.length === 0 && own.length === 0;
  const ownRows = own.map((o) => (
    <GroupedRow
      key={o.key}
      leading={<ProviderLogo id={o.kind} size="row" />}
      label={ownSignInTitle(t, o)}
      labelLines={0}
      sub={t("aiAccounts.page.ownOn", { computer: o.computer })}
      below={
        o.usage ? (
          <View style={styles.below}>
            <PlanMeter usage={o.usage} compact />
          </View>
        ) : undefined
      }
    />
  ));
  return (
    <View>
      <GroupedHeader
        hint={{ name: t("common.about", { label: t("aiAccounts.page.title") }), text: t("aiAccounts.page.hint") }}
      >
        {t("aiAccounts.page.title")}
      </GroupedHeader>
      {none ? (
        <FirstUse place="ai" size="panel" acts label={t("aiFlow.title")} onPress={() => openConnectAi({ add: "1" })} />
      ) : null}
      {/* One list, as Settings' own: the computers' sign-ins, then the person's accounts not in an order. The mark sits
          in the rows' leading column and the hairlines start at the words. */}
      <GroupedList>
        {ownRows}
        {rows.filter((a) => !placed.has(a.id)).map((a) => accountRow(a))}
      </GroupedList>
      {hold ? <PlanHoldNote org={org} inset /> : null}
      {/* A computer fetching the CLI of an account here (ADR 0228 §6), or why that failed. */}
      {(machines.data ?? []).flatMap((m) =>
        Object.keys(m.cliFetch ?? {})
          .filter((cli) => rows.some((r) => r.machineId === m.id && CLI_OF_BRAIN[r.kind] === cli))
          .map((cli) => <CliFetchNote key={`${m.id}:${cli}`} machineId={m.id} cli={cli} />),
      )}
      {groups.map((g) => (
        <OrderSection
          key={`${g.machineId}:${g.kind}`}
          group={g}
          computer={severalOrders ? computerOf(g.computer) : null}
        >
          {orderAccounts(g.accounts).map((block, i) => {
            const a = block.find((l) => rows.some((r) => r.id === l.id)) ?? block[0];
            if (!a) return null;
            const n = orderPlaces(g.accounts)[i] ?? null;
            const mine = rows.find((r) => r.id === a.id);
            if (mine) return accountRow(mine, g, n);
            const them = moves(g, a);
            const usage = newestUsage(block);
            return (
              <GroupedRow
                key={a.id}
                leading={
                  <Text variant="callout" tone="muted" style={styles.place}>
                    {n ?? ""}
                  </Text>
                }
                leadingSaid={n?.toString()}
                label={accountTitle(t, a)}
                labelLines={0}
                sub={a.ownerName ?? undefined}
                more={them.length > 0}
                disabled={moving}
                {...(them.length > 0 ? { onPress: () => choose(accountTitle(t, a), them, t("common.cancel")) } : {})}
                below={
                  usage ? (
                    <View style={styles.below}>
                      <PlanMeter usage={usage} compact />
                    </View>
                  ) : undefined
                }
              />
            );
          })}
        </OrderSection>
      ))}
      {order.isError && !order.data ? <LoadFailed onRetry={() => void order.refetch()} /> : null}
      {keyRows.rows.length > 0 ? (
        <>
          <GroupedHeader>{t("settings.keysTitle")}</GroupedHeader>
          <GroupedList>{keyRows.rows}</GroupedList>
          {hold ? <PlanHoldNote org={org} keys inset /> : null}
        </>
      ) : null}
      {keyRows.retry ? <LoadFailed onRetry={keyRows.retry} /> : null}
    </View>
  );
}

/**
 * An account's actions (the web's row buttons and its detail's ⋯), in the app's sheet: its place in an order (`g`),
 * giving it to one more of the viewer's agents, Usar em todos os agentes, Renomear, Entrar de novo and Desconectar.
 * `ownOf`: its logins (one per agent where it signs in once per agent), every one of them removed together.
 */
export function useAccountActions(
  ownOf: (a: Account) => { logins: Account[]; signedOut: Account[]; unknown: Account[] },
) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const computerOf = (name: string) => computerNameOf(t, org?.name ?? "", name, isPersonal(org));
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const machines = useMachines(orgId);
  const dir = useDirectory();
  const meId = useMeId();
  const status = useAiStatus(orgId);
  const move = useMoveAccountInOrder(orgId);
  const loginsOf = (a: Account) => ownOf(a).logins;
  const ai = useAiAccounts(orgId);
  const refetch = () => {
    for (const key of aiLists(orgId)) void qc.invalidateQueries({ queryKey: key });
  };
  const failed = () => {
    errorHaptic();
    toast({ title: t("agentPage.work.failed"), icon: "x" });
  };
  // Renaming on a screen of its own, on every system (screens, not sheets): its field waits for the person's tap.
  const rename = (a: Account) => openRenameAiAccount(a.machineId, a.id);
  // Signing in again (a coding plan's new key) on that login's own page, a screen with room for the keyboard.
  const signInAgain = (a: Account) => openConnectAi({ again: a.id });
  const names = (list: string[]) => joinNames(list, t);
  const machineOf = (a: Account) => machines.data?.find((m) => m.id === a.machineId);
  // One more of the person's agents thinks with an account made for all of them there: no sign-in.
  const give = (a: Account, agent: { id: string; name: string }) =>
    api.agents.setBrain(orgId, agent.id, { brain: a.kind, account: a.id }).then(() => {
      successHaptic();
      toast({
        title: t("aiAccounts.done.savedAgent", { agent: agent.name, label: accountInLine(t, a) }),
        icon: "check",
      });
      refetch();
    }, failed);
  const remove = (a: Account) => {
    // Where its agents go: another account of its owner's of its kind there, else none.
    const next = nextAccountOf(loginsOf(a), ai.data?.hub?.accounts ?? ai.data?.accounts ?? []);
    Alert.alert(
      t("aiAccounts.page.disconnectTitle", { label: accountInLine(t, a) }),
      [
        a.usedBy.length > 0
          ? t(next ? "aiAccounts.page.disconnectMoves" : "aiAccounts.page.disconnectAgents", {
              count: a.usedBy.length,
              agents: names(a.usedBy),
              computer: computerOf(a.computer),
              ...(next ? { next: accountInLine(t, next) } : {}),
            })
          : t("aiAccounts.page.disconnectNone", { computer: computerOf(a.computer) }),
        ...(endsOnClaude(a, machineOf(a)) ? [t("aiAccounts.page.revokeOnClaude")] : []),
      ].join(" "),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("aiAccounts.page.disconnect"),
          style: "destructive",
          onPress: () =>
            Promise.all(loginsOf(a).map((l) => api.machines.removeAccount(orgId, l.machineId, l.id))).then(
              () => {
                successHaptic();
                toast({ title: t("aiAccounts.page.disconnected", { label: accountInLine(t, a) }), icon: "check" });
                refetch();
              },
              () => {
                // Some logins may be gone already: the list is read again either way.
                failed();
                refetch();
              },
            ),
        },
      ],
    );
  };
  const put = (accountId: string, index: number | null) => {
    if (index === null) return;
    move.mutate(
      { accountId, index },
      {
        onSuccess: () => successHaptic(),
        onError: (e) => {
          errorHaptic();
          toast({ title: errorText(t, e), icon: "x" });
        },
      },
    );
  };
  /** Move up and Move down for an account of `g`, when the viewer may move it: none at that end. */
  const moves = (g: AccountOrderGroup, a: OrderAccount) =>
    orderMoves(g.accounts, a).map((m) => ({
      label: t(m.step < 0 ? "contextMenu.moveUp" : "contextMenu.moveDown"),
      onPress: () => put(orderMover(g.accounts, a.id), m.index),
    }));
  const actions = (a: Account, g?: AccountOrderGroup) => {
    const plan = planOf(a.provider);
    const placedAs = g?.accounts.find((x) => x.id === a.id);
    const out = loginsOf(a).some(offersSignInAgain);
    const toGive = meId
      ? agentsToGive({
          account: a,
          agents: dir.agents,
          machine: machineOf(a),
          viewerId: meId,
          onKey: (id) => agentAi(dir.agentById.get(id), aiStateOf(status.data, id)) === "key",
        })
      : [];
    choose(
      accountTitle(t, a),
      [
        ...(g && placedAs ? moves(g, placedAs) : []),
        ...toGive.map((g) => ({
          label: t("aiAccounts.page.useFor", agentGrammar(g.name)),
          onPress: () => void give(a, g),
        })),
        ...(plan && a.status === "active"
          ? [{ label: t("aiAccounts.page.useAll"), onPress: () => openKeyForAll(a.machineId, a.id) }]
          : []),
        { label: t("aiAccounts.page.rename"), onPress: () => rename(a) },
        ...(out || plan
          ? [
              {
                label: plan ? t("aiAccounts.page.newKey") : t("aiAccounts.page.signInAgain"),
                onPress: () => signInAgain(againLogin(ownOf(a)) ?? a),
              },
            ]
          : []),
        { label: t("aiAccounts.page.disconnect"), destructive: true, onPress: () => remove(a) },
      ],
      t("common.cancel"),
    );
  };

  return {
    actions,
    moves,
    moving: move.isPending,
    remove,
    rename,
    signInAgain: (a: Account) => signInAgain(againLogin(ownOf(a)) ?? a),
  };
}

type OrderAccount = AccountOrderGroup["accounts"][number];

/**
 * "Ordem de uso" (ADR 0041 §6), as the web's groups in IA e uso: one computer's accounts a run goes through at a
 * limit, whatever their provider, numbered first to last, with the plan's terms on a quiet line. Whoever may move an account (its
 * owner or an admin) moves it with Move up and Move down in its ⋯.
 */
function OrderSection({
  group,
  computer,
  children,
}: {
  group: AccountOrderGroup;
  computer: string | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const plan = t(`aiAccounts.connect.${group.kind}`);
  const title = t("usageViews.order.title", { plan });
  return (
    <View>
      <GroupedHeader hint={{ name: t("common.about", { label: title }), text: t("usageViews.order.hint") }}>
        {computer ? `${title} ${t("aiAccounts.page.on", { computer })}` : title}
      </GroupedHeader>
      <View style={styles.terms}>
        <InfoHint
          name={t("common.about", { label: t("usageViews.order.termsLabel", { plan }) })}
          text={t("usageViews.order.termsHint", { plan })}
          variant="footnote"
        >
          <Text variant="footnote" tone="muted">
            {t("usageViews.order.terms", { plan })}
          </Text>
        </InfoHint>
      </View>
      <GroupedList>{children}</GroupedList>
    </View>
  );
}

/**
 * Renaming an AI account, pushed from its row's actions: what the name is for, the name (one line, however it is typed
 * or pasted), Save in the bar. The field waits for a tap: a screen that opens never raises the keyboard by itself.
 */
export function RenameAiAccountScreen({ machineId, accountId }: { machineId: string; accountId: string }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const ai = useAiAccounts(orgId);
  // Someone else's account too, for whoever manages it (Gerenciar).
  const account = [...(ai.data?.accounts ?? []), ...(ai.data?.hub?.accounts ?? [])].find(
    (a) => a.id === accountId && a.machineId === machineId,
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The automatic name ("Claude 2") is no name of theirs: the field starts empty, showing the email.
  const given = account?.named === true ? account.label : "";
  const name = (draft ?? given).replace(/\s+/g, " ").trim();
  const ready = Boolean(account) && name !== "" && name !== given && !overLimit(name, NAME_LIMIT);
  const leave = useUnsavedGuard(draft !== null && name !== given && !busy);
  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await api.machines.renameAccount(orgId, machineId, accountId, name);
      leave();
      successHaptic();
      // Every list that shows it reads it again: the accounts, each agent's AI (`keys.agentBrain`'s prefix), usage.
      for (const key of [keys.aiAccounts(orgId), keys.planUsage(orgId), ["org", orgId, "agent"]])
        void qc.invalidateQueries({ queryKey: key });
      goBack();
    } catch (e) {
      errorHaptic();
      toast({ title: errorText(t, e), icon: "x" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsPage
      title={
        account ? t("aiAccounts.page.renameTitle", { label: accountInLine(t, account) }) : t("aiAccounts.page.rename")
      }
      action={{ label: t("common.save"), disabled: !ready, onPress: () => void save() }}
      busy={busy}
    >
      {ai.isPending ? (
        <SkeletonList rows={1} />
      ) : !account ? (
        <LoadFailed onRetry={() => void ai.refetch()} />
      ) : (
        <>
          <GroupedHeader>{t("aiAccounts.page.nameLabel")}</GroupedHeader>
          {/* A field row of the page, the list its surface, as every field of the settings pages. */}
          <GroupedList>
            <TextArea
              value={draft ?? given}
              onChangeText={setDraft}
              multiline={false}
              minHeight={50}
              limit={NAME_LIMIT}
              returnKeyType="done"
              onSubmitEditing={() => void save()}
              placeholder={account.email ?? t("aiAccounts.rename.placeholder")}
              accessibilityLabel={t("aiAccounts.page.nameLabel")}
              style={styles.bare}
            />
          </GroupedList>
          <GroupedFooter>{t("aiAccounts.done.name")}</GroupedFooter>
        </>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  // Inside a grouped list: the list is its surface.
  bare: { borderWidth: 0, borderRadius: 0, backgroundColor: "transparent" },
  below: { gap: SPACE[2], paddingTop: SPACE[1] },
  // On the header's edge, above the group like a second header line.
  terms: { paddingHorizontal: SPACE[4], paddingBottom: SPACE[2] },
  place: { minWidth: 24, textAlign: "center", fontVariant: ["tabular-nums"], fontWeight: "600" },
});
