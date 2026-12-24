import type { UsageOverview, UsageOverviewPeriod } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { USAGE_PERIODS } from "@agenteschat/client/lib/person-usage";
import {
  accountLost,
  type OverviewSource,
  outlookSource,
  overviewSources,
  sourceNote,
  sourcePickLine,
} from "@agenteschat/client/lib/usage-overview";
import { firstDay, statusLine } from "@agenteschat/client/lib/usage-parts";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, IconButton, Refreshing, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { openConnectAi } from "../ai/NoAiCard";
import { useColors } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { AccountRows, SourceLogo } from "./AccountRows";
import { BurnChart } from "./BurnChart";
import { ALL_ACCOUNTS, shownAccount } from "./logic";
import { Period } from "./Period";
import { PlanMeter, UsageCard } from "./parts";
import { UsageShare } from "./UsageShare";

const ANDROID = Platform.OS === "android";

/*
 * Uso's overview on the phone (ADR 0296, addendum of 2026-12-23), as the web's `UsageOverview`: every account or one,
 * and a period, picked at its top. Whether the agents' AI lasts, in a line; then the period as one page: its number,
 * its days and who used them, by agent, by model or by account. One account opens with its limits now. The period's
 * pictures and its story (`UsageShare`, `RecapScreen`) are of every account.
 */
export function UsageOverviewCards({
  view,
  busy,
  period,
  onPeriod,
  account,
  onAccount,
}: {
  view: UsageOverview;
  /** The last view's numbers stand in while the next period's or account's load. */
  busy: boolean;
  period: UsageOverviewPeriod;
  onPeriod: (p: UsageOverviewPeriod) => void;
  account: string | null;
  /** Every account (null) or one; `top`: picked down the page, whose view then starts at the page's top. */
  onAccount: (key: string | null, top?: boolean) => void;
}) {
  const { t } = useTranslation();
  const sources = useMemo(() => overviewSources(t, view.sources ?? []), [t, view.sources]);
  // An account that is gone (removed since it was picked) shows every account again.
  const lost = accountLost(account, view, busy, sources);
  useEffect(() => {
    if (lost) onAccount(null);
  }, [lost, onAccount]);
  const shown = shownAccount(view, sources);
  const open = (key: string) => onAccount(key, true);
  return (
    <>
      <Choices sources={sources} account={account} onAccount={onAccount} period={period} onPeriod={onPeriod} />
      <Refreshing busy={busy} label={t("common.loading")}>
        <View style={styles.body}>
          <Status view={view} source={shown} onDetails={open} />
          {shown ? <Limits view={view} source={shown} /> : null}
          {view.tokens > 0 ? (
            // The finger's day and the one alone on the page start over with another period or account.
            <Period
              key={`${view.period}:${view.from}:${view.account ?? ""}`}
              view={view}
              sources={shown ? [] : sources}
              onAccount={open}
              aside={!shown && !firstDay(view) ? <Tell view={view} /> : null}
            />
          ) : (
            <UsageCard>
              <EmptyState size="inline" title={t("usageOverview.empty")} />
              {!shown && sources.length > 0 ? <AccountRows sources={sources} total={0} onPick={open} /> : null}
            </UsageCard>
          )}
        </View>
      </Refreshing>
    </>
  );
}

/** The web's toolbar: the period, and every account or one, each picked in the app's picker. */
function Choices({
  sources,
  account,
  onAccount,
  period,
  onPeriod,
}: {
  sources: OverviewSource[];
  account: string | null;
  onAccount: (key: string | null) => void;
  period: UsageOverviewPeriod;
  onPeriod: (p: UsageOverviewPeriod) => void;
}) {
  const { t } = useTranslation();
  const picked = account === null ? null : (sources.find((s) => s.key === account) ?? null);
  const pickAccount = () =>
    void pickOne({
      title: t("usageOverview.pick.label"),
      value: account ?? ALL_ACCOUNTS,
      options: [
        { key: ALL_ACCOUNTS, label: t("usageOverview.pick.all"), leading: { kind: "icon", name: "apps" } },
        ...sources.map((s) => ({
          key: s.key,
          label: s.name,
          labelLines: 0,
          sub: sourcePickLine(s) ?? undefined,
          subLines: 0,
          leading:
            s.type === "api"
              ? ({ kind: "icon", name: "key" } as const)
              : ({ kind: "node", node: <SourceLogo source={s} size="row" /> } as const),
        })),
      ],
    }).then((key) => {
      if (key !== null) onAccount(key === ALL_ACCOUNTS ? null : key);
    });
  const pickPeriod = () =>
    void pickOne({
      title: t("peopleUsage.periodLabel"),
      value: period,
      options: USAGE_PERIODS.map((p) => ({ key: p, label: t(`peopleUsage.period.${p}`) })),
    }).then((key) => {
      if (key) onPeriod(key as UsageOverviewPeriod);
    });
  return (
    <View style={styles.choices}>
      <Button
        variant="secondary"
        size="sm"
        expanded={false}
        label={t(`peopleUsage.period.${period}`)}
        hint={t("peopleUsage.periodLabel")}
        onPress={pickPeriod}
      />
      {sources.length > 0 ? (
        <Button
          variant="secondary"
          size="sm"
          expanded={false}
          wrap
          label={picked?.name ?? t("usageOverview.pick.all")}
          hint={t("usageOverview.pick.label")}
          onPress={pickAccount}
        />
      ) : null}
    </View>
  );
}

