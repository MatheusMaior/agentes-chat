import { type AgentAccess, keys, useAgentAccess, useAgents, useQuickLevels } from "@agenteschat/client";
import {
  type AccessResource,
  accessParts,
  inUse,
  type LevelState,
  levelOf,
  levelWord,
} from "@agenteschat/client/lib/access-levels";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { appsInUseText } from "@agenteschat/client/lib/connector-use";
import { addsConnectors, can } from "@agenteschat/client/lib/permissions";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import {
  EmptyState,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  ROW_TILE,
  rowFace,
  SkeletonList,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { pickLevel } from "../connectors/pick-level";
import { mayCreate } from "../new/logic";
import { AgentFace } from "../shared/Face";
import { FirstUse, LoadFailed } from "../shared/FirstUse";
import { useErrorToast } from "../shared/hooks";
import { errorHaptic } from "../shared/parts";
import { resourceName, useAgentsAccess, useConnectedById } from "./hooks";
import { AREA_ICON, accessFacts } from "./logic";
import { Gap, ReadOnlyNote, SettingsPage } from "./parts";

/** A face in the rows' leading column, as the other lists of agents. */
const FACE = rowFace(36);

/**
 * Agentes e acesso (administrators), as the web's: the agents, each with the apps it uses, on the row a connection has
 * in Connectors. A tap opens the agent's own screen, where its levels change. The same access by app is the
 * connection's own ("Who uses it"). Only the agents this person manages (the server's `canManage`): "Editar qualquer
 * agente" doesn't reach someone's private agent (ADR 0085 addendum).
 */
export function AccessScreen() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { orgId, org } = useOrg();
  const admin = can(org, "manage_agents");
  const agents = useAgents(orgId);
  const all = agents.data ?? [];
  const list = all.filter((a) => managesAgent(a));
  const access = useAgentsAccess(list, admin);
  const items = useConnectedById();
  const appsOf = (tree: AgentAccess) => {
    const { apps } = accessParts(tree);
    const used = inUse(apps).map((r) => resourceName(t, r, items));
    return appsInUseText(t, used, apps.length);
  };
  const locked = !admin || (all.length > 0 && list.length === 0);
  const refresh = () => Promise.allSettled([agents.refetch(), qc.invalidateQueries({ queryKey: keys.access(orgId) })]);
  return (
    <SettingsPage title={t("settings.section.access")} largeTitle {...(locked ? {} : { onRefresh: refresh })}>
      {locked ? (
        <ReadOnlyNote />
      ) : access.unavailable ? (
        <GroupedFooter>{t("access.unavailable")}</GroupedFooter>
      ) : agents.isError && !agents.data ? (
        <LoadFailed onRetry={() => void agents.refetch()} />
      ) : agents.isPending || access.loading ? (
        <SkeletonList rows={4} />
      ) : list.length === 0 ? (
        <FirstUse
          place="agents"
          size="panel"
          acts={mayCreate(org, "agent")}
          label={t("mobile.homeNow.first.create")}
          onPress={() => router.push("/new-agent")}
        />
      ) : (
        <>
          <Gap />
          <GroupedList>
            {list.map((a) => {
              const tree = access.byAgent.get(a.id);
              return (
                <GroupedRow
                  key={a.id}
                  leading={<AgentFace agentId={a.id} size={FACE} live={false} />}
                  label={a.name}
                  labelLines={0}
                  {...(tree ? { sub: appsOf(tree), subLines: 0 } : {})}
                  chevron
                  onPress={() => router.push(`/settings/access/${a.id}`)}
                />
              );
            })}
          </GroupedList>
        </>
      )}
    </SettingsPage>
  );
}

/**
 * One agent, pushed from the list: every app of the workspace at its level, then the built-in tools. A tap opens the
 * row's levels in the app's picker, the one in use checked, and a pick saves at once: the toast says what the agent has
 * now and takes it back ("Desfazer"), this screen still open or not. Sensitive actions ask at any level and the row
 * says so; tool by tool is the connection's own screen.
 */
export function AgentAccessScreen({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const failed = useErrorToast();
  const { orgId, org } = useOrg();
  const agents = useAgents(orgId);
  const agent = agents.data?.find((a) => a.id === agentId);
  const manages = can(org, "manage_agents") && managesAgent(agent);
  const access = useAgentAccess(orgId, agentId, manages);
  const items = useConnectedById();
  const quick = useQuickLevels(orgId, agentId);
  const name = agent?.name ?? "";

  const refused = (e: unknown) => {
    errorHaptic();
    failed(e);
  };
  const pick = async (r: AccessResource, label: string, level: LevelState) => {
    const next = await pickLevel(t, label, level === "custom" ? null : level, r.levels, r.area);
    if (!next || next === level) return;
    // Each pick says its own end, one made while another saves included: `mutate` calls back for the last one alone.
    await quick.set.mutateAsync({ [r.id]: next }).then(
      ({ before }) =>
        toast({
          title:
            r.kind === "connector"
              ? t(`agentPage.overview.appsNow.${next}`, { agent: name, name: label })
              : t("access.levelNow", {
                  agent: name,
                  resource: label,
                  level: t(`access.level.${levelWord(r.area, next)}`),
                }),
          agentId,
          action: {
            label: t("agentPage.undo"),
            onPress: () => void quick.undo.mutateAsync(before).catch(refused),
          },
        }),
      refused,
    );
  };

  const row = (r: AccessResource) => {
    const label = resourceName(t, r, items);
    const item = r.connectionId ? items.get(r.connectionId) : undefined;
    // While a level is on its way, the one asked for.
    const level = quick.asked[r.id] ?? levelOf(r);
    const { line, hint } = accessFacts(t, r, level, agent?.brain?.kind, i18n.language, agent?.approvalsLevel);
    return (
      <GroupedRow
        key={r.id}
        {...(r.connectionId
          ? { leading: <ConnectorIcon def={item?.def ?? null} image={item?.image} label={label} size={ROW_TILE} /> }
          : { icon: AREA_ICON[r.area ?? ""] ?? "circle" })}
        label={label}
        labelLines={0}
        {...(hint
          ? { hint: { name: t("common.about", { label }), text: hint }, ...(line ? { status: line } : {}) }
          : line
            ? { sub: line }
            : {})}
        subLines={0}
        value={t(`access.level.${levelWord(r.area, level)}`)}
        menu
        onPress={() => void pick(r, label, level)}
      />
    );
  };

  const { apps, builtins } = access.data ? accessParts(access.data) : { apps: [], builtins: [] };
  return (
    <SettingsPage title={name}>
      {agents.isError && !agents.data ? (
        <LoadFailed onRetry={() => void agents.refetch()} />
      ) : agents.data && !agent ? (
        <EmptyState size="inline" title={t("common.gone")} />
      ) : agent && !manages ? (
        <ReadOnlyNote />
      ) : access.isError && !access.data ? (
        <LoadFailed onRetry={() => void access.refetch()} />
      ) : !access.data ? (
        <SkeletonList rows={4} />
      ) : (
        <>
          {apps.length > 0 ? (
            <>
              <Gap />
              <GroupedList>{apps.map(row)}</GroupedList>
            </>
          ) : (
            <FirstUse
              place="access"
              size="panel"
              acts={addsConnectors(org)}
              label={t("mobile.empty.access.action")}
              onPress={() => router.push("/connectors/store")}
            />
          )}
          {builtins.length > 0 ? (
            <>
              <GroupedHeader>{t("agentPage.access.builtin")}</GroupedHeader>
              <GroupedList>{builtins.map(row)}</GroupedList>
            </>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}
