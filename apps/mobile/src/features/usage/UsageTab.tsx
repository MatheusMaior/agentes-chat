import type { OrgPlanUsage, UsageOverviewPeriod, UsageReport } from "@agenteschat/client";
import {
  useComposioUsage,
  usePlanUsage,
  useSettings,
  useUpdateSettings,
  useUsageOverview,
  useUsageReport,
  useWorkspaceUsesApi,
} from "@agenteschat/client";
import { composioUsageText, showsComposioUsage } from "@agenteschat/client/lib/composio";
import { formatPercent, formatShortDate, formatUsd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { apiBudgetShare, budgetLevel } from "@agenteschat/client/lib/plan-usage";
import { parseAmount } from "@agenteschat/client/lib/text";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { useIsFocused } from "expo-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  fieldText,
  MEDIA_ROW,
  MediaRow,
  RowPressable,
  SkeletonList,
  Text,
  useFontScale,
  useTheme,
  useToast,
} from "@/ui";
import { useContentWidth } from "@/ui/pane";
import { SPACE } from "@/ui/rhythm";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useErrorToast } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { compactUsage } from "./logic";
import { UsageOverviewCards } from "./overview";
import { Meter, openAgentUsage, UsageCard } from "./parts";

/*
 * IA e uso › Consumo on the phone, as the web's (ADR 0063, 0296): every account or one, whether the agents' AI lasts
 * until it renews and how much was used (`UsageOverviewCards`), then what bills per use (the API per agent, its spend by
 * kind, the default budget), only once the workspace uses the API (`workspaceUsesApi`), and Composio's calls. Money only
 * where the server sent it.
 */