/** The period told: its story to watch and its pictures to share. */
function Tell({ view }: { view: UsageOverview }) {
  const { t } = useTranslation();
  const [sharing, setSharing] = useState(false);
  return (
    <View style={styles.tell}>
      <IconButton
        icon="play"
        small
        label={t("usageShare.recap")}
        onPress={() => router.push({ pathname: "/usage-recap", params: { period: view.period } })}
      />
      <IconButton icon="share" small label={t("usageShare.title")} onPress={() => setSharing(true)} />
      <UsageShare view={view} picture={sharing ? "city" : null} onClose={() => setSharing(false)} />
    </View>
  );
}

/** Whether the AI lasts, in a line on the page; of an account with no answer to give, why. */
function Status({
  view,
  source,
  onDetails,
}: {
  view: UsageOverview;
  source: OverviewSource | null;
  onDetails: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const c = useColors();
  const { outlook } = view;
  if (!outlook) {
    const note = source && sourceNote(t, source);
    return note ? (
      <Text variant="small" tone="ink2" style={styles.status}>
        {note}
      </Text>
    ) : null;
  }
  const words = statusLine(t, i18n.language, outlook, source ? 1 : 1 + view.accounts.length);
  const bad = words.short || words.at;
  const connects =
    words.short && outlook.kind === "plan" && (can(org, "manage_credentials") || can(org, "create_agents"));
  const about = source || !bad ? null : outlookSource(view);
  return (
    <View style={styles.status} accessibilityLabel={t("usageOverview.situation")}>
      <Text variant="small" tone="ink2">
        <Text variant="small" style={[styles.bold, { color: bad ? c.danger : c.ok }]}>
          {words.state}
        </Text>
        {`  ${words.line}`}
      </Text>
      {connects || about ? (
        <View style={styles.acts}>
          {connects ? (
            <Button
              variant="secondary"
              size="sm"
              label={t("usageOverview.connect")}
              onPress={() => openConnectAi({ add: "1" })}
            />
          ) : null}
          {about ? (
            <Button variant="text" size="sm" label={t("usageOverview.details")} onPress={() => onDetails(about)} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** One account's limits now, and its window so far and at this pace. */
function Limits({ view, source }: { view: UsageOverview; source: OverviewSource }) {
  const { t, i18n } = useTranslation();
  const usage = source.account ? source.usage : null;
  const { outlook } = view;
  if (!usage && !outlook) return null;
  const why = outlook ? statusLine(t, i18n.language, outlook, 1).why.join(" ") : "";
  return (
    <UsageCard title={t("usageOverview.limits")}>
      {why ? (
        <Text variant="small" tone="muted">
          {why}
        </Text>
      ) : null}
      {usage ? <PlanMeter usage={usage} /> : null}
      {outlook ? <BurnChart key={outlook.start} outlook={outlook} /> : null}
    </UsageCard>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: "600" },
  // A long account's name takes a line of its own under the period.
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // On the card's first line, its icons on the card's own edge: the room around them hangs out of the line.
  tell: {
    flexDirection: "row",
    alignItems: "center",
    gap: ANDROID ? 0 : 8,
    marginVertical: -12,
    marginRight: ANDROID ? -12 : -8,
  },
  body: { gap: 16 },
  // On the page's ground, its words on the cards' own edge.
  status: { paddingHorizontal: 16, gap: 8 },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 8 },
});
