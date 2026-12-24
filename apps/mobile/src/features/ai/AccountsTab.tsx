import type { AiHub, AiHubAccount, PlanAccountUsage, PlanUsage } from "@agenteschat/client";
import { useAiAccounts, useAiStatus, usePlanUsage, useSetKeyFallback } from "@agenteschat/client";
import { newestUsage } from "@agenteschat/client/lib/ai-accounts";
import { accountFacts } from "@agenteschat/client/lib/ai-choice";
import {
  accountAgentIds,
  hubBlocks,
  hubHasAi,
  hubNotes,
  idleAgents,
  leadLogin,
  usesButton,
} from "@agenteschat/client/lib/ai-hub";
import { joinNames } from "@agenteschat/client/lib/format";
import { hasAiToAdd } from "@agenteschat/client/lib/no-ai";
import { accountName, accountWhose, planMeterText } from "@agenteschat/client/lib/plan-usage";
import { planName, planOf } from "@agenteschat/client/lib/plans";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { whoName } from "@agenteschat/client/lib/who-uses";
import { planLine } from "@agenteschat/ui/plan-state";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Notice, ProviderLogo, SkeletonList, Text } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { openRightHandSettings } from "../right-hand/SettingsScreen";
import { FirstUse, LoadFailed } from "../shared/FirstUse";
import { useDirectory, useErrorToast, useMeId } from "../shared/hooks";
import { PlanMeter } from "../usage/parts";
import { openUsageAccount } from "../usage/UsageAccountScreen";
import { openAgentAi } from "./AgentAiScreen";
import { openAgentsAi } from "./AgentSetupScreen";
import { OlderAccounts } from "./AiAccounts";
import { openAccountOrder, openAiAccount, StateLine } from "./AiHubScreens";
import { hubStop, hubTitle } from "./hub";
import { useKeyRows } from "./KeyRows";
import { openConnectAi } from "./NoAiCard";
import { PlanHoldNote, usePlanHold } from "./parts";
import { openWhoUses } from "./WhoUses";

/*
 * IA e uso › Contas on the phone, as the web's `AiAccountsTab`: every AI the agents think with in one list, the person's
 * accounts first, then the team's, the computers' own sign-ins and the API keys. Each row opens the AI's own page, and
 * the button at its end says how many agents use it and opens "Quem usa?". Then the agents with none and what happens at
 * a limit. An account signed out or at its limit says so on top, with the one press that fixes it.
 */

