import type { PlanAccountUsage, PlanUseKind } from "@agenteschat/client";
import { useAiAccounts, useApi, usePlanUsage } from "@agenteschat/client";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { formatTokensShort, formatUsd } from "@agenteschat/client/lib/format";
import {
  accountKinds,
  accountName,
  accountShares,
  accountWhere,
  groupUsageAccounts,
  noWindowsText,
  planMeterText,
  shareCells,
  splitUsage,
} from "@agenteschat/client/lib/plan-usage";
import { planName } from "@agenteschat/client/lib/plans";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { planState } from "@agenteschat/ui/plan-state";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import {
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  RefreshControl,
  SkeletonList,
  Text,
} from "@/ui";
import { router } from "@/ui/navigation";
import { CreditsRow } from "../ai/parts";
import { useOpenDm } from "../new/useOpenDm";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, usePullRefresh } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { PushedHeader } from "../shared/parts";
import { PlanMeter, PlanModels } from "./parts";

/*
 * A plan account's usage (ADR 0063), pushed from its page or, for a computer's own sign-in, from its row on Contas, as
 * the web's open `AccountRow`: every window with when it renews and its quotas per model; behind one "Detalhes" row,
 * each agent with its part (a row to that agent's usage), what the use was for, the month's tokens, its address and
 * computer.
 */

/** Opens an account's usage by its key (one person's logins of one account are one). */
export const openUsageAccount = (key: string) => router.push(`/usage-account?key=${encodeURIComponent(key)}` as never);

export function UsageAccountScreen({ accountKey }: { accountKey: string }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const api = useApi();
  const usage = usePlanUsage(orgId);
  const mine = useAiAccounts(orgId);
  // A pull asks the plans for their usage again and reads the account's windows again.
  const pull = usePullRefresh(() => {
    void api.machines.refreshAccountUsage(orgId).catch(() => undefined);
    return Promise.allSettled([usage.refetch(), mine.refetch()]);
  });
  const accounts = usage.data ? groupUsageAccounts(usage.data.accounts, mine.data) : [];
  // A computer's own sign-in may be read as one with an account on the same seat: Contas opens it by its own key.
  const account = [...accounts, ...(usage.data?.accounts ?? [])].find((a) => a.key === accountKey);
  const several = new Set(accounts.map((a) => a.machineId)).size > 1;
  const subtitle = [
    account?.plan ? planName(account.plan) : null,
    account?.signedOut ? t("usageViews.signedOut") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={account ? accountName(t, account) : t("settings.section.usage")}
        subtitle={subtitle || undefined}
        solid={false}
        grouped
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        contentContainerStyle={[styles.in, { paddingBottom: insets.bottom + 24 }]}
      >
        {usage.isLoading ? (
          <SkeletonList rows={3} />
        ) : !account ? (
          <LoadFailed onRetry={() => void usage.refetch()} />
        ) : (
          <Detail account={account} money={usage.data?.money === true} several={several} />
        )}
      </ScrollView>
    </View>
  );
}

