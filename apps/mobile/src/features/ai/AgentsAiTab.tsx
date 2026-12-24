import type { Agent } from "@agenteschat/client";
import { useAgentAi, useAgents, useAiAccounts, useAiStatus } from "@agenteschat/client";
import { aiStateOf, maySetAgentAi } from "@agenteschat/client/lib/no-ai";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { WHO_SEARCH_FROM } from "@agenteschat/client/lib/who-uses";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { EmptyState, GroupedList, GroupedRow, ProviderLogo, SearchField, SkeletonList } from "@/ui";
import { openRightHandSettings } from "../right-hand/SettingsScreen";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useMeId } from "../shared/hooks";
import { openAgentAi } from "./AgentAiScreen";
import { openAgentsAi } from "./AgentSetupScreen";
import { agentLine, withPicks } from "./hub";
import { AgentLead, SelectAllRow } from "./WhoUses";

/*
 * IA e uso › Agentes on the phone, as the web's `AgentsAiTab`: each agent with the AI it thinks with, its row opening
 * where that changes. "Selecionar todos" over them checks every one the viewer may change, and the button docked under
 * the page changes them together.
 */

/**
 * The agents being chosen on Agentes, none while its rows open each one's AI. The screen holds it: its bar starts and
 * ends the choice, and the docked button goes on with it.
 */
export function useAgentPicks() {
  const { org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  // The team's right hand thinks with each person's own AI, which changes on its own page.
  const free = dir.agents.filter((a) => !isRightHand(a) && maySetAgentAi(a, meId, org));
  const chosen = picked ? free.filter((a) => picked.has(a.id)) : [];
  return {
    picking: picked !== null,
    /** The ones the viewer may change. */
    free,
    chosen,
    /** Checks or lets go of some, starting the choice when none is going on. */
    set: (ids: readonly string[], on: boolean) => setPicked((was) => withPicks(was ?? new Set(), ids, on)),
    stop: () => setPicked(null),
    /** On to the AI for the ones chosen; the rows are back to opening theirs once here again. */
    change: () => {
      const [one] = chosen;
      if (!one) return;
      if (chosen.length > 1) openAgentsAi(chosen.map((a) => a.id));
      else openAgentAi(one.id);
      setPicked(null);
    },
  };
}

type AgentPicks = ReturnType<typeof useAgentPicks>;

export function AgentsAiTab({ picks }: { picks: AgentPicks }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const agents = useAgents(orgId);
  const status = useAiStatus(orgId);
  const ai = useAiAccounts(orgId);
  const aiOf = useAgentAi(orgId);
  const [q, setQ] = useState("");
  if (agents.isPending || status.isPending || ai.isPending) return <SkeletonList rows={4} />;
  if (!agents.data) return <LoadFailed onRetry={() => void agents.refetch()} />;
  const all = agents.data.filter((a) => a.listed !== false);
  if (all.length === 0) return <EmptyState size="panel" icon="members" title={t("aiFlow.noAgents")} />;
  const query = q.trim().toLowerCase();
  const shown = all.filter((a) => !query || a.name.toLowerCase().includes(query));
  const free = new Set(picks.free.map((a) => a.id));
  const checked = new Set(picks.chosen.map((a) => a.id));
  // "Selecionar todos" is for the ones the search shows.
  const reach = shown.filter((a) => free.has(a.id)).map((a) => a.id);
  const row = (a: Agent) => {
    const hand = isRightHand(a);
    const now = aiOf(t, a);
    const none = aiStateOf(status.data, a.id) === "no_ai";
    const line = agentLine(t, { hand, none, text: now.text });
    const mine = free.has(a.id);
    const mark = none ? null : now.mark;
    return (
      <GroupedRow
        key={a.id}
        leading={<AgentLead agent={a} />}
        label={a.name}
        labelLines={0}
        sub={line.text}
        subLines={0}
        subTone={line.tone}
        {...(mark ? { valueLeading: <ProviderLogo id={mark} size="xs" /> } : {})}
        {...(picks.picking
          ? {
              checked: checked.has(a.id),
              many: true,
              disabled: !mine,
              onPress: () => picks.set([a.id], !checked.has(a.id)),
            }
          : hand || mine
            ? { chevron: true, onPress: () => (hand ? openRightHandSettings() : openAgentAi(a.id)) }
            : {})}
      />
    );
  };
  return (
    <>
      {all.length >= WHO_SEARCH_FROM ? (
        <SearchField raised value={q} onChangeText={setQ} placeholder={t("agentPage.work.brain.copy.search")} />
      ) : null}
      {shown.length === 0 ? (
        <NoResults
          title={t("agentPage.work.brain.copy.noMatch", { q: q.trim() })}
          label={t("filters.clearSearch")}
          onPress={() => setQ("")}
        />
      ) : (
        <GroupedList>
          {reach.length < 2 ? null : picks.picking ? (
            <SelectAllRow
              count={reach.filter((id) => checked.has(id)).length}
              total={reach.length}
              disabled={false}
              onChange={(on) => picks.set(reach, on)}
            />
          ) : (
            <GroupedRow
              icon="members"
              label={t("aiFlow.selectAll")}
              sub={t("aiFlow.agents", { count: reach.length })}
              onPress={() => picks.set(reach, true)}
            />
          )}
          {shown.map(row)}
        </GroupedList>
      )}
    </>
  );
}
