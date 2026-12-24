import {
  type Agent,
  type AgentSetup,
  type AgentSetupResult,
  aiLists,
  currentOf,
  keys,
  useAgentAi,
  useAgentBrain,
  useAgentsBulk,
  useAiAccounts,
  useApi,
  useSetupPreview,
} from "@agenteschat/client";
import {
  autonomyName,
  changes,
  setupOfBrain,
  setupOutcome,
  setupResultLine,
  sortedResults,
  takers,
} from "@agenteschat/client/lib/agent-setup";
import { setupsBefore } from "@agenteschat/client/lib/agents-bulk";
import { type AiChoice, aiChoiceRows, aiChoiceSetup, aiChoiceStart } from "@agenteschat/client/lib/ai-choice";
import { setupPlanOpens, setupPlanQuestion } from "@agenteschat/client/lib/audience";
import { firstName } from "@agenteschat/client/lib/format";
import { hasAiToAdd } from "@agenteschat/client/lib/no-ai";
import { accountPlan } from "@agenteschat/client/lib/plans";
import { WHO_SEARCH_FROM } from "@agenteschat/client/lib/who-uses";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, GroupedHeader, GroupedList, GroupedRow, SearchField, SkeletonList, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useBulkToast } from "../agents/bulk-toast";
import { confirmQuestion } from "../chat/ReachLines";
import { Gap, SettingsPage } from "../settings/parts";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useEndOnce, useMeId } from "../shared/hooks";
import { advancedOf } from "./AgentAdvancedScreen";
import { AiChoiceFields, addAiExtra } from "./AiChoice";
import { choiceInLine, withPicks } from "./hub";
import { setupWords } from "./logic";
import { openConnectAi } from "./NoAiCard";
import { usePlanHold } from "./parts";
import { AgentLead, PlanAnswers, SelectAllRow } from "./WhoUses";

/*
 * One AI for several agents (ADR 0094), the web's `UseOnAgentsDialog` as a screen of its own: an agent's whole setup
 * with its model and effort ("Usar em outros agentes", from "Pensa com"), a reply's stand-in model, or "Mudar IA" on the
 * agents picked in a list. The one choice on top, then every other agent with what the setup would do to it (the
 * server's preview), those that can take it first, "Selecionar todos" over them. The button sends them in one call; the
 * server checks each again. An account or a key alone goes to many in "Quem usa?" (`WhoUses.tsx`).
 */

/** Opens "Mudar IA" for the agents picked in a list (each on its own rules, all picked that can take it). */
export const openAgentsAi = (agentIds: readonly string[]) =>
  router.push(`/agents-ai?ids=${encodeURIComponent(agentIds.join(","))}` as never);

/** Opens "Usar em outros agentes" for an agent's saved setup. */
export const openAgentSetup = (agentId: string) => router.push(`/agent-setup/${agentId}` as never);

/** Opens "Usar em outros agentes" on a plan account (`model`: one it may run), every agent that can take it picked. */
export const openKeyForAll = (machineId: string, accountId: string, model?: string) =>
  router.push(
    `/key-for-all/${accountId}?machineId=${encodeURIComponent(machineId)}${model ? `&model=${encodeURIComponent(model)}` : ""}` as never,
  );