function Detail({ account, money, several }: { account: PlanAccountUsage; money: boolean; several: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory();
  const text = planMeterText(t, i18n.language);
  // What most people never need waits behind one row, as the web's "Detalhes"; the bars split by agent only while the
  // agents that explain the colours are open under them.
  const [details, setDetails] = useState(false);
  const shares = accountShares(account);
  const window = shares.window ? text.short(shares.window) : null;
  const computer = several ? computerNameOf(t, org?.name ?? "", account.machineName, isPersonal(org)) : null;
  const where = accountWhere(t, account, computer);
  const tokens = t("usageViews.monthTokens", { tokens: formatTokensShort(t, i18n.language, account.monthTokens) });
  const priced = money && typeof account.equivalentUsd === "number";
  const near = account.usage ? planState(account.usage).state !== "ok" : false;
  // Every agent, biggest share first: open, nothing left folded.
  const agents = [...shares.shown, ...shares.rest];
  const kinds = accountKinds(account);
  const hasDetails = agents.length > 0 || kinds.length > 0 || account.monthTokens > 0 || Boolean(where);
  return (
    <>
      <GroupedHeader
        {...(account.usage
          ? { hint: { name: t("common.about", { label: t("agentPage.tabs.usage") }), text: t("usageViews.estimate") } }
          : {})}
      >
        {t("agentPage.tabs.usage")}
      </GroupedHeader>
      <GroupedList>
        <View style={styles.meter}>
          {account.usage ? (
            <>
              <PlanMeter
                plain
                usage={
                  details
                    ? splitUsage(account.usage, (id) => gradientOf(agentLook(dir.agentById.get(id)).color))
                    : account.usage
                }
              />
              <PlanModels usage={account.usage} provider={account.provider} />
            </>
          ) : (
            <Text variant="footnote" tone="muted">
              {noWindowsText(t, account)}
            </Text>
          )}
        </View>
        {hasDetails ? (
          <GroupedRow
            icon={details ? "up" : "down"}
            label={t("common.details")}
            onPress={() => setDetails((d) => !d)}
          />
        ) : null}
      </GroupedList>
      {near ? <HandoffNudge account={account} /> : null}
      {details ? (
        <>
          {agents.length > 0 ? (
            <>
              <GroupedHeader>{t("shell.agents")}</GroupedHeader>
              <GroupedList>
                {agents.map((a) => {
                  const cells = shareCells(t, i18n.language, window, a);
                  return (
                    <GroupedRow
                      key={a.agentId}
                      leading={<AgentFace agentId={a.agentId} size={GROUPED_ROW.lead} live={false} />}
                      label={dir.agentById.get(a.agentId)?.name ?? a.name}
                      labelLines={0}
                      {...(cells.tokens ? { sub: cells.tokens } : {})}
                      {...(cells.share ? { value: cells.share } : {})}
                      chevron
                      onPress={() => router.push(`/agent-usage/${a.agentId}` as never)}
                    />
                  );
                })}
              </GroupedList>
            </>
          ) : null}
          {kinds.length > 0 ? (
            <>
              <GroupedHeader>{t("usage.kinds.label")}</GroupedHeader>
              <GroupedList>
                {kinds.map((k) => {
                  const cells = shareCells(t, i18n.language, window, { share: k.percent, tokens: k.tokens });
                  return (
                    <GroupedRow
                      key={k.kind}
                      icon={KIND_ICONS[k.kind]}
                      label={t(`usage.kinds.${k.kind}`)}
                      {...(cells.tokens ? { sub: cells.tokens } : {})}
                      {...(cells.share ? { value: cells.share } : {})}
                    />
                  );
                })}
              </GroupedList>
            </>
          ) : null}
          {account.monthTokens > 0 ? (
            priced ? (
              <GroupedFooter
                hint={{
                  name: t("common.about", { label: t("usageViews.apiPrice") }),
                  text: t("usageViews.apiPriceHint"),
                }}
              >
                {`${tokens} · ${t("usageViews.equivalent", { amount: formatUsd(i18n.language, account.equivalentUsd ?? 0) })}`}
              </GroupedFooter>
            ) : (
              <GroupedFooter>{tokens}</GroupedFooter>
            )
          ) : null}
          {where ? <GroupedFooter>{where}</GroupedFooter> : null}
        </>
      ) : null}
      {account.accountId === null && account.kind === "codex" && !account.provider ? (
        <>
          <View style={styles.gap} />
          <CreditsRow
            target={{ machineId: account.machineId }}
            on={account.usage?.creditsOn === true}
            mine={account.mine}
          />
        </>
      ) : null}
    </>
  );
}

// The web's swap, person and routines; a routine is a clock on the phone (`intent.ts`).
const KIND_ICONS = { handoffs: "swap", people: "person", routines: "clock" } as const satisfies Record<
  PlanUseKind,
  string
>;

/**
 * Near or at the limit, when handoffs led the week: one line on why and a row that opens the DM with the agent that
 * took most of it, ready to type, as the web's `HandoffNudge`. Far from the limit it would only be noise.
 */
function HandoffNudge({ account }: { account: PlanAccountUsage }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const openDm = useOpenDm();
  const target = account.hint ? dir.agentById.get(account.hint.agentId) : undefined;
  if (!target) return null;
  return (
    <>
      <GroupedFooter>{t("usage.hint.handoffs")}</GroupedFooter>
      <View style={styles.gap} />
      <GroupedList>
        <GroupedRow
          icon="chat"
          label={t("usage.hint.message", { name: target.name })}
          chevron
          onPress={() => void openDm({ agentId: target.id }, { compose: true })}
        />
      </GroupedList>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: 16, paddingTop: 8 },
  // The bars in a grouped row, on its edges.
  meter: { paddingHorizontal: GROUPED_ROW.padX, paddingVertical: 12, gap: 10 },
  // A list without a header: the room of one above it.
  gap: { height: 14 },
});