/** The AIs of the workspace, for the tab and for the bar's "+". */
function useAis() {
  const { orgId, org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const ai = useAiAccounts(orgId);
  const planUsage = usePlanUsage(orgId);
  const hold = usePlanHold(orgId, org);
  // A computer's own sign-in ("Conta deste computador") is no account of the hub's: a row of its own.
  const own = (planUsage.data?.accounts ?? []).filter((u) => u.accountId === null);
  return { ai, planUsage, own, hold, may: hasAiToAdd(org, meId, dir.agents) };
}

/**
 * Whether the bar's "+" adds an AI, on every tab: the person has one to add, no billing hold stops it, and something is
 * here already. On the empty page the button under its words is the way in.
 */
export function useAddsAi(): boolean {
  const { ai, own, hold, may } = useAis();
  if (!ai.data || hold || !may) return false;
  const { hub, accounts } = ai.data;
  return own.length > 0 || (hub ? hub.accounts.length + hub.keys.length : accounts.length) > 0;
}

export function AccountsTab() {
  const { orgId } = useOrg();
  const status = useAiStatus(orgId);
  const { ai, planUsage, own, hold, may } = useAis();
  const hub = ai.data?.hub ?? null;
  const keyRows = useKeyRows({ theirs: hub?.keys ?? [], uses: hub !== null });
  if (ai.isPending || planUsage.isPending || status.isPending || keyRows.loading) return <SkeletonList rows={4} />;
  if (!ai.data) return <LoadFailed onRetry={() => void ai.refetch()} />;
  // One box: its groups keep the headers' own space, never the page's gap over it.
  return (
    <View>
      {hub ? (
        <Accounts hub={hub} own={own} keyRows={keyRows} held={hold !== null} may={may} />
      ) : (
        <OlderAccounts keyRows={keyRows} />
      )}
    </View>
  );
}

function Accounts({
  hub,
  own,
  keyRows,
  held,
  may,
}: {
  hub: AiHub;
  own: readonly PlanAccountUsage[];
  keyRows: ReturnType<typeof useKeyRows>;
  held: boolean;
  may: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const meId = useMeId() ?? "";
  const dir = useDirectory();
  const status = useAiStatus(orgId);
  const text = planMeterText(t, i18n.language);
  const blocks = hubBlocks(hub.accounts, meId);
  const { idle, asked } = idleAgents(dir.agents, status.data, meId);
  const listed = blocks.length + own.length + keyRows.rows.length > 0;
  // No AI at all: the empty place's button is the way in. With one here, a key too, it is the bar's "+", never both.
  const nothing = !listed && hub.keys.length === 0;
  const meter = (usage: PlanUsage | null) =>
    usage && planLine(usage, text) ? (
      <View style={styles.meter}>
        <PlanMeter usage={usage} compact />
      </View>
    ) : undefined;
  const accountRow = (logins: AiHubAccount[]) => {
    const a = leadLogin(logins);
    const stop = hubStop(t, a);
    const button = usesButton(t, {
      name: whoName(t, { account: a }).inline,
      count: accountAgentIds(logins).length,
      usable: a.status === "active" && !a.hold && a.rights.canUse,
    });
    return (
      <GroupedRow
        key={a.id}
        leading={<ProviderLogo id={a.provider ?? a.kind} size="row" off={a.status !== "active"} />}
        label={hubTitle(t, a)}
        labelLines={0}
        sub={accountFacts(t, a)}
        subLines={0}
        below={stop ? <StateLine {...stop} /> : meter(newestUsage(logins))}
        {...(button ? { action: { ...button, onPress: () => openWhoUses({ account: a.id }) } } : {})}
        chevron
        onPress={() => openAiAccount(a.id)}
      />
    );
  };
  const ownRow = (u: PlanAccountUsage) => {
    const button = usesButton(t, {
      name: whoName(t, { own: u }).inline,
      count: u.agents.filter((a) => a.now).length,
      usable: !u.signedOut,
    });
    return (
      <GroupedRow
        key={u.key}
        leading={<ProviderLogo id={u.provider ?? u.kind} size="row" off={u.signedOut} />}
        label={accountName(t, u)}
        labelLines={0}
        sub={[u.plan ? planName(u.plan) : null, u.mine ? null : accountWhose(t, u)].filter(Boolean).join(" · ")}
        subLines={0}
        below={u.signedOut ? <StateLine text={t("aiAccounts.useReason.signed_out")} tone="amber" /> : meter(u.usage)}
        {...(button
          ? {
              action: {
                ...button,
                onPress: () => openWhoUses({ own: { machineId: u.machineId, kind: u.kind } }),
              },
            }
          : {})}
        chevron
        onPress={() => openUsageAccount(u.key)}
      />
    );
  };
  /** An AI already here, else the first one, which ends asking who uses it with these checked. */
  const choose = () => {
    const [one] = asked;
    if (!hubHasAi(hub) || !one) openConnectAi({ add: "1" });
    else if (asked.length > 1) openAgentsAi(asked.map((a) => a.id));
    else if (isRightHand(one)) openRightHandSettings();
    else openAgentAi(one.id);
  };
  return (
    <View>
      {held ? <PlanHoldNote org={org} inset /> : null}
      <Notes blocks={blocks} />
      {nothing && !held ? (
        <FirstUse
          place="ai"
          size="panel"
          acts={may}
          label={t("aiFlow.title")}
          onPress={() => openConnectAi({ add: "1" })}
          {...(may ? {} : { copy: { title: "aiAccounts.page.emptyTitle", text: "aiAccounts.page.emptyViewer" } })}
        />
      ) : null}
      {listed ? (
        <GroupedList>
          {blocks.map(accountRow)}
          {own.map(ownRow)}
          {keyRows.rows}
          {idle.length > 0 ? (
            <GroupedRow
              icon="plug"
              label={t("aiFlow.none")}
              sub={joinNames(
                idle.map((a) => a.name),
                t,
              )}
              subLines={0}
              action={{ label: t("aiFlow.choose"), onPress: choose }}
            />
          ) : null}
        </GroupedList>
      ) : null}
      {keyRows.retry ? <LoadFailed onRetry={keyRows.retry} /> : null}
      {blocks.length > 0 ? <AtTheLimit hub={hub} /> : null}
    </View>
  );
}

/**
 * What needs a press on an account its agents use: signed out, the way back in (the viewer's own); at its limit, its
 * agents moved to the one of the viewer's with the most room.
 */
function Notes({ blocks }: { blocks: AiHubAccount[][] }) {
  const { t, i18n } = useTranslation();
  const { out, full } = hubNotes(blocks);
  const free = full?.free;
  const words = (name: string, state: string | null | undefined) => (
    <Text variant="small" tone="ink2">
      <Text variant="small" tone="ink" style={styles.name}>
        {name}
      </Text>{" "}
      {state}
    </Text>
  );
  return (
    <>
      {out ? (
        <Notice
          icon="plug"
          style={styles.note}
          action={{
            label: t(planOf(out.provider) ? "aiAccounts.page.newKey" : "aiAccounts.page.signInAgain"),
            onPress: () => openConnectAi({ again: out.id }),
          }}
        >
          {words(whoName(t, { account: out }).inline, t("aiAccounts.useReason.signed_out"))}
        </Notice>
      ) : null}
      {full ? (
        <Notice
          icon="pause"
          style={styles.note}
          {...(free
            ? {
                action: {
                  label: t("aiFlow.pass", {
                    count: full.agentIds.length,
                    name: whoName(t, { account: free }).inline,
                  }),
                  onPress: () => openWhoUses({ account: free.id }, full.agentIds),
                },
              }
            : {})}
        >
          {words(
            whoName(t, { account: full.account }).inline,
            planLine(full.usage, planMeterText(t, i18n.language))?.alert,
          )}
        </Notice>
      ) : null}
    </>
  );
}

/** "Quando uma conta chega no limite": the order its agents follow, and whether they may go on with the API key. */
function AtTheLimit({ hub }: { hub: AiHub }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const failed = useErrorToast();
  const fallback = useSetKeyFallback(orgId);
  const label = t("mobile.aiHub.keyFallback");
  return (
    <>
      <GroupedHeader>{t("aiFlow.limit.title")}</GroupedHeader>
      <GroupedList>
        {hub.order.length > 0 ? (
          <GroupedRow
            label={t("aiFlow.limit.next")}
            labelLines={0}
            sub={t("mobile.aiHub.order")}
            chevron
            onPress={openAccountOrder}
          />
        ) : null}
        <GroupedRow
          label={label}
          labelLines={0}
          hint={{ name: t("common.about", { label }), text: t("mobile.aiHub.keyFallbackHint") }}
          toggle={hub.keyFallback}
          disabled={!hub.canConfigure || fallback.isPending}
          onPress={() => fallback.mutate(!hub.keyFallback, { onError: failed })}
        />
      </GroupedList>
      {hub.canConfigure ? null : <GroupedFooter>{t("mobile.aiHub.keyFallbackLocked")}</GroupedFooter>}
    </>
  );
}

const styles = StyleSheet.create({
  meter: { paddingTop: SPACE[2] },
  name: { fontWeight: "600" },
  note: { marginBottom: SPACE[4] },
});
