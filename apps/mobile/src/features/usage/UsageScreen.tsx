import type { UsageOverviewPeriod } from "@agenteschat/client";
import { useApi } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { useQueryClient } from "@tanstack/react-query";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import {
  KeyboardAwareScrollView,
  type KeyboardAwareScrollViewRef,
  KeyboardStickyView,
} from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import { Button, type HeaderAction, RefreshControl, Segmented, useTheme } from "@/ui";
import { DRAG_DISMISS, KeyboardBar, TOOLBAR_HEIGHT } from "@/ui/auth/AuthScaffold";
import { NavBarScrim, useScrolledBar } from "@/ui/navigation";
import { usePane } from "@/ui/pane";
import { SCREEN_X, SPACE } from "@/ui/rhythm";
import { ToastKeyboardLift } from "@/ui/Toast";
import { AccountsTab, useAddsAi } from "../ai/AccountsTab";
import { AgentsAiTab, useAgentPicks } from "../ai/AgentsAiTab";
import { openConnectAi } from "../ai/NoAiCard";
import { useAiAccountsOnScreen } from "../island/island";
import { usePersonalView } from "../settings/hooks";
import { useColors, useMeId, usePullRefresh } from "../shared/hooks";
import { BottomBar, PushedHeader } from "../shared/parts";
import { SheetHostProvider } from "../shared/SheetHost";
import { type AiUsageTab, restOffset, tabKeys } from "./logic";
import { MyUsageCard, PeopleList } from "./people";
import { UsageTab } from "./UsageTab";

/**
 * IA e uso, as the web's: the AIs there are (Contas), what each agent thinks with (Agentes), how much was used (Consumo)
 * and by whom (Pessoas, or one's own month), a tab each, with "Adicionar IA" in the bar over all of them. `opens`: the
 * tab its address asks for. A key's new value is asked in a sheet of this screen's.
 */
export function UsageScreen({ opens }: { opens: AiUsageTab }) {
  return (
    <SheetHostProvider>
      <AiAndUsage opens={opens} />
    </SheetHostProvider>
  );
}

function AiAndUsage({ opens }: { opens: AiUsageTab }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const { solo } = usePersonalView();
  const meId = useMeId();
  const qc = useQueryClient();
  const api = useApi();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const seesMoney = can(org, "view_usage");
  useAiAccountsOnScreen();
  // Looking at the plans: their usage is looked up again (it comes back as `machine.updated`).
  useEffect(() => {
    void api.machines.refreshAccountUsage(orgId).catch(() => undefined);
  }, [api, orgId]);
  const [tab, setTab] = useState(opens);
  const adds = useAddsAi();
  const picks = useAgentPicks();
  // Consumo opens on every account, this month (ADR 0296), and stays as it was left while another tab shows.
  const [period, setPeriod] = useState<UsageOverviewPeriod>("month");
  const [account, setAccount] = useState<string | null>(null);
  const scroll = useRef<KeyboardAwareScrollViewRef>(null);
  const pane = usePane() !== null;
  // Where the page rests at its top: picked from its row down the page, an account's view shows from its start.
  const rest = restOffset(Platform.OS === "ios", pane, useContext(HeaderHeightContext) ?? 0);
  const { reducedMotion } = useTheme();
  const pickAccount = useCallback(
    (key: string | null, top?: boolean) => {
      setAccount(key);
      if (top) scroll.current?.scrollTo({ y: rest, animated: !reducedMotion });
    },
    [rest, reducedMotion],
  );
  // A pull reads what the tab in view shows.
  const pull = usePullRefresh(() => {
    if (tab !== "people") void api.machines.refreshAccountUsage(orgId).catch(() => undefined);
    return Promise.allSettled(
      tabKeys(tab, orgId, meId ?? "").map((queryKey) => qc.refetchQueries({ queryKey, type: "active" })),
    );
  });
  // Android's bar takes the bars' tone once the page scrolls under it; in a pane (ADR 0212) the bar is the pane's.
  const onScroll = useScrolledBar(usePane() === null);
  const actions: HeaderAction[] = [
    ...(tab === "agents" && picks.free.length > 1
      ? [
          {
            icon: "checkc" as const,
            sf: "checkmark.circle" as const,
            label: t("team.list.bulk.select"),
            onPress: () => picks.set([], true),
          },
        ]
      : []),
    ...(adds
      ? [
          {
            icon: "plus" as const,
            sf: "plus" as const,
            label: t("aiFlow.title"),
            onPress: () => openConnectAi({ add: "1" }),
          },
        ]
      : []),
  ];
  const count = picks.chosen.length;
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={t("settings.section.usage")}
        {...(picks.picking ? { action: { label: t("common.cancel"), onPress: picks.stop } } : { actions })}
        solid={false}
        grouped
      />
      {/* The default budget's field: Salvar takes the first tap, and the field scrolls clear of the keyboard and its
          bar on both systems (with the keyboard library's provider on, Android no longer resizes the window). */}
      <KeyboardAwareScrollView
        ref={scroll}
        style={styles.screen}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        // A drag down the page takes the number pad with it, as every page with a field (as the drag starts on
        // Android, which has no "interactive").
        keyboardDismissMode={DRAG_DISMISS}
        bottomOffset={TOOLBAR_HEIGHT + 24}
        extraKeyboardSpace={TOOLBAR_HEIGHT}
        {...(onScroll ? { onScroll } : {})}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        // The docked button holds the home indicator's room itself.
        contentContainerStyle={[styles.in, { paddingBottom: (picks.picking ? 0 : insets.bottom) + SPACE[6] }]}
      >
        <Segmented
          wide="fit"
          size="page"
          value={tab}
          onChange={(key) => {
            setTab(key as AiUsageTab);
            picks.stop();
          }}
          items={[
            { key: "accounts", label: t("aiFlow.tabs.accounts") },
            { key: "agents", label: t("aiFlow.tabs.agents") },
            { key: "usage", label: t("aiFlow.tabs.usage") },
            // Alone in a personal workspace there are no people to tell apart.
            ...(!solo || opens === "people"
              ? [{ key: "people", label: t(seesMoney ? "peopleUsage.tabs.people" : "peopleUsage.tabs.mine") }]
              : []),
          ]}
        />
        {tab === "accounts" ? (
          <AccountsTab />
        ) : tab === "agents" ? (
          <AgentsAiTab picks={picks} />
        ) : tab === "usage" ? (
          <UsageTab period={period} onPeriod={setPeriod} account={account} onAccount={pickAccount} />
        ) : seesMoney ? (
          <PeopleList />
        ) : (
          <MyUsageCard />
        )}
      </KeyboardAwareScrollView>
      {picks.picking ? (
        <KeyboardStickyView offset={{ opened: insets.bottom }}>
          <ToastKeyboardLift lift={insets.bottom}>
            <BottomBar bottom={insets.bottom} ridesKeyboard>
              <Button
                variant="primary"
                wide
                label={count > 0 ? t("agentsBulk.aiFor", { count }) : t("team.list.bulk.ai")}
                disabled={count === 0}
                onPress={picks.change}
              />
            </BottomBar>
          </ToastKeyboardLift>
        </KeyboardStickyView>
      ) : (
        <NavBarScrim color={c.grouped} />
      )}
      {/* iOS's number pad has no return key: Done over it closes it. Android's has its own done key. */}
      {tab === "usage" ? <KeyboardBar arrows={false} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: SCREEN_X, paddingTop: SPACE[2], gap: SPACE[4] },
});
