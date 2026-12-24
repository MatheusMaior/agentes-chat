import { type Agent, useAgentAccess } from "@agenteschat/client";
import { levelOf, resourcesOf } from "@agenteschat/client/lib/access-levels";
import { canTalk } from "@agenteschat/client/lib/audience";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GROUPED_ROW, GroupedFooter, GroupedList, GroupedRow, SearchField, Text, useTheme } from "@/ui";
import { AgentFace } from "../shared/Face";
import { NoResults } from "../shared/FirstUse";
import { useDirectory, useOrgId } from "../shared/hooks";
import { goBack, PushedHeader } from "../shared/parts";
import { chooseAgent, useAgentPick } from "./agent-pick";
import { AGENT_SEARCH_FROM, agentsMatching } from "./logic";

/**
 * An agent to pick, pushed from a form (ADR 0135; screens, never sheets): New widget's "Who looks after it", a
 * routine's agent, the agent a plan is for. The agents the person can talk to (every agent with `everyone`, only
 * those given with `ids`), each with its face, name, role
 * and the connected apps it reads, the current one checked. A search field past a handful of agents. Choosing one
 * goes back to the form at once.
 */
export function AgentPickScreen() {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const pick = useAgentPick();
  const [query, setQuery] = useState("");
  const everyone = pick?.everyone === true;
  const ids = pick?.ids;
  const agents = useMemo(() => {
    if (ids) return ids.flatMap((id) => dir.agentById.get(id) ?? []);
    return everyone ? dir.agents : dir.agents.filter((a) => canTalk(a));
  }, [dir.agents, dir.agentById, everyone, ids]);
  const note = pick?.note ?? t("mobile.dashboards.agentPick.note");
  const shown = useMemo(() => agentsMatching(agents, query), [agents, query]);
  // Opened with no card under it (its address on its own): nothing to pick for.
  useEffect(() => {
    if (!pick) goBack();
  }, [pick]);
  const choose = (id: string) => {
    chooseAgent(id);
    goBack();
  };
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader title={pick?.title ?? t("dashboards.newWidget.who")} solid={false} grouped />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={[styles.in, { paddingBottom: 24 + insets.bottom }]}
      >
        {agents.length >= AGENT_SEARCH_FROM ? (
          <View style={styles.search}>
            <SearchField
              value={query}
              onChangeText={setQuery}
              placeholder={t("mobile.dashboards.agentPick.search")}
              accessibilityLabel={t("mobile.dashboards.agentPick.search")}
            />
          </View>
        ) : null}
        {pick && shown.length > 0 ? (
          <GroupedList>
            {shown.map((a) => (
              <AgentRow key={a.id} agent={a} checked={a.id === pick.agentId} onPress={() => choose(a.id)} />
            ))}
          </GroupedList>
        ) : null}
        {pick && shown.length === 0 && !dir.loading ? (
          agents.length === 0 ? (
            <Text variant="footnote" tone="faint" style={styles.empty}>
              {t("dashboards.newWidget.noAgents")}
            </Text>
          ) : (
            <NoResults
              title={t("common.noMatch", { q: query.trim() })}
              label={t("filters.clearSearch")}
              onPress={() => setQuery("")}
            />
          )
        ) : null}
        {pick && shown.length > 0 && note ? <GroupedFooter>{note}</GroupedFooter> : null}
      </ScrollView>
    </View>
  );
}

/**
 * An agent: its face, its name, and under the name its role and the apps it reads on one line (a face beside four
 * lines owned the row and squeezed the words; under the radio they lost the name's edge), the apps named in words.
 */
function AgentRow({ agent, checked, onPress }: { agent: Agent; checked: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const apps = useAgentApps(agent.id);
  const reads =
    apps.length > 0
      ? t("mobile.dashboards.agentPick.reads", { apps: apps.map((a) => a.label).join(", ") })
      : t("mobile.dashboards.agentPick.noApps");
  return (
    <GroupedRow
      leading={<AgentFace agentId={agent.id} size={GROUPED_ROW.lead} live={false} />}
      label={agent.name}
      sub={[agent.role.trim(), reads].filter(Boolean).join(" · ")}
      subLines={2}
      checked={checked}
      onPress={onPress}
    />
  );
}

/** The connected apps an agent may use (its connector grants), as the agent's page lists them. */
function useAgentApps(agentId: string) {
  const orgId = useOrgId();
  const access = useAgentAccess(orgId, agentId);
  return useMemo(() => {
    if (!access.data) return [];
    return resourcesOf(access.data)
      .filter((r) => r.kind === "connector" && levelOf(r) !== "none")
      .map((r) => ({ key: r.id, label: r.label }));
  }, [access.data]);
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: 16, paddingTop: 4 },
  search: { paddingBottom: 12 },
  empty: { textAlign: "center", paddingVertical: 24 },
});