/** Consumo's cards. The screen keeps the period and the account, so they stay while another tab shows. */
export function UsageTab({
  period,
  onPeriod,
  account,
  onAccount,
}: {
  period: UsageOverviewPeriod;
  onPeriod: (period: UsageOverviewPeriod) => void;
  account: string | null;
  onAccount: (key: string | null, top?: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const allowed = can(org, "view_usage");
  // The screen mounts this tab only while selected. The app focus manager suspends polling in the background.
  const refresh = useIsFocused();
  const usesApi = useWorkspaceUsesApi(orgId, refresh);
  const usage = usePlanUsage(orgId, true, refresh);
  const report = useUsageReport(orgId, allowed && usesApi, refresh);
  // Calls, not money: every member sees them (ADR 0107 §7).
  const composio = useComposioUsage(orgId);
  const overview = useUsageOverview(orgId, period, account, refresh);
  return (
    <>
      {/* Mount the plots at full opacity. An entering animation interrupted by the first layout can hide them. */}
      {overview.data ? (
        <UsageOverviewCards
          view={overview.data}
          busy={overview.isPlaceholderData}
          period={period}
          onPeriod={onPeriod}
          account={account}
          onAccount={onAccount}
        />
      ) : overview.isLoading ? (
        <SkeletonList rows={3} />
      ) : (
        <LoadFailed onRetry={() => void overview.refetch()} />
      )}
      {usesApi ? <ApiCard data={usage.data} /> : null}
      {composio.data && showsComposioUsage(composio.data) ? (
        <UsageCard icon="chart" title={composioUsageText(t, i18n.language, composio.data)}>
          {null}
        </UsageCard>
      ) : null}
      {allowed && usesApi && report.data ? <SpendCard report={report.data} /> : null}
      {allowed && usesApi ? <DefaultBudgetCard /> : null}
    </>
  );
}

/**
 * The API per agent this month (the web's card): each one's share of its budget in bold at the end of its line, amber
 * from the gateway's warning and red at the stop (`budgetLevel`), the bar in the agent's colour under it and the money
 * where the server sent it. What the bar is goes behind the title's ⓘ.
 */
function ApiCard({ data }: { data: OrgPlanUsage | undefined }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const { colors: c, scheme } = useTheme();
  if (!data?.api.length) return null;
  const title = t("usageViews.api.title");
  return (
    <UsageCard
      icon="lock"
      title={title}
      hint={{ name: t("common.about", { label: title }), text: t("usageViews.api.hint") }}
    >
      <View>
        {data.api.map((a, i) => {
          const agent = dir.anyAgent(a.agentId);
          const name = agent?.name ?? a.name;
          const percent = apiBudgetShare(a);
          const [light, deep] = gradientOf(agentLook(agent).color);
          return (
            <RowPressable
              hold
              key={a.agentId}
              onPress={() => openAgentUsage(a.agentId)}
              accessibilityRole="button"
              style={[styles.row, i > 0 && { borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth }]}
            >
              {/* The face on the name's line, the bar and the money under them at the row's width. */}
              <MediaRow
                size="row"
                face={<AgentFace agentId={a.agentId} size={MEDIA_ROW.row.face} live={false} />}
                name={name}
                end={
                  <Text
                    variant="subhead"
                    style={[styles.bold, styles.tabular, { color: c[BUDGET_TONE[budgetLevel(percent) ?? "ok"]] }]}
                  >
                    {formatPercent(i18n.language, percent)}
                  </Text>
                }
              >
                <Meter
                  value={Math.min(100, percent)}
                  label={t("settings.usageAgentMeter", { name })}
                  color={scheme === "dark" ? light : deep}
                />
                {a.costUsd !== undefined && a.budgetUsd !== undefined ? (
                  <Text variant="small" tone="muted" style={styles.tabular}>
                    {t("settings.usageAgentLine", {
                      spent: formatUsd(i18n.language, a.costUsd),
                      budget: formatUsd(i18n.language, a.budgetUsd),
                    })}
                  </Text>
                ) : null}
              </MediaRow>
            </RowPressable>
          );
        })}
      </View>
    </UsageCard>
  );
}

/** A budget's share in the plan meters' tones: ink, amber near the stop, red at it. */
const BUDGET_TONE = { ok: "ink", almost: "warn", over: "danger" } as const;

/** What the API cost this month by kind of work. Narrower than the web's: the figures under their kind when tight. */
function SpendCard({ report }: { report: UsageReport }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const compact = compactUsage(useContentWidth(), useFontScale());
  return (
    <UsageCard icon="chart" title={t("settings.usageTitle")}>
      <Text variant="small" tone="muted">
        {t("settings.usageTotal", {
          amount: formatUsd(i18n.language, report.totalUsd),
          since: formatShortDate(i18n.language, report.since),
        })}
      </Text>
      <View>
        {report.byKind.map((k, i) => (
          <View
            key={k.kind}
            style={[
              styles.kind,
              !compact && styles.inline,
              i > 0 && { borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <Text variant="subhead" tone="ink" style={!compact && styles.grow}>
              {t(`settings.kinds.${k.kind}`)}
            </Text>
            <View style={[styles.inline, compact && styles.wrap]}>
              <Text variant="small" tone="muted" style={styles.tabular}>
                {t("settings.usageCalls", { count: k.calls })}
              </Text>
              <Text variant="subhead" tone="ink2" style={[styles.tabular, !compact && styles.amount]}>
                {formatUsd(i18n.language, k.costUsd)}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </UsageCard>
  );
}

/** The budget of every agent without its own (the web's card); members only ever see percentages of it. */
function DefaultBudgetCard() {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const settings = useSettings(orgId);
  const update = useUpdateSettings(orgId);
  const toast = useToast();
  const failed = useErrorToast();
  const { colors: c, shadows } = useTheme();
  const editable = can(org, "configure");
  const saved = settings.data?.defaultAgentBudgetUsd;
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  // What the person typed, until it saves; the saved amount otherwise. A refusal keeps what they typed.
  const [typed, setTyped] = useState<string | null>(null);
  const value = typed ?? (saved === undefined ? "" : number.format(saved));
  const amount = parseAmount(value);
  const invalid = value.trim() !== "" && !(amount > 0);
  const dirty = saved !== undefined && amount > 0 && amount !== saved;
  const save = () => {
    if (!dirty || update.isPending) return;
    // The number pad has no return key of its own: saving puts it away.
    Keyboard.dismiss();
    update.mutate(
      { defaultAgentBudgetUsd: amount },
      {
        onSuccess: () => {
          setTyped(null);
          toast({ title: t("settings.defaultBudgetSaved"), icon: "check" });
        },
        onError: failed,
      },
    );
  };
  return (
    <UsageCard icon="lock" title={t("settings.defaultBudgetTitle")}>
      <View style={styles.budget}>
        <Text variant="small" tone="ink2" style={styles.bold}>
          {t("settings.defaultBudget")}
        </Text>
        <TextInput
          value={value}
          onChangeText={setTyped}
          keyboardType="decimal-pad"
          returnKeyType="done"
          editable={editable && saved !== undefined}
          accessibilityLabel={t("settings.defaultBudget")}
          style={[styles.input, { color: c.ink, backgroundColor: c.bg, boxShadow: `${shadows.e1}, ${shadows.top}` }]}
        />
        <Text variant="small" tone={invalid ? "danger" : "muted"}>
          {invalid ? t("agent.budgetInvalid") : t("settings.defaultBudgetHelp")}
        </Text>
        {editable ? (
          <View style={styles.start}>
            <Button
              size="sm"
              variant="primary"
              label={t("common.save")}
              disabled={!dirty}
              loading={update.isPending}
              onPress={save}
            />
          </View>
        ) : null}
      </View>
    </UsageCard>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  row: { paddingVertical: SPACE[3] },
  kind: { gap: SPACE[1], paddingVertical: SPACE[3] },
  inline: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  wrap: { flexWrap: "wrap", justifyContent: "space-between", rowGap: SPACE[1] },
  amount: { minWidth: 64, textAlign: "right" },
  budget: { gap: SPACE[2] },
  input: {
    minHeight: 46,
    borderRadius: 13,
    paddingHorizontal: SPACE[4],
    paddingVertical: SPACE[2],
    ...fieldText("body"),
  },
  start: { alignSelf: "flex-start" },
});