export function AgentSetupScreen({
  agentId,
  account,
  agentIds,
}: {
  /** The agent whose setup the others take (it is left out of the list). */
  agentId?: string;
  /** Or only these agents, picked in a list ("Mudar IA"). */
  agentIds?: readonly string[];
  /** Or a plan account the others take, on its `model` when one is given. */
  account?: { id: string; machineId: string; model?: string | undefined };
}) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory();
  const meId = useMeId();
  const aiOf = useAgentAi(orgId);
  const held = usePlanHold(orgId, org) !== null;
  const brain = useAgentBrain(orgId, agentId ?? "", Boolean(agentId));
  // "Levar a autonomia" off: the others keep their own.
  const [withAutonomy, setWithAutonomy] = useState(true);
  const view = brain.data && !withAutonomy ? { ...brain.data, autonomy: undefined } : brain.data;
  const others = agentIds
    ? dir.agents.filter((a) => agentIds.includes(a.id))
    : dir.agents.filter((a) => a.id !== agentId);
  const bulk = useAgentsBulk(orgId);
  const bulkToast = useBulkToast();
  const ai = useAiAccounts(orgId);
  const hub = ai.data?.hub ?? null;
  // An older server has no hub: the account is still in its plain list.
  const login = account
    ? [...(hub?.accounts ?? []), ...(ai.data?.accounts ?? [])].find(
        (a) => a.id === account.id && a.machineId === account.machineId,
      )
    : undefined;
  // "Mudar IA" starts on the viewer's first account with room, as on the web, settled once as the accounts load.
  const [start, setStart] = useState<AiChoice | null>(null);
  if (agentIds && !start && !ai.isLoading) setStart(aiChoiceStart(hub, meId ?? ""));
  // The agent's AI as it is (or the account's), or another one picked here (the one choice): what the others take.
  const [picked, setChoice] = useState<AiChoice | null>(null);
  const choice: AiChoice | null =
    picked ??
    (login
      ? { brain: login.kind, account: login.id, machineId: login.machineId, model: account?.model ?? null }
      : start);
  const target = { kind: "agents" as const, agentIds: others.map((a) => a.id) };
  const base = view ? setupOfBrain(view) : null;
  const setup = choice ? { ...base, ...aiChoiceSetup(choice) } : base;
  const pickedRow = choice
    ? aiChoiceRows(hub, { target, viewerId: meId ?? "", current: choice }).find((r) => r.selected)
    : null;
  const preview = useSetupPreview(
    orgId,
    setup,
    others.map((a) => a.id),
  );
  // null: as it opens (a plan account's: every agent that can take it), again after another AI is picked.
  const [agentsPicked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [q, setQ] = useState("");
  const { ending, end } = useEndOnce();
  const results = sortedResults(preview.data ?? []);
  const can = takers(results);
  const chosenSet = agentsPicked ?? new Set(account || agentIds ? can : []);
  const chosen = can.filter((id) => chosenSet.has(id));
  const setupText = pickedRow
    ? choiceInLine(t, pickedRow, i18n.language)
    : view
      ? setupWords(t, i18n.language, view, { now: advancedOf(view) })
      : (accountPlan(login)?.label ?? "");
  const stays = results.filter((r) => !changes(r));
  const query = q.trim().toLowerCase();
  const shown = results.filter((r) => !query || dir.agentById.get(r.agentId)?.name.toLowerCase().includes(query));
  // "Selecionar todos" is for the ones the search shows. One agent is its own choice.
  const reach = shown.filter(changes).map((r) => r.agentId);
  const pick = (ids: readonly string[], on: boolean) => setPicked(withPicks(chosenSet, ids, on));
  /** An agent's row: what it thinks with now and what the setup would do to it. */
  const rowOf = (a: Agent, r: AgentSetupResult) => {
    const owner = a.ownerUserId ? dir.memberById.get(a.ownerUserId)?.name : undefined;
    return {
      leading: <AgentLead agent={a} />,
      label: a.name,
      labelLines: 0,
      sub: setupResultLine(t, r, { now: aiOf(t, a).text, owner: owner ? firstName(owner) : undefined }),
      subLines: 0,
    };
  };
  const use = async () => {
    if (!setup || chosen.length === 0) return;
    // Letting more people talk to agents on other people's plans asks once, before anything saves.
    const opens = setupPlanOpens(
      results,
      chosen,
      (id) => dir.agentById.get(id),
      (id) => dir.memberById.get(id)?.name ?? t("channel.unknownPerson"),
    );
    const provider = pickedRow
      ? (pickedRow.account?.provider ?? null)
      : (view?.accounts.find((a) => a.id === view.account)?.provider ?? null);
    const kind = setup.brain;
    if (!(await confirmQuestion(t, setupPlanQuestion(t, { kind, provider }, opens)))) return;
    await end(
      () => apply(setup),
      () => router.back(),
    );
  };
  const apply = async (setup: AgentSetup) => {
    try {
      const results = await api.agents.applySetup(orgId, { setup, agentIds: chosen });
      const { done, autonomyOnly, missed } = setupOutcome(results, chosen.length);
      // One toast for the whole save, never three in a row: what changed first, the rest under it.
      const [title, ...rest] = [
        done > 0 ? t("agentPage.work.brain.copy.done", { count: done, setup: setupText }) : null,
        autonomyOnly > 0 ? t("agentPage.work.brain.copy.autonomyOnly", { count: autonomyOnly }) : null,
        missed > 0 ? t("agentPage.work.brain.copy.missed", { count: missed }) : null,
      ].filter((line) => line !== null);
      // Desfazer puts each agent it changed back on its own AI.
      const back = setupsBefore(results);
      if (title)
        toast({
          title,
          ...(rest.length > 0 ? { subtitle: rest.join(" ") } : {}),
          icon: done + autonomyOnly > 0 ? "check" : "x",
          ...(back.length > 0
            ? { action: bulkToast.undo(() => bulk.mutateAsync({ type: "setups", changes: back })) }
            : {}),
        });
      return true;
    } catch {
      toast({ title: t("agentPage.work.failed"), icon: "x" });
      return false;
    } finally {
      for (const key of [...aiLists(orgId), keys.newAgentSetup(orgId)]) void qc.invalidateQueries({ queryKey: key });
    }
  };

  const plan = pickedRow?.account;
  return (
    <SettingsPage
      title={agentIds ? t("agentsBulk.aiFor", { count: others.length }) : t("agentPage.work.brain.copy.title")}
      locked={ending}
      bottom={
        <Button
          variant="primary"
          wide
          label={
            agentIds
              ? chosen.length > 0
                ? t("team.list.bulk.apply", { count: chosen.length })
                : t("team.sectors.apply")
              : chosen.length === 0
                ? t("agentPage.work.brain.copy.pick")
                : t("agentPage.work.brain.copy.use", { count: chosen.length })
          }
          loading={ending}
          disabled={chosen.length === 0 || preview.isPlaceholderData}
          onPress={() => void use()}
        />
      }
    >
      {(agentId ? brain.isPending : ai.isLoading) ? (
        <SkeletonList rows={4} />
      ) : !setup || preview.isError ? (
        <LoadFailed
          onRetry={() => {
            // The preview is asked again only once there is a setup to preview (a refetch ignores `enabled`).
            if (setup) void preview.refetch();
            else if (agentId) void brain.refetch();
            else void ai.refetch();
          }}
        />
      ) : (
        <>
          <AiChoiceFields
            target={target}
            value={
              choice ??
              (brain.data ? currentOf({ kind: "agent", agentId: agentId ?? "" }, { brain: brain.data }) : null)
            }
            onChange={(next) => {
              setChoice(next);
              setPicked(null);
            }}
            extras={
              agentIds && !held && hasAiToAdd(org, meId, dir.agents)
                ? [addAiExtra(t("aiFlow.title"), () => openConnectAi({ add: "1", ids: agentIds.join(",") }))]
                : []
            }
          />
          {plan ? (
            <PlanAnswers
              key={plan.id}
              ai={{ account: plan }}
              agents={(agentIds ? can : chosen).flatMap((id) => dir.agentById.get(id) ?? [])}
              busy={ending}
              inset
            />
          ) : null}
          {brain.data?.autonomy ? (
            <>
              <Gap />
              <GroupedList>
                <GroupedRow
                  icon="shield"
                  label={t("agentPage.work.brain.copy.withAutonomy")}
                  sub={t("agentPage.work.brain.copy.withAutonomyLine", { value: autonomyName(t, brain.data.autonomy) })}
                  subLines={2}
                  toggle={withAutonomy}
                  onPress={() => setWithAutonomy((on) => !on)}
                />
              </GroupedList>
            </>
          ) : null}
          {others.length === 0 && !dir.loading ? (
            <EmptyState size="panel" icon="members" title={t("agentPage.work.brain.copy.none")} />
          ) : preview.isPending ? (
            <SkeletonList rows={4} />
          ) : agentIds ? (
            // The agents picked in a list: nothing to pick from again, only who stays as it is and why.
            stays.length > 0 ? (
              <>
                <GroupedHeader>{t("agentsBulk.stays")}</GroupedHeader>
                <GroupedList>
                  {stays.map((r) => {
                    const a = dir.agentById.get(r.agentId);
                    return a ? <GroupedRow key={a.id} {...rowOf(a, r)} /> : null;
                  })}
                </GroupedList>
              </>
            ) : null
          ) : (
            <>
              <Gap />
              {results.length >= WHO_SEARCH_FROM ? (
                <View style={styles.search}>
                  <SearchField
                    raised
                    value={q}
                    onChangeText={setQ}
                    placeholder={t("agentPage.work.brain.copy.search")}
                  />
                </View>
              ) : null}
              {shown.length === 0 ? (
                <NoResults
                  title={t("agentPage.work.brain.copy.noMatch", { q: q.trim() })}
                  label={t("filters.clearSearch")}
                  onPress={() => setQ("")}
                />
              ) : (
                <GroupedList>
                  {reach.length > 1 ? (
                    <SelectAllRow
                      count={reach.filter((id) => chosenSet.has(id)).length}
                      total={reach.length}
                      disabled={false}
                      onChange={(on) => pick(reach, on)}
                    />
                  ) : null}
                  {shown.map((r) => {
                    const a = dir.agentById.get(r.agentId);
                    if (!a) return null;
                    const on = changes(r) && chosenSet.has(a.id);
                    return (
                      <GroupedRow
                        key={a.id}
                        {...rowOf(a, r)}
                        checked={on}
                        many
                        disabled={!changes(r)}
                        onPress={() => pick([a.id], !on)}
                      />
                    );
                  })}
                </GroupedList>
              )}
            </>
          )}
        </>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({ search: { paddingBottom: SPACE[4] } });
